"use server";

/**
 * 時刻で組む出演予定（Store.timeBasedShifts。星狼 2026-12-05）。
 * 仕様の正は docs/requirements.md 3.11。フラグの無い店では全部エラーを返し、何も書かない。
 *
 * - キャスト: 日ごとの「入れる時間」（30分単位・1日1区間）を期間ぶんまとめて出す
 * - 管理者: 入れる時間を見ながら出演予定（Shift の startAt/endAt）を作る・直す・消す・公開する
 *   公開後に直すと revisionCount を数え、監査ログを残す（従来のシフトと同じ）。
 *   公開後に消すと行は消さず CANCELLED にする（キャストの画面と API から消え、記録は残る）
 */
import { revalidatePath } from "next/cache";
import { format } from "date-fns";

import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import { createAuditLog } from "@/lib/auth/audit";
import { requireAdmin, canAccessStore } from "@/lib/auth/permissions";
import { getSubmissionPeriods } from "@/lib/business/shift-period";
import { getBusinessDate } from "@/lib/business/business-day";
import { toBusinessInterval } from "@/lib/business/time-shift";
import {
  timeAvailabilitySubmitSchema,
  timeShiftUpsertSchema,
  timeShiftRangeSchema,
  type TimeAvailabilitySubmitInput,
  type TimeShiftUpsertInput,
  type TimeShiftRangeInput,
} from "@/lib/validations/time-shift";

interface ActionResult {
  success?: boolean;
  error?: string;
  data?: unknown;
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
// 管理者: 出演予定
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
 * 出演予定を作る・直す（1キャスト・1営業日に1区間）。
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

    const staffStore = await db.staffStore.findFirst({
      where: { staffId, storeId, isActive: true, staff: { organizationId } },
      select: { id: true },
    });
    if (!staffStore) return { error: "このキャストはこの店舗に所属していません" };

    const iv = toBusinessInterval(businessDate, start, end, store.timezone, store);
    if (!iv.ok) return { error: iv.error };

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
      return { success: true, data: { shiftId: created.id } };
    }

    const unchanged =
      existing.startAt.getTime() === iv.startAt.getTime() &&
      existing.endAt.getTime() === iv.endAt.getTime() &&
      (existing.note ?? null) === (note ?? null);
    if (unchanged) return { success: true, data: { shiftId: existing.id } };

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
        reason: "公開済みの出演予定の変更",
        before: { startAt: existing.startAt, endAt: existing.endAt },
        after: { startAt: iv.startAt, endAt: iv.endAt },
      });
    }
    revalidatePath("/shifts");
    revalidatePath("/my-shifts");
    return { success: true, data: { shiftId: existing.id } };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "出演予定の保存に失敗しました" };
  }
}

/**
 * 出演予定を消す。下書きは行ごと消す。公開済みは取消（CANCELLED）にして変更回数を数える。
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
      select: { id: true, storeId: true, staffId: true, status: true },
    });
    if (!shift) return { error: "出演予定が見つかりません" };
    await assertTimeStoreAccess(session.user.id, organizationId, shift.storeId);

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
        reason: "公開済みの出演予定の取消",
      });
    }
    revalidatePath("/shifts");
    revalidatePath("/my-shifts");
    return { success: true };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "出演予定の削除に失敗しました" };
  }
}

/**
 * 期間内の「入れる時間」を、そのまま出演予定の下書きにする。
 * すでに予定（下書き・公開済み）がある日は触らない。所属が外れたキャストは対象外。
 */
export async function fillTimeShiftsFromAvailability(
  organizationId: string,
  input: TimeShiftRangeInput
): Promise<ActionResult & { createdCount?: number; skippedCount?: number }> {
  const session = await auth();
  if (!session?.user?.id) return { error: "ログインが必要です" };

  const parsed = timeShiftRangeSchema.safeParse(input);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "入力値が不正です" };
  }
  const { storeId, from, to } = parsed.data;

  try {
    await assertTimeStoreAccess(session.user.id, organizationId, storeId);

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

    revalidatePath("/shifts");
    return {
      success: true,
      createdCount: toCreate.length,
      skippedCount: availabilities.length - toCreate.length,
    };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "出演予定の作成に失敗しました" };
  }
}

/** 期間内の下書きの出演予定を公開する。公開するとキャストの画面と API に出る */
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
  const { storeId, from, to } = parsed.data;

  try {
    await assertTimeStoreAccess(session.user.id, organizationId, storeId);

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
      reason: `出演予定の公開 (${from}〜${to}, ${result.count}件)`,
    });

    revalidatePath("/shifts");
    revalidatePath("/my-shifts");
    return { success: true, publishedCount: result.count };
  } catch (error: unknown) {
    return { error: error instanceof Error ? error.message : "公開に失敗しました" };
  }
}

