"use server";

/**
 * 時刻で組む在店予定（Store.timeBasedShifts。星狼 2026-12-05）。
 * 仕様の正は docs/requirements.md 3.11。フラグの無い店では全部エラーを返し、何も書かない。
 *
 * - キャスト: 日ごとの「入れる時間」（30分単位・1日1区間）を期間ぶんまとめて出す
 * - 管理者: 入れる時間を見ながら在店予定（Shift の startAt/endAt）を作る・直す・消す・公開する
 *   公開後に直すと revisionCount を数え、監査ログを残す（従来のシフトと同じ）。
 *   公開後に消すと行は消さず CANCELLED にする（キャストの画面と API から消え、記録は残る）
 */
import { MAX_DAY_TARGET, parseDayTargets } from "@/lib/business/time-shift-day-targets";
import { listBoardStaff } from "@/lib/shift-board-staff";
import { revalidatePath } from "next/cache";
import { format } from "date-fns";

import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { createAuditLog } from "@/lib/auth/audit";
import { requireAdmin, canAccessStore } from "@/lib/auth/permissions";
import { getSubmissionPeriods } from "@/lib/business/shift-period";
import { getBusinessDate } from "@/lib/business/business-day";
import {
  PAST_SHIFT_LOCKED_MESSAGE,
  clampRangeToEditable,
  isPastBusinessDate,
} from "@/lib/business/past-shift-lock";
import {
  formatBusinessRange,
  instantToTime,
  intervalsOverlap,
  parseTimePresetText,
  toBusinessInterval,
} from "@/lib/business/time-shift";
import {
  DEADLINE_CLOSED_MESSAGE,
  isPastDeadline,
  parseDeadlineRuleText,
  parseDeadlineRules,
} from "@/lib/business/time-availability-deadline";
import {
  timeAvailabilitySubmitSchema,
  timeAvailabilityAdminSchema,
  timeShiftUpsertSchema,
  timeShiftRangeSchema,
  type TimeAvailabilitySubmitInput,
  type TimeAvailabilityAdminInput,
  type TimeShiftUpsertInput,
  type TimeShiftRangeInput,
} from "@/lib/validations/time-shift";

interface ActionResult {
  success?: boolean;
  error?: string;
  data?: unknown;
  /** 保存はしたが知らせたいこと（他店の在店予定との重なりなど） */
  warnings?: string[];
}

const NOT_TIME_BASED = "この店舗では使えません";

function shortDate(businessDate: string): string {
  return format(new Date(`${businessDate}T00:00:00`), "M/d");
}

// ------------------------------------------------------------
// キャスト: 入れる時間の提出
// ------------------------------------------------------------

/**
 * 入れる時間を期間ぶんまとめて出す（出し直しは上書き）。
 * 時刻のある日は AVAILABLE、開始・終了とも空の日は UNAVAILABLE（入れない）で保存する。
 * 出せるのは今日（営業日）以降の、当期と翌期の日だけ。
 * 店に締め切り（Store.timeAvailabilityDeadlines）があれば、過ぎた日は1日でも含むと全体を拒否する
 * （画面は過ぎた日を送らない。変更はお店＝setTimeAvailabilityByAdmin で）。
 */
