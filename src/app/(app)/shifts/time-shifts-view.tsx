/**
 * 在店予定づくり（Store.timeBasedShifts の店。星狼）。/shifts で選んだ店がこのモードのときに出す。
 * キャストが出した「入れる時間」を日×キャストの表で見ながら、在店予定を30分単位で組んで公開する。
 * 仕様: docs/requirements.md 3.11
 */
import Link from "next/link";
import { format } from "date-fns";
import { toZonedTime } from "date-fns-tz";
import { ja } from "date-fns/locale";
import { ChevronLeft, ChevronRight } from "lucide-react";

import { db } from "@/lib/db";
import { PageHeader } from "@/components/common/page-header";
import { isJapaneseHoliday } from "@/lib/business/jp-holiday";
import { getBusinessDate } from "@/lib/business/business-day";
import {
  daysInPeriod,
  getNextPeriod,
  getPeriodContaining,
} from "@/lib/business/shift-period";
import {
  formatBusinessRange,
  instantToTime,
  parseTimePresets,
} from "@/lib/business/time-shift";
import { parseDayTargets } from "@/lib/business/time-shift-day-targets";
import { pickHalf, splitHalves } from "@/lib/business/time-shift-half";
import { listBoardStaff } from "@/lib/shift-board-staff";
import { TimeShiftBoard } from "./time-shift-board";

