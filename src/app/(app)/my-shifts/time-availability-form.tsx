"use client";

/**
 * 入れる時間の提出（Store.timeBasedShifts の店。星狼）。
 * 日ごとに、店の「時間の型」から1つ選ぶか、「その他」で始まり〜終わりを30分単位で選ぶか、「入れない」。
 * 何も選ばなかった日は「入れない」で保存する。
 * ほかの星狼の店に出した入れる時間・在店予定と重なる日は、その場で知らせる（止めはしない）。
 * 店が公開した在店予定も同じ画面に出す。
 * 店に締め切りがあれば、締め切り前は「◯/◯ 24時まで」と出し、過ぎた日は変えられないようにする
 * （サーバー側でも拒否する。変更はお店で）。仕様: docs/requirements.md 3.11
 */
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { CalendarCheck, Clock, Copy, Loader2, Lock, TriangleAlert } from "lucide-react";

import { submitTimeAvailability } from "@/actions/time-shift";
import {
  formatBusinessRange,
  intervalsOverlap,
  timeOptions,
  toBusinessInterval,
  type DayChange,
  type TimePreset,
} from "@/lib/business/time-shift";
import { DEADLINE_CLOSED_MESSAGE, formatDeadline } from "@/lib/business/time-availability-deadline";

interface DayLabel {
  date: string;
  label: string;
  isHoliday: boolean;
  /** 締め切りの日（この日の24時まで）。店に締め切りが無ければ null */
  deadline?: string | null;
  /** 締め切りを過ぎた（本人は変えられない） */
  closed?: boolean;
}
interface PeriodLabel {
  label: string;
  start: string;
  end: string;
}
export interface TimeStoreOption {
  id: string;
  name: string;
  timezone: string;
  dayChange: DayChange;
  presets: TimePreset[];
  days: DayLabel[];
  periods: PeriodLabel[];
}
export interface TimeAvailabilityRow {
  storeId: string;
  businessDate: string;
  type: "AVAILABLE" | "UNAVAILABLE" | "PREFERRED";
  start: string | null;
  end: string | null;
  startAt: string | null; // ISO
  endAt: string | null; // ISO
}
export interface TimePublishedShift {
  storeId: string;
  businessDate: string;
  dateLabel: string;
  start: string;
  end: string;
  startAt: string; // ISO
  endAt: string; // ISO
}

interface Props {
  stores: TimeStoreOption[];
  availabilities: TimeAvailabilityRow[];
  publishedShifts: TimePublishedShift[];
}

/** "" = 未選択 / "p:0".. = 時間の型 / "other" = 時刻を選ぶ / "off" = 入れない */
type Choice = string;
interface DayDraft {
  choice: Choice;
  start: string;
  end: string;
}

/** ほかの店の入れる時間・在店予定（重なりの知らせ用） */
interface OtherItem {
  storeName: string;
  businessDate: string;
  kind: "availability" | "shift";
  startAt: Date;
  endAt: Date;
  label: string;
}

const selectCls =
  "h-10 w-full min-w-0 rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function TimeAvailabilityForm({ stores, availabilities, publishedShifts }: Props) {
  const [storeId, setStoreId] = useState(stores[0]?.id ?? "");
  const store = stores.find((s) => s.id === storeId) ?? stores[0];

  if (!store) return null;

  const myShifts = publishedShifts.filter((s) => s.storeId === store.id);
  const nameOf = new Map(stores.map((s) => [s.id, s]));

  // この店以外の、入れる時間（入れる日だけ）と公開済みの在店予定
  const others: OtherItem[] = [
    ...availabilities
      .filter((a) => a.storeId !== store.id && a.type !== "UNAVAILABLE" && a.startAt && a.endAt)
      .map((a) => {
        const st = nameOf.get(a.storeId);
        return {
          storeName: st?.name ?? "",
          businessDate: a.businessDate,
          kind: "availability" as const,
          startAt: new Date(a.startAt!),
          endAt: new Date(a.endAt!),
          label: st ? formatBusinessRange(a.start!, a.end!, st.dayChange) : "",
        };
      }),
    ...publishedShifts
      .filter((s) => s.storeId !== store.id)
      .map((s) => {
        const st = nameOf.get(s.storeId);
        return {
          storeName: st?.name ?? "",
          businessDate: s.businessDate,
          kind: "shift" as const,
          startAt: new Date(s.startAt),
          endAt: new Date(s.endAt),
          label: st ? formatBusinessRange(s.start, s.end, st.dayChange) : "",
        };
      }),
  ];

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

      {/* 在店予定（店が公開したもの） */}
      <section
        aria-labelledby={`plan-${store.id}`}
        className="rounded-xl border border-border bg-card p-5 shadow-sm"
      >
        <h2 id={`plan-${store.id}`} className="flex items-center gap-2 text-base font-semibold">
          <CalendarCheck className="size-4 text-primary" aria-hidden="true" />
          在店予定
          {stores.length > 1 && (
            <span className="text-sm font-normal text-muted-foreground">（{store.name}）</span>
          )}
        </h2>
        {myShifts.length === 0 ? (
          <p className="mt-3 text-sm text-muted-foreground">公開された在店予定はまだありません。</p>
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
            store={store}
            period={p}
            days={days}
            others={others}
            availabilities={availabilities.filter(
              (a) => a.storeId === store.id && a.businessDate >= p.start && a.businessDate <= p.end
            )}
          />
        );
      })}
    </div>
  );
}