export async function submitTimeAvailability(
  input: TimeAvailabilitySubmitInput
): Promise<ActionResult & { savedCount?: number }> {
  const session = await auth();
  if (!session?.user?.id) return { error: "ログインが必要です" };

  const parsed = timeAvailabilitySubmitSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "入力値が不正です" };
  }
  const { storeId, days } = parsed.data;

  try {
    const staffStore = await db.staffStore.findFirst({
      where: { storeId, isActive: true, staff: { userId: session.user.id } },
      select: {
        staffId: true,
        staff: { select: { organizationId: true } },
        store: {
          select: {
            timeBasedShifts: true,
            timezone: true,
            dayChangeHour: true,
            dayChangeMinute: true,
            shiftPeriodUnit: true,
            shiftPeriodStartDay: true,
            timeAvailabilityDeadlines: true,
          },
        },
      },
    });
    if (!staffStore) return { error: "所属していない店舗には出せません" };
    const store = staffStore.store;
    if (!store.timeBasedShifts) return { error: NOT_TIME_BASED };

    const today = getBusinessDate(
      new Date(),
      store.timezone,
      store.dayChangeHour,
      store.dayChangeMinute
    );
    const periods = getSubmissionPeriods(
      store.shiftPeriodUnit,
      store.shiftPeriodStartDay,
      today,
      2
    );
    const lastDay = periods[periods.length - 1].end;
    const deadlines = parseDeadlineRules(store.timeAvailabilityDeadlines);
    const now = new Date();

    const seen = new Set<string>();
    const rows: {
      businessDate: string;
      type: "AVAILABLE" | "UNAVAILABLE";
      startAt: Date | null;
      endAt: Date | null;
      note: string | null;
    }[] = [];
    for (const d of days) {
      if (seen.has(d.businessDate)) {
        return { error: `${shortDate(d.businessDate)} が重複しています` };
      }
      seen.add(d.businessDate);
      if (d.businessDate < today || d.businessDate > lastDay) {
        return { error: `${shortDate(d.businessDate)} は出せる期間の外です` };
      }
      if (isPastDeadline(d.businessDate, deadlines, store.timezone, now)) {
        return { error: `${shortDate(d.businessDate)} は${DEADLINE_CLOSED_MESSAGE}` };
      }
      const note = d.note?.trim() ? d.note.trim() : null;
      if (!d.start && !d.end) {
        rows.push({ businessDate: d.businessDate, type: "UNAVAILABLE", startAt: null, endAt: null, note });
        continue;
      }
      if (!d.start || !d.end) {
        return {
          error: `${shortDate(d.businessDate)} の${d.start ? "終わり" : "始まり"}を選んでください`,
        };
      }
      const iv = toBusinessInterval(d.businessDate, d.start, d.end, store.timezone, store);
      if (!iv.ok) return { error: `${shortDate(d.businessDate)}: ${iv.error}` };
      rows.push({
        businessDate: d.businessDate,
        type: "AVAILABLE",
        startAt: iv.startAt,
        endAt: iv.endAt,
        note,
      });
    }

    const staffId = staffStore.staffId;
    const organizationId = staffStore.staff.organizationId;
    await db.$transaction(
      rows.map((r) =>
        db.shiftTimeAvailability.upsert({
          where: {
            staffId_storeId_businessDate: { staffId, storeId, businessDate: r.businessDate },
          },
          create: { organizationId, storeId, staffId, ...r },
          update: { type: r.type, startAt: r.startAt, endAt: r.endAt, note: r.note },
        })
      )
    );

    revalidatePath("/my-shifts");
    revalidatePath("/shifts");
    return { success: true, savedCount: rows.length };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "入れる時間の保存に失敗しました" };
  }
}

// ------------------------------------------------------------
// 管理者: 在店予定
// ------------------------------------------------------------

async function assertTimeStoreAccess(
  userId: string,
  organizationId: string,
  storeId: string
) {
  const ctx = await requireAdmin(userId, organizationId);
  const store = await db.store.findFirst({
    where: { id: storeId, organizationId },
    select: {
      id: true,
      timezone: true,
      dayChangeHour: true,
      dayChangeMinute: true,
      timeBasedShifts: true,
    },
  });
  if (!store) throw new Error("店舗が見つかりません");
  const ok = await canAccessStore(ctx.memberId, ctx.role, storeId);
  if (!ok) throw new Error("この店舗を操作する権限がありません");
  if (!store.timeBasedShifts) throw new Error(NOT_TIME_BASED);
  return store;
}

/**
 * 同じキャストの、ほかの店の在店予定（下書き・公開済み）のうち、指定の区間と重なるもの。
 * 店をまたいで同じ時間に入れてしまうのを知らせるため（止めはしない）。
 */
