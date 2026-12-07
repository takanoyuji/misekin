import type { Metadata } from "next";
import { auth } from "@/lib/auth";
import { redirect } from "next/navigation";
import { db } from "@/lib/db";
import { requireOrgMember } from "@/lib/auth/permissions";
import { resolveActiveOrganizationId } from "@/lib/auth/active-org";
import { PageHeader } from "@/components/common/page-header";
import { format } from "date-fns";
import { toZonedTime } from "date-fns-tz";
import { ja } from "date-fns/locale";
import { CalendarDays } from "lucide-react";
import {
  getSubmissionPeriods,
  daysInPeriod,
} from "@/lib/business/shift-period";
import { isJapaneseHoliday } from "@/lib/business/jp-holiday";
import { AvailabilityBoard } from "./availability-board";
import { TimeAvailabilityForm } from "./time-availability-form";
import { instantToTime, parseTimePresets } from "@/lib/business/time-shift";
import { isTimeBasedShiftsOnly } from "@/lib/business/time-shift-scope";
import {
  deadlineDateFor,
  isPastDeadline,
  parseDeadlineRules,
} from "@/lib/business/time-availability-deadline";

/** 時刻で組む店（星狼）だけの人は「入れる時間」 */
export async function generateMetadata(): Promise<Metadata> {
  const session = await auth();
  if (!session?.user?.id) return { title: "シフト希望" };
  const orgId = await resolveActiveOrganizationId(
    session.user.id,
    (session as { activeOrganizationId?: string | null }).activeOrganizationId ?? null
  );
  if (!orgId) return { title: "シフト希望" };
  const only = await isTimeBasedShiftsOnly(session.user.id, orgId, "MEMBER");
  return { title: only ? "入れる時間" : "シフト希望" };
}

const TZ = "Asia/Tokyo";

/** 入れる時間の締め切り（店に設定があれば）を日ごとに付ける */
function withDeadlines<T extends { date: string }>(
  days: T[],
  value: unknown,
  timezone: string
): (T & { deadline: string | null; closed: boolean })[] {
  const rules = parseDeadlineRules(value);
  const now = new Date();
  return days.map((d) => ({
    ...d,
    deadline: deadlineDateFor(d.date, rules),
    closed: isPastDeadline(d.date, rules, timezone, now),
  }));
}