function initialDraft(saved: TimeAvailabilityRow | undefined, presets: TimePreset[]): DayDraft {
  if (!saved) return { choice: "", start: "", end: "" };
  if (saved.type === "UNAVAILABLE" || !saved.start || !saved.end) {
    return { choice: "off", start: "", end: "" };
  }
  const i = presets.findIndex((p) => p.start === saved.start && p.end === saved.end);
  return {
    choice: i >= 0 ? `p:${i}` : "other",
    start: saved.start,
    end: saved.end,
  };
}

/** 選択から実際の時刻（入れない・未選択は null） */
function timesOf(d: DayDraft, presets: TimePreset[]): { start: string; end: string } | null {
  if (d.choice.startsWith("p:")) {
    const p = presets[Number(d.choice.slice(2))];
    return p ? { start: p.start, end: p.end } : null;
  }
  if (d.choice === "other" && d.start && d.end) return { start: d.start, end: d.end };
  return null;
}

function PeriodForm({
  store,
  period,
  days,
  others,
  availabilities,
}: {
  store: TimeStoreOption;
  period: PeriodLabel;
  days: DayLabel[];
  others: OtherItem[];
  availabilities: TimeAvailabilityRow[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const { presets, dayChange } = store;

  const startOptions = useMemo(() => timeOptions(dayChange, "start"), [dayChange]);
  const endOptions = useMemo(() => timeOptions(dayChange, "end"), [dayChange]);

  const savedByDate = useMemo(
    () => new Map(availabilities.map((a) => [a.businessDate, a])),
    [availabilities]
  );
  const [draft, setDraft] = useState<Record<string, DayDraft>>(() => {
    const d: Record<string, DayDraft> = {};
    for (const day of days) d[day.date] = initialDraft(savedByDate.get(day.date), presets);
    return d;
  });

  const submittedCount = days.filter((d) => savedByDate.has(d.date)).length;
  // 締め切りを過ぎた日は送らない（変えられない）
  const openDays = days.filter((d) => !d.closed);
  const closedDays = days.filter((d) => d.closed);
  const blankCount = openDays.filter((d) => !draft[d.date]?.choice).length;
  // 締め切り前の日を、締め切りごとにまとめて「1/1〜1/15 の分は 12/25 24時まで」
  const deadlineGroups: {
    deadline: string;
    first: DayLabel;
    last: DayLabel;
  }[] = [];
  for (const d of openDays) {
    if (!d.deadline) continue;
    const g = deadlineGroups.find((x) => x.deadline === d.deadline);
    if (g) g.last = d;
    else deadlineGroups.push({ deadline: d.deadline, first: d, last: d });
  }
  const rangeText = (a: DayLabel, b: DayLabel) =>
    a.date === b.date ? a.label : `${a.label}〜${b.label}`;

  function update(date: string, patch: Partial<DayDraft>) {
    setSaved(false);
    setDraft((prev) => ({ ...prev, [date]: { ...prev[date], ...patch } }));
  }
  function choose(date: string, choice: Choice) {
    const cur = draft[date];
    if (choice === "other") {
      // 型から「その他」に切り替えたら、型の時刻を初期値にする
      const t = timesOf(cur, presets);
      update(date, {
        choice,
        start: t?.start ?? cur.start,
        end: t?.end ?? cur.end,
      });
    } else {
      update(date, { choice });
    }
  }
  function copyFromPrev(index: number) {
    if (index === 0) return;
    const prev = draft[days[index - 1].date];
    update(days[index].date, { ...prev });
  }

  /** その日の選択が、ほかの店の入れる時間・在店予定と重なるか */
  function overlapsFor(date: string): OtherItem[] {
    const t = timesOf(draft[date], presets);
    if (!t) return [];
    const iv = toBusinessInterval(date, t.start, t.end, store.timezone, dayChange);
    if (!iv.ok) return [];
    const near = new Set([addDays(date, -1), date, addDays(date, 1)]);
    return others.filter((o) => near.has(o.businessDate) && intervalsOverlap(iv, o));
  }

  function submit() {
    setError(null);
    setSaved(false);
    if (openDays.length === 0) return;
    for (const d of openDays) {
      const v = draft[d.date];
      if (v.choice === "other" && (!v.start || !v.end)) {
        setError(`${d.label} の始まりと終わりを選んでください`);
        return;
      }
    }
    if (
      blankCount > 0 &&
      !window.confirm(`選んでいない ${blankCount}日は「入れない」で出します。よろしいですか？`)
    ) {
      return;
    }
    startTransition(async () => {
      const result = await submitTimeAvailability({
        storeId: store.id,
        days: openDays.map((d) => {
          const t = timesOf(draft[d.date], presets);
          return {
            businessDate: d.date,
            start: t?.start ?? null,
            end: t?.end ?? null,
          };
        }),
      });
      if (result.error) {
        setError(result.error);
        return;
      }
      setSaved(true);
      router.refresh();
    });
  }

  const headingId = `period-${store.id}-${period.start}`;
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
        日ごとに入れる時間を選んでください。合う時間が無ければ「その他」で30分単位で選べます。選ばなかった日は「入れない」で出します。日付が変わったあとは「翌」が付きます。
      </p>
      {(deadlineGroups.length > 0 || closedDays.length > 0) && (
        <ul className="space-y-1 px-5 pt-2 text-sm" data-testid="availability-deadlines">
          {deadlineGroups.map((g) => (
            <li key={g.deadline} className="flex items-start gap-1.5 font-medium text-amber-800">
              <Clock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              {rangeText(g.first, g.last)} の分は {formatDeadline(g.deadline)}
            </li>
          ))}
          {closedDays.length > 0 && (
            <li
              className="flex items-start gap-1.5 text-muted-foreground"
              data-testid="deadline-closed"
            >
              <Lock className="mt-0.5 size-4 shrink-0" aria-hidden="true" />
              {rangeText(closedDays[0], closedDays[closedDays.length - 1])} は
              {DEADLINE_CLOSED_MESSAGE}
            </li>
          )}
        </ul>
      )}

      <ul className="divide-y divide-border px-5">
        {days.map((d, i) => {
          const v = draft[d.date] ?? { choice: "", start: "", end: "" };
          if (d.closed) {
            const t = timesOf(v, presets);
            return (
              <li
                key={d.date}
                className="grid grid-cols-[4.5rem_1fr] items-center gap-x-3 py-2.5 sm:grid-cols-[6rem_1fr]"
                data-date={d.date}
                data-closed="true"
              >
                <span className="text-sm font-medium text-muted-foreground">{d.label}</span>
                <span className="flex items-center gap-1.5 text-sm text-muted-foreground">
                  <Lock className="size-3.5 shrink-0" aria-hidden="true" />
                  {t
                    ? formatBusinessRange(t.start, t.end, dayChange)
                    : v.choice === "off"
                      ? "入れない"
                      : "出していません"}
                </span>
              </li>
            );
          }
          const ov = overlapsFor(d.date);
          return (
            <li key={d.date} className="space-y-1.5 py-2.5" data-date={d.date}>
              <div className="grid grid-cols-[4.5rem_1fr] items-center gap-x-3 sm:grid-cols-[6rem_1fr_auto]">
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
                <select
                  aria-label={`${d.label} 入れる時間`}
                  value={v.choice}
                  onChange={(e) => choose(d.date, e.target.value)}
                  className={`${selectCls} ${v.choice === "off" ? "text-muted-foreground" : ""}`}
                >
                  <option value="">—（選ばなければ入れない）</option>
                  {presets.map((p, pi) => (
                    <option key={`${p.start}-${p.end}`} value={`p:${pi}`}>
                      {formatBusinessRange(p.start, p.end, dayChange)}
                    </option>
                  ))}
                  <option value="other">その他（時刻を選ぶ）</option>
                  <option value="off">入れない</option>
                </select>
                {i > 0 && (
                  <button
                    type="button"
                    onClick={() => copyFromPrev(i)}
                    className="col-start-2 mt-1.5 inline-flex min-h-8 w-fit items-center gap-1 rounded-md border border-border px-2 text-xs text-muted-foreground hover:bg-muted sm:col-start-3 sm:mt-0 sm:ml-2"
                  >
                    <Copy className="size-3.5" aria-hidden="true" />
                    前の日と同じ
                  </button>
                )}
              </div>
              {v.choice === "other" && (
                <div className="flex min-w-0 items-center gap-1.5 pl-[5.25rem] sm:pl-[6.75rem]">
                  <select
                    aria-label={`${d.label} 始まり`}
                    value={v.start}
                    onChange={(e) => update(d.date, { start: e.target.value })}
                    className={selectCls}
                  >
                    <option value="">始まり</option>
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
                    onChange={(e) => update(d.date, { end: e.target.value })}
                    className={selectCls}
                  >
                    <option value="">終わり</option>
                    {endOptions.map((o) => (
                      <option key={o.value} value={o.value}>
                        {o.label}
                      </option>
                    ))}
                  </select>
                </div>
              )}
              {ov.map((o, oi) => (
                <p
                  key={oi}
                  className="flex items-start gap-1 text-xs text-amber-800 sm:pl-[6.75rem]"
                  data-testid="overlap-warning"
                >
                  <TriangleAlert className="mt-0.5 size-3.5 shrink-0" aria-hidden="true" />
                  {o.kind === "shift"
                    ? `${o.storeName}の在店予定 ${o.label} と重なっています`
                    : `${o.storeName}にも ${o.label} を出しています（同じ時間に入れるのはどちらか1店です）`}
                </p>
              ))}
            </li>
          );
        })}
      </ul>

      {openDays.length > 0 && (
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
      )}
    </section>
  );
}