async function otherStoreOverlaps(
  organizationId: string,
  storeId: string,
  items: { staffId: string; businessDate: string; startAt: Date; endAt: Date }[]
): Promise<{ staffId: string; businessDate: string; text: string }[]> {
  if (items.length === 0) return [];
  const dates = items.map((i) => i.businessDate).sort();
  const others = await db.shift.findMany({
    where: {
      organizationId,
      storeId: { not: storeId },
      staffId: { in: [...new Set(items.map((i) => i.staffId))] },
      status: { in: ["DRAFT", "PUBLISHED"] },
      // 日跨ぎで前後の営業日と重なることもあるので1日ずつ広げて取る
      businessDate: { gte: addDays(dates[0], -1), lte: addDays(dates[dates.length - 1], 1) },
    },
    select: {
      staffId: true,
      startAt: true,
      endAt: true,
      store: { select: { name: true, timezone: true, dayChangeHour: true, dayChangeMinute: true } },
    },
  });
  const out: { staffId: string; businessDate: string; text: string }[] = [];
  for (const i of items) {
    for (const o of others) {
      if (o.staffId !== i.staffId || !intervalsOverlap(i, o)) continue;
      const tz = o.store.timezone;
      out.push({
        staffId: i.staffId,
        businessDate: i.businessDate,
        text: `${shortDate(i.businessDate)} は${o.store.name}の在店予定 ${formatBusinessRange(
          instantToTime(o.startAt, tz),
          instantToTime(o.endAt, tz),
          o.store
        )} と重なっています`,
      });
    }
  }
  return out;
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * 在店予定を作る・直す（1キャスト・1営業日に1区間）。
 * その日に取消以外の予定があれば時刻を直し、無ければ下書きで作る。
 * 公開済みを直したら変更回数を数え、監査ログを残す。
 */
export async function upsertTimeShift(
  organizationId: string,
  input: TimeShiftUpsertInput
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user?.id) return { error: "ログインが必要です" };

  const parsed = timeShiftUpsertSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "入力値が不正です" };
  }
  const { storeId, staffId, businessDate, start, end, note } = parsed.data;

  try {
    const store = await assertTimeStoreAccess(session.user.id, organizationId, storeId);
    if (isPastBusinessDate(businessDate, store)) return { error: PAST_SHIFT_LOCKED_MESSAGE };

    const staffStore = await db.staffStore.findFirst({
      where: { staffId, storeId, isActive: true, staff: { organizationId } },
      select: { id: true },
    });
    if (!staffStore) return { error: "このキャストはこの店舗に所属していません" };

    const iv = toBusinessInterval(businessDate, start, end, store.timezone, store);
    if (!iv.ok) return { error: iv.error };

    const warnings = (
      await otherStoreOverlaps(organizationId, storeId, [
        { staffId, businessDate, startAt: iv.startAt, endAt: iv.endAt },
      ])
    ).map((w) => w.text);

    const existing = await db.shift.findFirst({
      where: { storeId, staffId, businessDate, status: { in: ["DRAFT", "PUBLISHED"] } },
      orderBy: { createdAt: "asc" },
      select: { id: true, status: true, startAt: true, endAt: true, note: true },
    });

    if (!existing) {
      const created = await db.shift.create({
        data: {
          organizationId,
          storeId,
          staffId,
          businessDate,
          startAt: iv.startAt,
          endAt: iv.endAt,
          note: note ?? null,
          status: "DRAFT",
          createdByUserId: session.user.id,
        },
        select: { id: true },
      });
      revalidatePath("/shifts");
      return { success: true, data: { shiftId: created.id }, warnings };
    }

    const unchanged =
      existing.startAt.getTime() === iv.startAt.getTime() &&
      existing.endAt.getTime() === iv.endAt.getTime() &&
      (existing.note ?? null) === (note ?? null);
    if (unchanged) return { success: true, data: { shiftId: existing.id }, warnings };

    const isPublished = existing.status === "PUBLISHED";
    await db.shift.update({
      where: { id: existing.id },
      data: {
        startAt: iv.startAt,
        endAt: iv.endAt,
        note: note ?? null,
        ...(isPublished ? { revisionCount: { increment: 1 } } : {}),
      },
    });
    if (isPublished) {
      await createAuditLog({
        organizationId,
        actorUserId: session.user.id,
        action: "ATTENDANCE_MODIFY",
        targetType: "Shift",
        targetId: existing.id,
        staffId,
        storeId,
        reason: "公開済みの在店予定の変更",
        before: { startAt: existing.startAt, endAt: existing.endAt },
        after: { startAt: iv.startAt, endAt: iv.endAt },
      });
    }
    revalidatePath("/shifts");
    revalidatePath("/my-shifts");
    return { success: true, data: { shiftId: existing.id }, warnings };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "在店予定の保存に失敗しました" };
  }
}