export default async function MyShiftsPage() {
  const session = await auth();
  if (!session?.user?.id) redirect("/login");

  const activeOrgId = await resolveActiveOrganizationId(
    session.user?.id,
    (session as any).activeOrganizationId as string | null
  );
  if (!activeOrgId) redirect("/dashboard");

  try {
    await requireOrgMember(session.user!.id, activeOrgId);
  } catch {
    redirect("/dashboard");
  }

  const staff = await db.staff.findFirst({
    where: { userId: session.user!.id, organizationId: activeOrgId },
    select: { id: true },
  });
  if (!staff) {
    return (
      <div className="flex flex-col items-center justify-center py-20 text-center">
        <p className="text-muted-foreground">
          スタッフ情報が見つかりません。管理者にお問い合わせください。
        </p>
      </div>
    );
  }

  const staffStores = await db.staffStore.findMany({
    where: { staffId: staff.id, isActive: true },
    orderBy: [{ isPrimary: "desc" }],
    select: {
      store: {
        select: {
          id: true,
          name: true,
          shiftPeriodUnit: true,
          shiftPeriodStartDay: true,
          timeBasedShifts: true,
          timeShiftPresets: true,
          timeAvailabilityDeadlines: true,
          timezone: true,
          dayChangeHour: true,
          dayChangeMinute: true,
          shiftSlots: {
            where: { isActive: true },
            orderBy: { sortOrder: "asc" },
            select: {
              id: true,
              name: true,
              startTime: true,
              endTime: true,
              daysOfWeek: true,
            },
          },
        },
      },
    },
  });

  const allStores = staffStores.map((ss) => ss.store);
  // 時刻で組む店（星狼）と、時間帯ごとに希望を出す店（従来）に分ける
  const stores = allStores.filter((s) => !s.timeBasedShifts);
  const timeStores = allStores.filter((s) => s.timeBasedShifts);
  const storeIds = stores.map((s) => s.id);
  const timeStoreIds = timeStores.map((s) => s.id);

  // 店舗ごとに提出対象期間（当期＋翌期）を計算し、日リストと表示範囲を作る
  const todayStr = format(toZonedTime(new Date(), TZ), "yyyy-MM-dd");

  // 全店舗をまとめて取得するための最小・最大日
  let globalFrom = todayStr;
  let globalTo = todayStr;
  const storeDays = new Map<
    string,
    { date: string; label: string; isHoliday: boolean }[]
  >();
  const storePeriods = new Map<
    string,
    { label: string; start: string; end: string }[]
  >();

  for (const store of allStores) {
    const periods = getSubmissionPeriods(
      store.shiftPeriodUnit,
      store.shiftPeriodStartDay,
      todayStr,
      2
    );
    storePeriods.set(
      store.id,
      periods.map((p) => ({ label: p.label, start: p.start, end: p.end }))
    );

    const days: { date: string; label: string; isHoliday: boolean }[] = [];
    for (const p of periods) {
      for (const d of daysInPeriod(p)) {
        // 過去日は提出しない（当期の途中から）
        if (d < todayStr) continue;
        const isHoliday = isJapaneseHoliday(d);
        days.push({
          date: d,
          label: format(
            toZonedTime(new Date(`${d}T00:00:00`), TZ),
            isHoliday ? "M/d(E・祝)" : "M/d(E)",
            { locale: ja }
          ),
          isHoliday,
        });
        if (d < globalFrom) globalFrom = d;
        if (d > globalTo) globalTo = d;
      }
    }
    storeDays.set(store.id, days);
  }

  // 提出済みの希望と、公開済みの自分のシフト
  const [availabilities, myShifts] = await Promise.all([
    db.shiftAvailability.findMany({
      where: {
        staffId: staff.id,
        storeId: { in: storeIds.length ? storeIds : ["__none__"] },
        businessDate: { gte: globalFrom, lte: globalTo },
      },
      select: {
        storeId: true,
        slotId: true,
        businessDate: true,
        type: true,
        note: true,
      },
    }),
    db.shift.findMany({
      where: {
        staffId: staff.id,
        status: "PUBLISHED",
        businessDate: { gte: globalFrom, lte: globalTo },
      },
      select: {
        storeId: true,
        slotId: true,
        businessDate: true,
        startAt: true,
        endAt: true,
      },
    }),
  ]);

  // 時刻で組む店: 入れる時間と、公開された在店予定（今日以降）
  const [timeAvailabilities, timeShifts] = timeStoreIds.length
    ? await Promise.all([
        db.shiftTimeAvailability.findMany({
          where: {
            staffId: staff.id,
            storeId: { in: timeStoreIds },
            businessDate: { gte: globalFrom, lte: globalTo },
          },
          select: {
            storeId: true,
            businessDate: true,
            type: true,
            startAt: true,
            endAt: true,
          },
        }),
        db.shift.findMany({
          where: {
            staffId: staff.id,
            storeId: { in: timeStoreIds },
            status: "PUBLISHED",
            businessDate: { gte: todayStr },
          },
          orderBy: [{ businessDate: "asc" }, { startAt: "asc" }],
          take: 100,
          select: { storeId: true, businessDate: true, startAt: true, endAt: true },
        }),
      ])
    : [[], []];
  const tzOf = new Map(timeStores.map((s) => [s.id, s.timezone]));

  const onlyTimeStores = stores.length === 0 && timeStores.length > 0;

  return (
    <div className="space-y-6">
      <PageHeader
        title={onlyTimeStores ? "入れる時間" : "シフト希望"}
        description={
          onlyTimeStores
            ? "入れる日と時間を出してください。お店がこれをもとに在店予定を組みます。"
            : "勤務できる日・できない日を提出します。管理者がこれを見てシフトを組みます。"
        }
      />

      {timeStores.length > 0 && (
        <TimeAvailabilityForm
          stores={timeStores.map((s) => ({
            id: s.id,
            name: s.name,
            timezone: s.timezone,
            dayChange: {
              dayChangeHour: s.dayChangeHour,
              dayChangeMinute: s.dayChangeMinute,
            },
            presets: parseTimePresets(s.timeShiftPresets, s),
            days: withDeadlines(storeDays.get(s.id) ?? [], s.timeAvailabilityDeadlines, s.timezone),
            periods: storePeriods.get(s.id) ?? [],
          }))}
          availabilities={timeAvailabilities.map((a) => ({
            storeId: a.storeId,
            businessDate: a.businessDate,
            type: a.type,
            start: a.startAt ? instantToTime(a.startAt, tzOf.get(a.storeId) ?? TZ) : null,
            end: a.endAt ? instantToTime(a.endAt, tzOf.get(a.storeId) ?? TZ) : null,
            startAt: a.startAt?.toISOString() ?? null,
            endAt: a.endAt?.toISOString() ?? null,
          }))}
          publishedShifts={timeShifts.map((s) => ({
            storeId: s.storeId,
            businessDate: s.businessDate,
            dateLabel: format(
              toZonedTime(new Date(`${s.businessDate}T00:00:00`), TZ),
              isJapaneseHoliday(s.businessDate) ? "M/d(E・祝)" : "M/d(E)",
              { locale: ja }
            ),
            start: instantToTime(s.startAt, tzOf.get(s.storeId) ?? TZ),
            end: instantToTime(s.endAt, tzOf.get(s.storeId) ?? TZ),
            startAt: s.startAt.toISOString(),
            endAt: s.endAt.toISOString(),
          }))}
        />
      )}

      {timeStores.length > 0 && stores.length === 0 ? null : stores.length === 0 ? (
        <div className="flex flex-col items-center justify-center rounded-xl border border-border bg-card py-16 text-center shadow-sm">
          <CalendarDays
            className="mb-4 size-12 text-muted-foreground/30"
            aria-hidden="true"
          />
          <p className="text-sm text-muted-foreground">
            所属店舗が設定されていません。管理者にお問い合わせください。
          </p>
        </div>
      ) : (
        <AvailabilityBoard
          stores={stores.map((s) => ({
            id: s.id,
            name: s.name,
            days: storeDays.get(s.id) ?? [],
            periods: storePeriods.get(s.id) ?? [],
            slots: s.shiftSlots.map((sl) => ({
              id: sl.id,
              name: sl.name,
              startTime: sl.startTime,
              endTime: sl.endTime,
              daysOfWeek: sl.daysOfWeek,
            })),
          }))}
          availabilities={availabilities.map((a) => ({
            storeId: a.storeId,
            slotId: a.slotId,
            businessDate: a.businessDate,
            type: a.type,
            note: a.note,
          }))}
          publishedShifts={myShifts.map((s) => ({
            storeId: s.storeId,
            slotId: s.slotId,
            businessDate: s.businessDate,
            startTime: format(toZonedTime(s.startAt, TZ), "HH:mm"),
            endTime: format(toZonedTime(s.endAt, TZ), "HH:mm"),
          }))}
        />
      )}
    </div>
  );
}