function addDaysStr(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export async function TimeShiftsView({
  organizationId,
  stores,
  storeId,
  periodParam,
  halfParam,
}: {
  organizationId: string;
  stores: { id: string; name: string }[];
  storeId: string;
  periodParam?: string;
  /** "1"（〜15日）/ "2"（16日〜）/ "all"。無ければ今日が入っている半月（2026-12-29 透） */
  halfParam?: string;
}) {
  const store = await db.store.findFirstOrThrow({
    where: { id: storeId, organizationId },
    select: {
      id: true,
      name: true,
      timezone: true,
      dayChangeHour: true,
      dayChangeMinute: true,
      shiftPeriodUnit: true,
      shiftPeriodStartDay: true,
      timeShiftPresets: true,
      timeShiftDayTargets: true,
    },
  });
  const tz = store.timezone;
  const today = getBusinessDate(new Date(), tz, store.dayChangeHour, store.dayChangeMinute);
  const anchor =
    periodParam && /^\d{4}-\d{2}-\d{2}$/.test(periodParam) ? periodParam : today;
  const period = getPeriodContaining(store.shiftPeriodUnit, store.shiftPeriodStartDay, anchor);
  const prev = getPeriodContaining(
    store.shiftPeriodUnit,
    store.shiftPeriodStartDay,
    addDaysStr(period.start, -1)
  );
  const next = getNextPeriod(store.shiftPeriodUnit, store.shiftPeriodStartDay, period);
  // 半月ごとに出す（透 2026-12-29「1-15 16-30など、別ページで作業出来たらうれしい」）。
  // 表・件数・下書き作成・公開は、出している範囲（view）だけを対象にする
  const half = pickHalf(period.start, period.end, today, halfParam);
  const halves = splitHalves(period.start, period.end);
  const view = half ? { start: half.from, end: half.to } : { start: period.start, end: period.end };
  const days = daysInPeriod(period).filter((d) => d >= view.start && d <= view.end);

  const [staffStores, availabilities, shifts] = await Promise.all([
    // 並びは透が ←→ で決めた店ごとの順（新しく入った人は末尾。2026-12-29）
    listBoardStaff(storeId, organizationId),
    db.shiftTimeAvailability.findMany({
      where: { storeId, businessDate: { gte: view.start, lte: view.end } },
      select: { staffId: true, businessDate: true, type: true, startAt: true, endAt: true },
    }),
    db.shift.findMany({
      where: {
        storeId,
        businessDate: { gte: view.start, lte: view.end },
        status: { in: ["DRAFT", "PUBLISHED"] },
      },
      orderBy: { startAt: "asc" },
      select: {
        id: true,
        staffId: true,
        businessDate: true,
        startAt: true,
        endAt: true,
        status: true,
        revisionCount: true,
      },
    }),
  ]);

  // 同じキャストのほかの店の在店予定（店をまたぐ重なりを表で知らせる）
  const castIds = staffStores.map((ss) => ss.staff.id);
  const otherShifts = castIds.length
    ? await db.shift.findMany({
        where: {
          organizationId,
          storeId: { not: storeId },
          staffId: { in: castIds },
          status: { in: ["DRAFT", "PUBLISHED"] },
          businessDate: { gte: addDaysStr(view.start, -1), lte: addDaysStr(view.end, 1) },
        },
        select: {
          staffId: true,
          businessDate: true,
          startAt: true,
          endAt: true,
          status: true,
          store: { select: { name: true, timezone: true, dayChangeHour: true, dayChangeMinute: true } },
        },
      })
    : [];

  const url = (next: { storeId?: string; period?: string; half?: string }) => {
    const sp = new URLSearchParams();
    sp.set("storeId", next.storeId ?? storeId);
    if (next.period ?? period.start) sp.set("period", next.period ?? period.start);
    if (next.half) sp.set("half", next.half);
    return `/shifts?${sp.toString()}`;
  };

  return (
    <div className="space-y-6">
      <PageHeader
        title="在店予定"
        description="キャストが出した入れる時間を見ながら在店予定を組み、公開します。公開するとキャストの画面に出ます。"
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        {stores.length > 1 ? (
          <div className="flex flex-wrap gap-1">
            {stores.map((s) => (
              <Link
                key={s.id}
                href={`/shifts?storeId=${s.id}`}
                className={`inline-flex min-h-9 items-center rounded-md px-3 text-sm font-medium transition-colors ${
                  s.id === storeId
                    ? "bg-primary text-primary-foreground"
                    : "border border-border bg-background hover:bg-muted"
                }`}
              >
                {s.name}
              </Link>
            ))}
          </div>
        ) : (
          <span className="text-sm font-medium">{store.name}</span>
        )}

        <div className="flex items-center gap-2">
          <Link
            href={url({ period: prev.start })}
            aria-label="前の期間"
            className="inline-flex size-9 items-center justify-center rounded-md border border-border hover:bg-muted"
          >
            <ChevronLeft className="size-4" aria-hidden="true" />
          </Link>
          <span className="text-sm font-medium">{period.label}</span>
          <Link
            href={url({ period: next.start })}
            aria-label="次の期間"
            className="inline-flex size-9 items-center justify-center rounded-md border border-border hover:bg-muted"
          >
            <ChevronRight className="size-4" aria-hidden="true" />
          </Link>
        </div>
      </div>

      {halves.length > 0 && half && (
        <nav aria-label="表示する期間" className="flex flex-wrap gap-1" data-testid="half-tabs">
          {halves.map((h) => (
            <Link
              key={h.key}
              href={url({ half: h.key })}
              aria-current={h.key === half.key ? "page" : undefined}
              data-half={h.key}
              className={`inline-flex min-h-9 items-center rounded-md px-3 text-sm font-medium transition-colors ${
                h.key === half.key
                  ? "bg-primary text-primary-foreground"
                  : "border border-border bg-background hover:bg-muted"
              }`}
            >
              {h.label}
            </Link>
          ))}
        </nav>
      )}

      <TimeShiftBoard
        organizationId={organizationId}
        storeId={storeId}
        from={view.start}
        to={view.end}
        today={today}
        dayChange={{
          dayChangeHour: store.dayChangeHour,
          dayChangeMinute: store.dayChangeMinute,
        }}
        days={days.map((d) => {
          const isHoliday = isJapaneseHoliday(d);
          return {
            date: d,
            label: format(
              toZonedTime(new Date(`${d}T00:00:00`), tz),
              isHoliday ? "M/d(E・祝)" : "M/d(E)",
              { locale: ja }
            ),
            isHoliday,
          };
        })}
        presets={parseTimePresets(store.timeShiftPresets, store)}
        dayTargets={parseDayTargets(store.timeShiftDayTargets)}
        otherShifts={otherShifts.map((o) => ({
          staffId: o.staffId,
          businessDate: o.businessDate,
          storeName: o.store.name,
          status: o.status as "DRAFT" | "PUBLISHED",
          startAt: o.startAt.toISOString(),
          endAt: o.endAt.toISOString(),
          label: formatBusinessRange(
            instantToTime(o.startAt, o.store.timezone),
            instantToTime(o.endAt, o.store.timezone),
            o.store
          ),
        }))}
        casts={staffStores.map((ss) => ({ ...ss.staff, isInternal: ss.isInternalStaff }))}
        availabilities={availabilities.map((a) => ({
          staffId: a.staffId,
          businessDate: a.businessDate,
          type: a.type,
          start: a.startAt ? instantToTime(a.startAt, tz) : null,
          end: a.endAt ? instantToTime(a.endAt, tz) : null,
        }))}
        shifts={shifts.map((s) => ({
          id: s.id,
          startAt: s.startAt.toISOString(),
          endAt: s.endAt.toISOString(),
          staffId: s.staffId,
          businessDate: s.businessDate,
          start: instantToTime(s.startAt, tz),
          end: instantToTime(s.endAt, tz),
          status: s.status as "DRAFT" | "PUBLISHED",
          revisionCount: s.revisionCount,
        }))}
      />
    </div>
  );
}