/**
 * 在店予定を消す。下書きは行ごと消す。公開済みは取消（CANCELLED）にして変更回数を数える。
 */
export async function removeTimeShift(
  organizationId: string,
  shiftId: string
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user?.id) return { error: "ログインが必要です" };

  try {
    const shift = await db.shift.findFirst({
      where: { id: shiftId, organizationId },
      select: { id: true, storeId: true, staffId: true, status: true, businessDate: true },
    });
    if (!shift) return { error: "在店予定が見つかりません" };
    const store = await assertTimeStoreAccess(session.user.id, organizationId, shift.storeId);
    if (isPastBusinessDate(shift.businessDate, store)) return { error: PAST_SHIFT_LOCKED_MESSAGE };

    if (shift.status === "DRAFT") {
      await db.shift.delete({ where: { id: shiftId } });
    } else if (shift.status === "PUBLISHED") {
      await db.shift.update({
        where: { id: shiftId },
        data: { status: "CANCELLED", revisionCount: { increment: 1 } },
      });
      await createAuditLog({
        organizationId,
        actorUserId: session.user.id,
        action: "ATTENDANCE_MODIFY",
        targetType: "Shift",
        targetId: shiftId,
        staffId: shift.staffId,
        storeId: shift.storeId,
        reason: "公開済みの在店予定の取消",
      });
    }
    revalidatePath("/shifts");
    revalidatePath("/my-shifts");
    return { success: true };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "在店予定の削除に失敗しました" };
  }
}

/**
 * 期間内の「入れる時間」を、そのまま在店予定の下書きにする。
 * すでに予定（下書き・公開済み）がある日は触らない。所属が外れたキャストは対象外。
 */
export async function fillTimeShiftsFromAvailability(
  organizationId: string,
  input: TimeShiftRangeInput
): Promise<
  ActionResult & { createdCount?: number; skippedCount?: number; overlapCount?: number }
> {
  const session = await auth();
  if (!session?.user?.id) return { error: "ログインが必要です" };

  const parsed = timeShiftRangeSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "入力値が不正です" };
  }
  const { storeId } = parsed.data;

  try {
    const store = await assertTimeStoreAccess(session.user.id, organizationId, storeId);
    // 過ぎた日は作らない・公開しない。期間の頭が過去なら今日からにする
    const range = clampRangeToEditable(parsed.data.from, parsed.data.to, store);
    if (!range) return { error: PAST_SHIFT_LOCKED_MESSAGE };
    const { from, to } = range;

    const [availabilities, shifts, members] = await Promise.all([
      db.shiftTimeAvailability.findMany({
        where: {
          storeId,
          type: "AVAILABLE",
          startAt: { not: null },
          endAt: { not: null },
          businessDate: { gte: from, lte: to },
        },
        select: { staffId: true, businessDate: true, startAt: true, endAt: true },
      }),
      db.shift.findMany({
        where: {
          storeId,
          status: { in: ["DRAFT", "PUBLISHED"] },
          businessDate: { gte: from, lte: to },
        },
        select: { staffId: true, businessDate: true },
      }),
      db.staffStore.findMany({
        where: { storeId, isActive: true, staff: { organizationId, status: "ACTIVE" } },
        select: { staffId: true },
      }),
    ]);

    const memberIds = new Set(members.map((m) => m.staffId));
    const taken = new Set(shifts.map((s) => `${s.staffId}:${s.businessDate}`));
    const toCreate = availabilities.filter(
      (a) => memberIds.has(a.staffId) && !taken.has(`${a.staffId}:${a.businessDate}`)
    );

    if (toCreate.length > 0) {
      await db.shift.createMany({
        data: toCreate.map((a) => ({
          organizationId,
          storeId,
          staffId: a.staffId,
          businessDate: a.businessDate,
          startAt: a.startAt!,
          endAt: a.endAt!,
          status: "DRAFT" as const,
          createdByUserId: session.user!.id,
        })),
      });
    }

    const overlaps = await otherStoreOverlaps(
      organizationId,
      storeId,
      toCreate.map((a) => ({
        staffId: a.staffId,
        businessDate: a.businessDate,
        startAt: a.startAt!,
        endAt: a.endAt!,
      }))
    );

    revalidatePath("/shifts");
    return {
      success: true,
      createdCount: toCreate.length,
      skippedCount: availabilities.length - toCreate.length,
      overlapCount: new Set(overlaps.map((o) => `${o.staffId}:${o.businessDate}`)).size,
    };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "在店予定の作成に失敗しました" };
  }
}

