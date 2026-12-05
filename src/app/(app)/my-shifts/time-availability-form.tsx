"use client";

/**
 * 入れる時間の提出（Store.timeBasedShifts の店。星狼）。
 * 日ごとに「始まり〜終わり」を30分単位で選ぶ。空欄の日は「入れない」で保存する。
 * 店が公開した出演予定も同じ画面に出す。仕様: docs/requirements.md 3.11
 */
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarCheck, Copy, Loader2, X } from "lucide-react";

import { submitTimeAvailability } from "@/actions/time-shift";
import {
  formatBusinessRange,
  timeOptions,
  type DayChange,
} from "@/lib/business/time-shift";

interface DayLabel {
  date: string;
  label: string;
  isHoliday: boolean;
}
interface PeriodLabel {
  label: string;
  start: string;
  end: string;
}
export interface TimeStoreOption {
  id: string;
  name: string;
  dayChange: DayChange;
  days: DayLabel[];
  periods: PeriodLabel[];
}
export interface TimeAvailabilityRow {
  storeId: string;
  businessDate: string;
  type: "AVAILABLE" | "UNAVAILABLE" | "PREFERRED";
  start: string | null;
  end: string | null;
}
export interface TimePublishedShift {
  storeId: string;
  businessDate: string;
  dateLabel: string;
  start: string;
  end: string;
}

interface Props {
  stores: TimeStoreOption[];
  availabilities: TimeAvailabilityRow[];
  publishedShifts: TimePublishedShift[];
}

type Draft = Record<string, { start: string; end: string }>;