/** 期間内の下書きの在店予定を公開する。公開するとキャストの画面と API に出る */
export async function publishTimeShifts(
  organizationId: string,
  input: TimeShiftRangeInput
): Promise<ActionResult & { publishedCount?: number }> {
  const session = await auth();
  if (!session?.user?.id) return { error: "ログインが必要です" };

  const parsed = timeShiftRangeSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "入力値が不正です" };
  }
  const { storeId } = parsed.data;

  try {
    const store = await assertTimeStoreAccess(session.user.id, organizationId, storeId);
    // 過ぎた日は作らない・公開しない。期間の頭が過去なら今日からにする
    const range = clampRangeToEditable(parsed.data.from, parsed.data.to, store);
    if (!range) return { error: PAST_SHIFT_LOCKED_MESSAGE };
    const { from, to } = range;

    const result = await db.shift.updateMany({
      where: {
        organizationId,
        storeId,
        status: "DRAFT",
        businessDate: { gte: from, lte: to },
      },
      data: { status: "PUBLISHED", publishedAt: new Date() },
    });

    await createAuditLog({
      organizationId,
      actorUserId: session.user.id,
      action: "ATTENDANCE_MODIFY",
      targetType: "Shift",
      storeId,
      reason: `在店予定の公開 (${from}〜${to}, ${result.count}件)`,
    });

    revalidatePath("/shifts");
    revalidatePath("/my-shifts");
    return { success: true, publishedCount: result.count };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "公開に失敗しました" };
  }
}


// ------------------------------------------------------------
// 管理者: 時間の型
// ------------------------------------------------------------

/**
 * 店の「時間の型」を入れ直す。text は「18:00-23:00, 18:00-22:00」のような並び（空なら型なし）。
 * 監査ログに前後を残す。
 */
export async function updateTimeShiftPresets(
  organizationId: string,
  storeId: string,
  text: string
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user?.id) return { error: "ログインが必要です" };
  if (typeof text !== "string" || text.length > 1000) return { error: "入力値が不正です" };

  try {
    const store = await assertTimeStoreAccess(session.user.id, organizationId, storeId);
    const parsed = parseTimePresetText(text, store);
    if (!parsed.ok) return { error: parsed.error };

    const before = await db.store.findUnique({
      where: { id: storeId },
      select: { timeShiftPresets: true },
    });
    await db.store.update({
      where: { id: storeId },
      data: { timeShiftPresets: parsed.presets as unknown as object },
    });
    await createAuditLog({
      organizationId,
      actorUserId: session.user.id,
      action: "STORE_UPDATE",
      targetType: "Store",
      targetId: storeId,
      storeId,
      before: { timeShiftPresets: before?.timeShiftPresets ?? [] },
      after: { timeShiftPresets: parsed.presets },
      reason: "入れる時間の型を変更",
    });
    revalidatePath(`/stores/${storeId}`);
    revalidatePath("/my-shifts");
    revalidatePath("/shifts");
    return { success: true, data: parsed.presets };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "時間の型の保存に失敗しました" };
  }
}

// ------------------------------------------------------------
// 日ごとの目標の在店人数（Store.timeShiftDayTargets。2026-12-27 透）
// ------------------------------------------------------------

/** その日の目標の人数を入れる（null で消す）。店の管理者だけ。監査ログを残す */
export async function setTimeShiftDayTarget(
  organizationId: string,
  storeId: string,
  businessDate: string,
  target: number | null
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user?.id) return { error: "ログインが必要です" };
  if (typeof businessDate !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(businessDate)) return { error: "日付が不正です" };
  if (target !== null && (!Number.isInteger(target) || target < 0 || target > MAX_DAY_TARGET)) {
    return { error: `目標の人数は0〜${MAX_DAY_TARGET}の整数で入れてください` };
  }
  try {
    await assertTimeStoreAccess(session.user.id, organizationId, storeId);
    const before = await db.store.findUnique({ where: { id: storeId }, select: { timeShiftDayTargets: true } });
    const targets = parseDayTargets(before?.timeShiftDayTargets);
    const prev = targets[businessDate] ?? null;
    if (target === null) delete targets[businessDate];
    else targets[businessDate] = target;
    await db.store.update({ where: { id: storeId }, data: { timeShiftDayTargets: targets } });
    await createAuditLog({
      organizationId,
      actorUserId: session.user.id,
      action: "STORE_UPDATE",
      targetType: "Store",
      targetId: storeId,
      storeId,
      before: { date: businessDate, target: prev },
      after: { date: businessDate, target },
      reason: "日ごとの目標の在店人数を変更",
    });
    revalidatePath("/shifts");
    return { success: true };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "目標の人数の保存に失敗しました" };
  }
}

/**
 * この店での内勤の印を付ける・外す（StaffStore.isInternalStaff。2026-12-29 透「内勤さんは人数を別で考えたい」）。
 * 在店予定の表で、在店人数をキャストと内勤に分けて数えるのに使う。目標人数はキャストの人数として比べる。
 * 店の管理者だけ。監査ログを残す
 */
export async function setStaffInternalForStore(
  organizationId: string,
  storeId: string,
  staffId: string,
  isInternal: boolean
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user?.id) return { error: "ログインが必要です" };
  if (typeof staffId !== "string" || !staffId || typeof isInternal !== "boolean") return { error: "入力値が不正です" };
  try {
    await assertTimeStoreAccess(session.user.id, organizationId, storeId);
    const ss = await db.staffStore.findFirst({
      where: { storeId, staffId, staff: { organizationId } },
      select: { id: true, isInternalStaff: true },
    });
    if (!ss) return { error: "この店舗に所属しているスタッフではありません" };
    if (ss.isInternalStaff === isInternal) return { success: true };
    await db.staffStore.update({ where: { id: ss.id }, data: { isInternalStaff: isInternal } });
    await createAuditLog({
      organizationId,
      actorUserId: session.user.id,
      action: "STAFF_UPDATE",
      targetType: "StaffStore",
      targetId: ss.id,
      storeId,
      before: { isInternalStaff: ss.isInternalStaff },
      after: { isInternalStaff: isInternal },
      reason: isInternal ? "この店の内勤にした" : "この店の内勤を外した",
    });
    revalidatePath("/shifts");
    return { success: true };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "内勤の設定の保存に失敗しました" };
  }
}

/**
 * 在店予定の表で、キャストを1つ左（-1）か右（+1）へ動かす（透 2026-12-29）。
 * 店の今の並びを 0,1,2… で保存し直すので、新しく入った人（null）もこの時点で番号が付く。監査ログを残す
 */
export async function moveStaffOnBoard(
  organizationId: string,
  storeId: string,
  staffId: string,
  direction: -1 | 1
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user?.id) return { error: "ログインが必要です" };
  if (typeof staffId !== "string" || !staffId || (direction !== -1 && direction !== 1)) return { error: "入力値が不正です" };
  try {
    await assertTimeStoreAccess(session.user.id, organizationId, storeId);
    const list = await listBoardStaff(storeId, organizationId);
    const i = list.findIndex((r) => r.staff.id === staffId);
    if (i < 0) return { error: "この店舗に所属しているスタッフではありません" };
    const j = i + direction;
    if (j < 0 || j >= list.length) return { success: true };
    const before = list.map((r) => r.staff.displayName);
    const next = [...list];
    [next[i], next[j]] = [next[j], next[i]];
    await db.$transaction(
      next.map((r, k) => db.staffStore.update({ where: { id: r.id }, data: { boardOrder: k } }))
    );
    await createAuditLog({
      organizationId,
      actorUserId: session.user.id,
      action: "STORE_UPDATE",
      targetType: "Store",
      targetId: storeId,
      storeId,
      before: { boardOrder: before },
      after: { boardOrder: next.map((r) => r.staff.displayName) },
      reason: "在店予定の表の並び順を変更",
    });
    revalidatePath("/shifts");
    return { success: true };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "並び順の保存に失敗しました" };
  }
}