const selectCls =
  "h-10 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function TimeAvailabilityForm({ stores, availabilities, publishedShifts }: Props) {
  const [storeId, setStoreId] = useState(stores[0]?.id ?? "");
  const store = stores.find((s) => s.id === storeId) ?? stores[0];

  if (!store) return null;

  const myShifts = publishedShifts.filter((s) => s.storeId === store.id);

  return (
    <div className="space-y-6">
      {stores.length > 1 && (
        <div className="flex flex-wrap gap-1" role="tablist" aria-label="店舗">
          {stores.map((s) => (
            <button
              key={s.id}
              type="button"
              role="tab"
              aria-selected={s.id === store.id}
              onClick={() => setStoreId(s.id)}
              className={`inline-flex min-h-9 items-center rounded-md px-3 text-sm font-medium transition-colors ${
                s.id === store.id
                  ? "bg-primary text-primary-foreground"
                  : "border border-border bg-background hover:bg-muted"
              }`}
            >
              {s.name}
            </button>
          ))}
        </div>
      )}

      {/* 出演予定（店が公開したもの） */}
      <section
        aria-labelledby={`plan-${store.id}`}
        className="rounded-xl border border-border bg-card p-5 shadow-sm"
      >
        <h2 id={`plan-${store.id}`} className="flex items-center gap-2 text-base font-semibold">
          <CalendarCheck className="size-4 text-primary" aria-hidden="true" />
          出演予定
          {stores.length > 1 && (
            <span className="text-sm font-normal text-muted-foreground">（{store.name}）</span>
          )}
        </h2>
        {myShifts.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">
            公開された出演予定はまだありません。
          </p>
        ) : (
          <ul className="mt-3 divide-y divide-border text-sm" data-testid="published-time-shifts">
            {myShifts.map((s) => (
              <li key={s.businessDate} className="flex items-center justify-between gap-3 py-2">
                <span>{s.dateLabel}</span>
                <span className="font-numeric font-medium">
                  {formatBusinessRange(s.start, s.end, store.dayChange)}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      {store.periods.map((p) => {
        const days = store.days.filter((d) => d.date >= p.start && d.date <= p.end);
        if (days.length === 0) return null;
        return (
          <PeriodForm
            key={`${store.id}-${p.start}`}
            storeId={store.id}
            period={p}
            days={days}
            dayChange={store.dayChange}
            availabilities={availabilities.filter(
              (a) => a.storeId === store.id && a.businessDate >= p.start && a.businessDate <= p.end
            )}
          />
        );
      })}
    </div>
  );
}

function PeriodForm({
  storeId,
  period,
  days,
  dayChange,
  availabilities,
}: {
  storeId: string;
  period: PeriodLabel;
  days: DayLabel[];
  dayChange: DayChange;
  availabilities: TimeAvailabilityRow[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);

  const startOptions = useMemo(() => timeOptions(dayChange, "start"), [dayChange]);
  const endOptions = useMemo(() => timeOptions(dayChange, "end"), [dayChange]);

  const savedByDate = useMemo(
    () => new Map(availabilities.map((a) => [a.businessDate, a])),
    [availabilities]
  );
  const [draft, setDraft] = useState<Draft>(() => {
    const d: Draft = {};
    for (const day of days) {
      const a = savedByDate.get(day.date);
      d[day.date] =
        a && a.type !== "UNAVAILABLE" && a.start && a.end
          ? { start: a.start, end: a.end }
          : { start: "", end: "" };
    }
    return d;
  });

  const submittedCount = days.filter((d) => savedByDate.has(d.date)).length;

  function set(date: string, key: "start" | "end", value: string) {
    setSaved(false);
    setDraft((prev) => ({ ...prev, [date]: { ...prev[date], [key]: value } }));
  }
  function clear(date: string) {
    setSaved(false);
    setDraft((prev) => ({ ...prev, [date]: { start: "", end: "" } }));
  }
  function copyFromPrev(index: number) {
    if (index === 0) return;
    const prev = draft[days[index - 1].date];
    setSaved(false);
    setDraft((d) => ({ ...d, [days[index].date]: { ...prev } }));
  }

  function submit() {
    setError(null);
    setSaved(false);
    startTransition(async () => {
      const result = await submitTimeAvailability({
        storeId,
        days: days.map((d) => ({
          businessDate: d.date,
          start: draft[d.date]?.start || null,
          end: draft[d.date]?.end || null,
        })),
      });
      if (result.error) {
        setError(result.error);
        return;
      }
      setSaved(true);
      router.refresh();
    });
  }

  const headingId = `period-${storeId}-${period.start}`;
  return (
    <section
      aria-labelledby={headingId}
      className="rounded-xl border border-border bg-card shadow-sm"
      data-testid="time-availability-period"
    >
      <div className="flex flex-wrap items-baseline justify-between gap-2 border-b border-border px-5 py-4">
        <h2 id={headingId} className="text-base font-semibold">
          {period.label}の入れる時間
        </h2>
        <p className="text-xs text-muted-foreground">
          {submittedCount === 0
            ? "まだ出していません"
            : `出した日 ${submittedCount} / ${days.length}`}
        </p>
      </div>
      <p className="px-5 pt-3 text-xs text-muted-foreground">
        入れる日は始まりと終わりを選んでください（30分単位）。空欄の日は「入れない」で出します。日付が変わったあとは「翌」が付きます。
      </p>

      <ul className="divide-y divide-border px-5">
        {days.map((d, i) => {
          const v = draft[d.date] ?? { start: "", end: "" };
          const savedRow = savedByDate.get(d.date);
          const filled = Boolean(v.start || v.end);
          return (
            <li
              key={d.date}
              className="grid grid-cols-[4.5rem_1fr] items-center gap-x-3 gap-y-1 py-2.5 sm:grid-cols-[6rem_1fr_auto]"
              data-date={d.date}
            >
              <span
                className={`text-sm font-medium ${
                  d.isHoliday || d.label.includes("日)")
                    ? "text-red-600"
                    : d.label.includes("土)")
                      ? "text-blue-600"
                      : ""
                }`}
              >
                {d.label}
              </span>
              <div className="flex min-w-0 items-center gap-1.5">
                <select
                  aria-label={`${d.label} 始まり`}
                  value={v.start}
                  onChange={(e) => set(d.date, "start", e.target.value)}
                  className={selectCls}
                >
                  <option value="">—</option>
                  {startOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
                <span className="text-sm text-muted-foreground">〜</span>
                <select
                  aria-label={`${d.label} 終わり`}
                  value={v.end}
                  onChange={(e) => set(d.date, "end", e.target.value)}
                  className={selectCls}
                >
                  <option value="">—</option>
                  {endOptions.map((o) => (
                    <option key={o.value} value={o.value}>
                      {o.label}
                    </option>
                  ))}
                </select>
              </div>
              <div className="col-start-2 flex items-center gap-2 sm:col-start-3">
                {filled ? (
                  <button
                    type="button"
                    onClick={() => clear(d.date)}
                    className="inline-flex min-h-8 items-center gap-1 rounded-md border border-border px-2 text-xs text-muted-foreground hover:bg-muted"
                  >
                    <X className="size-3.5" aria-hidden="true" />
                    空欄にする
                  </button>
                ) : (
                  <span className="text-xs text-muted-foreground">
                    {savedRow?.type === "UNAVAILABLE" ? "入れない" : ""}
                  </span>
                )}
                {i > 0 && (
                  <button
                    type="button"
                    onClick={() => copyFromPrev(i)}
                    className="inline-flex min-h-8 items-center gap-1 rounded-md border border-border px-2 text-xs text-muted-foreground hover:bg-muted"
                  >
                    <Copy className="size-3.5" aria-hidden="true" />
                    前の日と同じ
                  </button>
                )}
              </div>
            </li>
          );
        })}
      </ul>

      <div className="sticky bottom-0 flex flex-wrap items-center justify-end gap-3 border-t border-border bg-card/95 px-5 py-3 backdrop-blur">
        {error && (
          <p className="mr-auto text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        {saved && !error && (
          <p className="mr-auto text-sm text-green-700" role="status">
            出しました
          </p>
        )}
        <button
          type="button"
          onClick={submit}
          disabled={isPending}
          className="inline-flex min-h-10 items-center gap-2 rounded-lg bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-60"
        >
          {isPending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
          {period.label}の入れる時間を出す
        </button>
      </div>
    </section>
  );
}