// ------------------------------------------------------------
// 入れる時間の締め切り（Store.timeAvailabilityDeadlines。2026-12-07）
// ------------------------------------------------------------

/** 締め切りを変える（「1-15: 前月25日」を1行1組。空で締め切りなし）。監査ログを残す */
export async function updateTimeAvailabilityDeadlines(
  organizationId: string,
  storeId: string,
  text: string
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user?.id) return { error: "ログインが必要です" };
  if (typeof text !== "string" || text.length > 500) return { error: "入力値が不正です" };

  try {
    await assertTimeStoreAccess(session.user.id, organizationId, storeId);
    const parsed = parseDeadlineRuleText(text);
    if (!parsed.ok) return { error: parsed.error };

    const before = await db.store.findUnique({
      where: { id: storeId },
      select: { timeAvailabilityDeadlines: true },
    });
    await db.store.update({
      where: { id: storeId },
      data: { timeAvailabilityDeadlines: parsed.rules as unknown as object },
    });
    await createAuditLog({
      organizationId,
      actorUserId: session.user.id,
      action: "STORE_UPDATE",
      targetType: "Store",
      targetId: storeId,
      storeId,
      before: { timeAvailabilityDeadlines: before?.timeAvailabilityDeadlines ?? [] },
      after: { timeAvailabilityDeadlines: parsed.rules },
      reason: "入れる時間の締め切りを変更",
    });
    revalidatePath(`/stores/${storeId}`);
    revalidatePath("/my-shifts");
    return { success: true, data: parsed.rules };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "締め切りの保存に失敗しました" };
  }
}

/**
 * お店（店長・オーナー）がキャストの入れる時間を直す。締め切りの後でも直せる。
 * start/end があれば「入れる」、両方空なら「入れない」。監査ログを残す。
 */
export async function setTimeAvailabilityByAdmin(
  organizationId: string,
  input: TimeAvailabilityAdminInput
): Promise<ActionResult> {
  const session = await auth();
  if (!session?.user?.id) return { error: "ログインが必要です" };

  const parsed = timeAvailabilityAdminSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "入力値が不正です" };
  }
  const { storeId, staffId, businessDate, start, end } = parsed.data;

  try {
    const store = await assertTimeStoreAccess(session.user.id, organizationId, storeId);
    const staffStore = await db.staffStore.findFirst({
      where: { staffId, storeId, isActive: true, staff: { organizationId } },
      select: { id: true },
    });
    if (!staffStore) return { error: "このキャストはこの店舗に所属していません" };

    let row: { type: "AVAILABLE" | "UNAVAILABLE"; startAt: Date | null; endAt: Date | null };
    if (!start && !end) {
      row = { type: "UNAVAILABLE", startAt: null, endAt: null };
    } else if (!start || !end) {
      return { error: `${start ? "終わり" : "始まり"}を選んでください` };
    } else {
      const iv = toBusinessInterval(businessDate, start, end, store.timezone, store);
      if (!iv.ok) return { error: iv.error };
      row = { type: "AVAILABLE", startAt: iv.startAt, endAt: iv.endAt };
    }

    const before = await db.shiftTimeAvailability.findUnique({
      where: { staffId_storeId_businessDate: { staffId, storeId, businessDate } },
      select: { type: true, startAt: true, endAt: true },
    });
    const saved = await db.shiftTimeAvailability.upsert({
      where: { staffId_storeId_businessDate: { staffId, storeId, businessDate } },
      create: { organizationId, storeId, staffId, businessDate, ...row },
      update: row,
      select: { id: true },
    });
    await createAuditLog({
      organizationId,
      actorUserId: session.user.id,
      action: "ATTENDANCE_MODIFY",
      targetType: "ShiftTimeAvailability",
      targetId: saved.id,
      staffId,
      storeId,
      reason: "入れる時間をお店で変更",
      before: before ?? null,
      after: row,
    });
    revalidatePath("/shifts");
    revalidatePath("/my-shifts");
    return { success: true };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "入れる時間の保存に失敗しました" };
  }
}
