"use client";

/**
 * 在店予定の表（日×キャスト）。セルを押すと、その日のそのキャストの在店予定を30分単位で作る・直す・消す。
 * 同じ画面でキャストの入れる時間もお店が直せる（締め切りの後でも。2026-12-07）。
 * 仕様: docs/requirements.md 3.11
 */
import { useMemo, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import * as Dialog from "@radix-ui/react-dialog";
import { ChevronLeft, ChevronRight, Loader2, Send, TriangleAlert, Wand2, X } from "lucide-react";

import {
  fillTimeShiftsFromAvailability,
  moveStaffOnBoard,
  publishTimeShifts,
  removeTimeShift,
  setTimeAvailabilityByAdmin,
  setStaffInternalForStore,
  setTimeShiftDayTarget,
  upsertTimeShift,
} from "@/actions/time-shift";
import {
  formatBusinessRange,
  timeOptions,
  type DayChange,
  type TimePreset,
} from "@/lib/business/time-shift";
import { PAST_SHIFT_LOCKED_MESSAGE } from "@/lib/business/past-shift-lock";

interface DayLabel {
  date: string;
  label: string;
  isHoliday: boolean;
}
interface Cast {
  id: string;
  displayName: string;
  /** この店では内勤（人数をキャストと分けて数える。2026-12-29 透） */
  isInternal: boolean;
}
interface Availability {
  staffId: string;
  businessDate: string;
  type: "AVAILABLE" | "UNAVAILABLE" | "PREFERRED";
  start: string | null;
  end: string | null;
}
interface ShiftCell {
  id: string;
  staffId: string;
  businessDate: string;
  start: string;
  end: string;
  status: "DRAFT" | "PUBLISHED";
  revisionCount: number;
  startAt: string; // ISO
  endAt: string; // ISO
}
/** 同じキャストのほかの店の在店予定 */
interface OtherShift {
  staffId: string;
  businessDate: string;
  storeName: string;
  status: "DRAFT" | "PUBLISHED";
  startAt: string; // ISO
  endAt: string; // ISO
  label: string;
}

interface Props {
  organizationId: string;
  storeId: string;
  from: string;
  to: string;
  today: string;
  dayChange: DayChange;
  days: DayLabel[];
  casts: Cast[];
  availabilities: Availability[];
  shifts: ShiftCell[];
  presets: TimePreset[];
  otherShifts: OtherShift[];
  /** 日ごとの目標の在店人数 {"YYYY-MM-DD": 人数}（2026-12-27 透） */
  dayTargets: Record<string, number>;
}

interface Editing {
  cast: Cast;
  day: DayLabel;
  availability: Availability | undefined;
  shift: ShiftCell | undefined;
  others: OtherShift[];
}

function overlapsIso(a: { startAt: string; endAt: string }, b: { startAt: string; endAt: string }) {
  return new Date(a.startAt) < new Date(b.endAt) && new Date(b.startAt) < new Date(a.endAt);
}

const selectCls =
  "h-10 w-full rounded-md border border-input bg-background px-2 text-sm focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring";

export function TimeShiftBoard(props: Props) {
  const { organizationId, storeId, from, to, dayChange, days, casts, availabilities, shifts } =
    props;
  const { presets, otherShifts } = props;
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [message, setMessage] = useState<{ kind: "ok" | "error" | "warn"; text: string } | null>(null);
  const [editing, setEditing] = useState<Editing | null>(null);

  const availAt = useMemo(
    () => new Map(availabilities.map((a) => [`${a.staffId}:${a.businessDate}`, a])),
    [availabilities]
  );
  const shiftAt = useMemo(
    () => new Map(shifts.map((s) => [`${s.staffId}:${s.businessDate}`, s])),
    [shifts]
  );

  // 過ぎた日（今日の営業日より前）のシフトは変えられない（透 2026-12-29）。サーバーも弾く。
  // 件数とボタンは、実際に動く今日以降の分で数える
  const isPast = (date: string) => date < props.today;
  const draftCount = shifts.filter((s) => s.status === "DRAFT" && !isPast(s.businessDate)).length;
  const hasPastDays = days.some((d) => isPast(d.date));
  // 前半（1〜15日）・後半（16日〜）に分けて公開する（透 2026-12-27「いまのままでは後半まで出てしまう」）。
  // 期間が15日と16日をまたぐときだけボタンを出す。日付は "YYYY-MM-DD" なので文字列で比べる
  const mid15 = `${from.slice(0, 8)}15`;
  const mid16 = `${from.slice(0, 8)}16`;
  const halves =
    from <= mid15 && to >= mid16
      ? [
          { label: "前半（1〜15日）", from, to: mid15 },
          { label: "後半（16日〜）", from: mid16, to },
        ].map((h) => ({
          ...h,
          drafts: shifts.filter(
            (s) => s.status === "DRAFT" && !isPast(s.businessDate) && s.businessDate >= h.from && s.businessDate <= h.to
          ).length,
        }))
      : [];
  // 日ごとの在店予定の人数（下書き＋公開済み。同じ人は1人）。表の日付の下に出す（透 2026-12-27「その日これで何人なのかわかりにくい」）
  // キャストと内勤は分けて数え、目標人数はキャストの人数と比べる（透 2026-12-29「内勤さんは人数を別で考えたい」）
  const internalIds = new Set(casts.filter((c) => c.isInternal).map((c) => c.id));
  const staffByDay = new Map<string, { all: Set<string>; published: Set<string>; internal: Set<string> }>();
  for (const s of shifts) {
    const e = staffByDay.get(s.businessDate) ?? {
      all: new Set<string>(),
      published: new Set<string>(),
      internal: new Set<string>(),
    };
    if (internalIds.has(s.staffId)) e.internal.add(s.staffId);
    else {
      e.all.add(s.staffId);
      if (s.status === "PUBLISHED") e.published.add(s.staffId);
    }
    staffByDay.set(s.businessDate, e);
  }
  const hasInternal = internalIds.size > 0;
  const publishedCount = shifts.filter((s) => s.status === "PUBLISHED").length;
  const revisions = shifts.reduce((n, s) => n + s.revisionCount, 0);
  const submittedCasts = new Set(availabilities.map((a) => a.staffId));
  const fillable = availabilities.filter(
    (a) =>
      a.type !== "UNAVAILABLE" &&
      a.start &&
      a.end &&
      !isPast(a.businessDate) &&
      !shiftAt.has(`${a.staffId}:${a.businessDate}`) &&
      casts.some((c) => c.id === a.staffId)
  ).length;

  function run(
    confirmText: string | null,
    fn: () => Promise<{ error?: string; ok?: string }>
  ) {
    if (confirmText && !window.confirm(confirmText)) return;
    setMessage(null);
    startTransition(async () => {
      const r = await fn();
      if (r.error) setMessage({ kind: "error", text: r.error });
      else if (r.ok) setMessage({ kind: "ok", text: r.ok });
      router.refresh();
    });
  }

  function fill() {
    run(
      `入れる時間をそのまま在店予定（下書き）にします。すでに予定がある日はそのままです。\n対象 ${fillable}件`,
      async () => {
        const r = await fillTimeShiftsFromAvailability(organizationId, { storeId, from, to });
        return r.error
          ? { error: r.error }
          : {
              ok:
                `下書きを${r.createdCount ?? 0}件作りました` +
                (r.overlapCount
                  ? `。うち${r.overlapCount}件はほかの店の在店予定と重なっています（表の⚠）`
                  : ""),
            };
      }
    );
  }

  function publish(range?: { label: string; from: string; to: string; drafts: number }) {
    const f = range?.from ?? from;
    const t = range?.to ?? to;
    run(
      `${range ? `${range.label}の` : ""}下書き ${range ? range.drafts : draftCount}件を公開します。公開するとキャストの画面に出ます。`,
      async () => {
        const r = await publishTimeShifts(organizationId, { storeId, from: f, to: t });
        return r.error ? { error: r.error } : { ok: `${r.publishedCount ?? 0}件を公開しました` };
      }
    );
  }

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-x-6 gap-y-2 rounded-xl border border-border bg-card px-5 py-4 text-sm shadow-sm">
        <span>
          入れる時間を出した人{" "}
          <strong className="font-numeric">
            {submittedCasts.size} / {casts.length}
          </strong>
        </span>
        <span>
          下書き <strong className="font-numeric">{draftCount}</strong>
        </span>
        <span>
          公開済み <strong className="font-numeric">{publishedCount}</strong>
        </span>
        <span title="公開後に時刻を直した・取り消した回数">
          公開後の変更 <strong className="font-numeric">{revisions}</strong>
        </span>
        <div className="ml-auto flex flex-wrap gap-2">
          <button
            type="button"
            onClick={fill}
            disabled={isPending || fillable === 0}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-border bg-background px-3 text-sm font-medium hover:bg-muted disabled:pointer-events-none disabled:opacity-50"
          >
            <Wand2 className="size-4" aria-hidden="true" />
            入れる時間どおりに下書きを作る（{fillable}）
          </button>
          {halves.map((h) => (
            <button
              key={h.from}
              type="button"
              onClick={() => publish(h)}
              disabled={isPending || h.drafts === 0}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-md border border-primary px-3 text-sm font-medium text-primary hover:bg-primary/10 disabled:pointer-events-none disabled:opacity-50"
            >
              <Send className="size-4" aria-hidden="true" />
              {h.label}を公開（{h.drafts}）
            </button>
          ))}
          <button
            type="button"
            onClick={() => publish()}
            disabled={isPending || draftCount === 0}
            className="inline-flex min-h-9 items-center gap-1.5 rounded-md bg-primary px-3 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:pointer-events-none disabled:opacity-50"
          >
            {isPending ? (
              <Loader2 className="size-4 animate-spin" aria-hidden="true" />
            ) : (
              <Send className="size-4" aria-hidden="true" />
            )}
            {halves.length ? "全部を公開" : "公開する"}（{draftCount}）
          </button>
        </div>
      </div>

      {message && (
        <p
          role={message.kind === "error" ? "alert" : "status"}
          className={`text-sm ${
            message.kind === "error"
              ? "text-destructive"
              : message.kind === "warn"
                ? "text-amber-800"
                : "text-green-700"
          }`}
        >
          {message.text}
        </p>
      )}

      {hasPastDays && (
        <p className="text-xs text-muted-foreground" data-testid="past-shift-note">
          {PAST_SHIFT_LOCKED_MESSAGE}（灰色の日）
        </p>
      )}

      <div className="flex flex-wrap gap-4 text-xs text-muted-foreground">
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block size-3 rounded-sm border border-green-300 bg-green-50" />
          入れる時間
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block size-3 rounded-sm border border-dashed border-amber-500 bg-amber-50" />
          在店予定（下書き）
        </span>
        <span className="inline-flex items-center gap-1.5">
          <span className="inline-block size-3 rounded-sm bg-blue-600" />
          在店予定（公開済み）
        </span>
      </div>

      {casts.length === 0 ? (
        <div className="rounded-xl border border-border bg-card p-8 text-center text-sm text-muted-foreground">
          この店舗に所属しているキャストがいません。
        </div>
      ) : (
        // 表の中でスクロールさせ、名前の行（上）と日付の列（左）を固定する（透 2026-12-29「上までさかのぼらないといけないため、見づらい」）
        <div
          className="max-h-[calc(100dvh-12rem)] min-h-64 overflow-auto rounded-xl border border-border bg-card shadow-sm"
          data-testid="time-shift-scroll"
        >
          {/* 表は中身の幅だけにする。w-full だとキャストが少ない店で1人の列が画面いっぱいに広がり見づらい（透 2026-12-26）*/}
          <table className="w-max border-collapse text-xs" data-testid="time-shift-table">
            <thead>
              <tr className="bg-muted/50">
                <th
                  scope="col"
                  className="sticky left-0 top-0 z-30 min-w-[5.5rem] border-b border-border bg-muted px-2 py-2 text-left font-medium"
                >
                  日付
                </th>
                {casts.map((c, ci) => (
                  <th
                    key={c.id}
                    scope="col"
                    className="sticky top-0 z-20 w-24 min-w-24 max-w-28 border-b border-l border-border bg-muted px-2 py-2 text-left align-top font-medium break-words"
                    data-internal={c.isInternal ? "1" : undefined}
                  >
                    <span className="block">{c.displayName}</span>
                    <label className="mt-1 inline-flex cursor-pointer items-center gap-1 text-[10px] font-normal text-muted-foreground">
                      <input
                        type="checkbox"
                        checked={c.isInternal}
                        disabled={isPending}
                        onChange={(e) => {
                          const v = e.currentTarget.checked;
                          run(null, async () => {
                            const r = await setStaffInternalForStore(organizationId, storeId, c.id, v);
                            return r.error ? { error: r.error } : {};
                          });
                        }}
                        className="size-3"
                        aria-label={`${c.displayName} をこの店の内勤として数える`}
                      />
                      内勤
                    </label>
                    {/* 並び順を店ごとに動かす（透 2026-12-29「並び順を自分で動かしたい」）。スマホでも押せるボタンにする */}
                    <span className="mt-1 flex gap-1" data-testid="board-move">
                      <button
                        type="button"
                        onClick={() =>
                          run(null, async () => {
                            const r = await moveStaffOnBoard(organizationId, storeId, c.id, -1);
                            return r.error ? { error: r.error } : {};
                          })
                        }
                        disabled={isPending || ci === 0}
                        aria-label={`${c.displayName} を左へ`}
                        className="inline-flex size-7 items-center justify-center rounded border border-border bg-background hover:bg-muted disabled:opacity-30"
                      >
                        <ChevronLeft className="size-3.5" aria-hidden="true" />
                      </button>
                      <button
                        type="button"
                        onClick={() =>
                          run(null, async () => {
                            const r = await moveStaffOnBoard(organizationId, storeId, c.id, 1);
                            return r.error ? { error: r.error } : {};
                          })
                        }
                        disabled={isPending || ci === casts.length - 1}
                        aria-label={`${c.displayName} を右へ`}
                        className="inline-flex size-7 items-center justify-center rounded border border-border bg-background hover:bg-muted disabled:opacity-30"
                      >
                        <ChevronRight className="size-3.5" aria-hidden="true" />
                      </button>
                    </span>
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {days.map((d) => (
                <tr
                  key={d.date}
                  className={d.date === props.today ? "bg-primary/5" : isPast(d.date) ? "bg-muted/40" : ""}
                  data-past={isPast(d.date) ? "1" : undefined}
                >
                  <th
                    scope="row"
                    className={`sticky left-0 z-10 border-b border-border bg-card px-2 py-1.5 text-left font-medium ${
                      d.isHoliday || d.label.includes("日)")
                        ? "text-red-600"
                        : d.label.includes("土)")
                          ? "text-blue-600"
                          : ""
                    }`}
                  >
                    {d.label}
                    {(() => {
                      const n = staffByDay.get(d.date);
                      const count = n?.all.size ?? 0;
                      const target = props.dayTargets[d.date];
                      const short = target !== undefined && count < target;
                      return (
                        <span
                          className={`block text-[10px] font-normal ${short ? "text-red-600" : "text-muted-foreground"}`}
                          data-testid="day-staff-count"
                          data-short={short ? "1" : undefined}
                        >
                          {hasInternal ? "キャスト " : "在店 "}
                          <strong className={`font-numeric ${short ? "text-red-600" : "text-foreground"}`}>{count}</strong>
                          {target !== undefined ? ` / ${target}` : ""}人
                          {n && n.published.size < n.all.size && `（公開${n.published.size}）`}
                          {hasInternal && (
                            <span className="block" data-testid="day-internal-count">
                              内勤 <strong className="font-numeric text-foreground">{n?.internal.size ?? 0}</strong>人
                            </span>
                          )}
                        </span>
                      );
                    })()}
                    <DayTargetInput
                      key={`${d.date}:${props.dayTargets[d.date] ?? ""}`}
                      value={props.dayTargets[d.date]}
                      disabled={isPending}
                      onSave={(v) =>
                        run(null, async () => {
                          const r = await setTimeShiftDayTarget(organizationId, storeId, d.date, v);
                          return r.error ? { error: r.error } : {};
                        })
                      }
                    />
                  </th>
                  {casts.map((c) => {
                    const a = availAt.get(`${c.id}:${d.date}`);
                    const s = shiftAt.get(`${c.id}:${d.date}`);
                    const elsewhere = otherShifts.filter(
                      (o) => o.staffId === c.id && o.businessDate === d.date
                    );
                    return (
                      <td key={c.id} className="border-b border-l border-border p-0 align-top">
                        <button
                          type="button"
                          onClick={() =>
                            setEditing({ cast: c, day: d, availability: a, shift: s, others: elsewhere })
                          }
                          disabled={isPast(d.date)}
                          title={isPast(d.date) ? PAST_SHIFT_LOCKED_MESSAGE : undefined}
                          aria-label={
                            isPast(d.date)
                              ? `${d.label} ${c.displayName} の在店予定（過ぎた日のため変更できません）`
                              : `${d.label} ${c.displayName} の在店予定を編集`
                          }
                          className="flex min-h-12 w-full flex-col items-start gap-1 px-1.5 py-1.5 text-left hover:bg-muted/60 disabled:cursor-not-allowed disabled:hover:bg-transparent"
                        >
                          {a ? (
                            a.type === "UNAVAILABLE" || !a.start || !a.end ? (
                              <span className="text-muted-foreground">入れない</span>
                            ) : (
                              // 在店予定を入れたら、入れる時間の色は消して文字だけにする（2026-12-27 透「見づらいので背景の色をオフ」）
                              <span
                                className={`whitespace-nowrap rounded-sm px-1 font-numeric ${
                                  s ? "text-muted-foreground" : "border border-green-300 bg-green-50 text-green-800"
                                }`}
                                data-avail-plain={s ? "1" : undefined}
                              >
                                {formatBusinessRange(a.start, a.end, dayChange)}
                              </span>
                            )
                          ) : null}
                          {s && (
                            <span
                              className={`whitespace-nowrap rounded-sm px-1 font-numeric font-medium ${
                                s.status === "PUBLISHED"
                                  ? "bg-blue-600 text-white"
                                  : "border border-dashed border-amber-500 bg-amber-50 text-amber-900"
                              }`}
                              data-status={s.status}
                            >
                              {formatBusinessRange(s.start, s.end, dayChange)}
                            </span>
                          )}
                          {elsewhere.map((o, oi) => {
                            const clash = s ? overlapsIso(s, o) : false;
                            return (
                              <span
                                key={oi}
                                className={`inline-flex items-center gap-0.5 whitespace-nowrap ${
                                  clash ? "font-medium text-amber-800" : "text-muted-foreground"
                                }`}
                                data-overlap={clash ? "1" : undefined}
                                title={clash ? "ほかの店の在店予定と重なっています" : "ほかの店の在店予定"}
                              >
                                {clash && <TriangleAlert className="size-3" aria-hidden="true" />}
                                {o.storeName} {o.label}
                              </span>
                            );
                          })}
                        </button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      <ShiftDialog
        key={editing ? `${editing.cast.id}:${editing.day.date}:${editing.shift?.id ?? ""}` : "none"}
        organizationId={organizationId}
        storeId={storeId}
        dayChange={dayChange}
        presets={presets}
        editing={editing}
        onClose={() => setEditing(null)}
        onWarn={(ws) => setMessage({ kind: "warn", text: `保存しました。${ws.join(" / ")}` })}
      />
    </div>
  );
}

function ShiftDialog({
  organizationId,
  storeId,
  dayChange,
  editing,
  onClose,
  onWarn,
  presets,
}: {
  organizationId: string;
  storeId: string;
  dayChange: DayChange;
  editing: Editing | null;
  onClose: () => void;
  onWarn: (warnings: string[]) => void;
  presets: TimePreset[];
}) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const avail =
    editing?.availability && editing.availability.type !== "UNAVAILABLE"
      ? editing.availability
      : undefined;
  const [start, setStart] = useState(editing?.shift?.start ?? avail?.start ?? "");
  const [end, setEnd] = useState(editing?.shift?.end ?? avail?.end ?? "");

  const startOptions = useMemo(() => timeOptions(dayChange, "start"), [dayChange]);
  const endOptions = useMemo(() => timeOptions(dayChange, "end"), [dayChange]);

  if (!editing) return null;
  const { cast, day, shift } = editing;

  function save() {
    if (!start || !end) {
      setError("始まりと終わりを選んでください");
      return;
    }
    setError(null);
    startTransition(async () => {
      const r = await upsertTimeShift(organizationId, {
        storeId,
        staffId: cast.id,
        businessDate: day.date,
        start,
        end,
      });
      if (r.error) {
        setError(r.error);
        return;
      }
      if (r.warnings?.length) onWarn(r.warnings);
      router.refresh();
      onClose();
    });
  }

  /** キャストの入れる時間をお店で直す（締め切り後も）。off=true で「入れない」 */
  function saveAvailability(off: boolean) {
    if (!off && (!start || !end)) {
      setError("始まりと終わりを選んでください");
      return;
    }
    setError(null);
    startTransition(async () => {
      const r = await setTimeAvailabilityByAdmin(organizationId, {
        storeId,
        staffId: cast.id,
        businessDate: day.date,
        start: off ? null : start,
        end: off ? null : end,
      });
      if (r.error) {
        setError(r.error);
        return;
      }
      router.refresh();
      onClose();
    });
  }

  function remove() {
    if (!shift) return;
    if (
      shift.status === "PUBLISHED" &&
      !window.confirm("公開済みの在店予定を取り消します。キャストの画面から消えます。")
    )
      return;
    setError(null);
    startTransition(async () => {
      const r = await removeTimeShift(organizationId, shift.id);
      if (r.error) {
        setError(r.error);
        return;
      }
      router.refresh();
      onClose();
    });
  }

  return (
    <Dialog.Root open onOpenChange={(o) => !o && onClose()}>
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-40 bg-black/40" />
        <Dialog.Content className="fixed left-1/2 top-1/2 z-50 w-[calc(100vw-2rem)] max-w-sm -translate-x-1/2 -translate-y-1/2 rounded-xl border border-border bg-card p-5 shadow-lg focus:outline-none">
          <div className="flex items-start justify-between gap-3">
            <div>
              <Dialog.Title className="text-base font-semibold">
                {cast.displayName}
              </Dialog.Title>
              <Dialog.Description className="text-sm text-muted-foreground">
                {day.label} の在店予定
                {shift && (shift.status === "PUBLISHED" ? "（公開済み）" : "（下書き）")}
              </Dialog.Description>
            </div>
            <Dialog.Close
              aria-label="閉じる"
              className="inline-flex size-8 items-center justify-center rounded-md hover:bg-muted"
            >
              <X className="size-4" aria-hidden="true" />
            </Dialog.Close>
          </div>

          <p className="mt-4 text-sm">
            入れる時間:{" "}
            {editing.availability ? (
              avail?.start && avail.end ? (
                <span className="font-numeric font-medium text-green-800">
                  {formatBusinessRange(avail.start, avail.end, dayChange)}
                </span>
              ) : (
                <span className="text-muted-foreground">入れない</span>
              )
            ) : (
              <span className="text-muted-foreground">まだ出していない</span>
            )}
          </p>

          <div className="mt-3 flex items-center gap-2">
            <select
              aria-label="始まり"
              value={start}
              onChange={(e) => setStart(e.target.value)}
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
              aria-label="終わり"
              value={end}
              onChange={(e) => setEnd(e.target.value)}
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
          {presets.length > 0 && (
            <div className="mt-3 flex flex-wrap gap-1.5" aria-label="時間の型">
              {presets.map((p) => (
                <button
                  key={`${p.start}-${p.end}`}
                  type="button"
                  onClick={() => {
                    setStart(p.start);
                    setEnd(p.end);
                  }}
                  className={`min-h-8 rounded-md border px-2 font-numeric text-xs ${
                    start === p.start && end === p.end
                      ? "border-primary bg-primary text-primary-foreground"
                      : "border-border hover:bg-muted"
                  }`}
                >
                  {formatBusinessRange(p.start, p.end, dayChange)}
                </button>
              ))}
            </div>
          )}
          {editing.others.length > 0 && (
            <ul className="mt-3 space-y-1 text-xs text-amber-800">
              {editing.others.map((o, i) => (
                <li key={i} className="flex items-center gap-1">
                  <TriangleAlert className="size-3.5 shrink-0" aria-hidden="true" />
                  この日は{o.storeName}の在店予定（{o.status === "PUBLISHED" ? "公開済み" : "下書き"}）
                  {o.label} があります
                </li>
              ))}
            </ul>
          )}
          {avail?.start && avail.end && (
            <button
              type="button"
              onClick={() => {
                setStart(avail.start!);
                setEnd(avail.end!);
              }}
              className="mt-2 text-xs text-primary underline underline-offset-2"
            >
              入れる時間と同じにする
            </button>
          )}
          {shift?.status === "PUBLISHED" && (
            <p className="mt-3 text-xs text-amber-800">
              公開済みです。直すと「公開後の変更」に数えます。
            </p>
          )}

          <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
            <span className="text-muted-foreground">入れる時間を直す:</span>
            <button
              type="button"
              onClick={() => saveAvailability(false)}
              disabled={isPending}
              className="text-primary underline underline-offset-2 disabled:opacity-50"
            >
              上の時刻にする
            </button>
            <button
              type="button"
              onClick={() => saveAvailability(true)}
              disabled={isPending}
              className="text-primary underline underline-offset-2 disabled:opacity-50"
            >
              入れないにする
            </button>
          </div>

          {error && (
            <p className="mt-3 text-sm text-destructive" role="alert">
              {error}
            </p>
          )}

          <div className="mt-5 flex items-center justify-between gap-2">
            {shift ? (
              <button
                type="button"
                onClick={remove}
                disabled={isPending}
                className="inline-flex min-h-9 items-center rounded-md border border-red-300 px-3 text-sm font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
              >
                {shift.status === "PUBLISHED" ? "取り消す" : "消す"}
              </button>
            ) : (
              <span />
            )}
            <button
              type="button"
              onClick={save}
              disabled={isPending}
              className="inline-flex min-h-9 items-center gap-1.5 rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground hover:bg-primary/90 disabled:opacity-50"
            >
              {isPending && <Loader2 className="size-4 animate-spin" aria-hidden="true" />}
              保存
            </button>
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}

/** 日付の下の「目標 □人」。数字を入れて欄を離れると保存。空にすると目標を消す（2026-12-27 透「日毎で足りる」） */
function DayTargetInput({
  value,
  disabled,
  onSave,
}: {
  value: number | undefined;
  disabled: boolean;
  onSave: (v: number | null) => void;
}) {
  const [text, setText] = useState(value === undefined ? "" : String(value));
  function commit() {
    const t = text.trim();
    const next = t === "" ? null : Number(t);
    if (next !== null && (!Number.isInteger(next) || next < 0)) {
      setText(value === undefined ? "" : String(value));
      return;
    }
    if ((next ?? undefined) === value) return;
    onSave(next);
  }
  return (
    <label className="mt-0.5 flex items-center gap-1 text-[10px] font-normal text-muted-foreground">
      目標
      <input
        type="number"
        inputMode="numeric"
        min={0}
        max={30}
        value={text}
        disabled={disabled}
        onChange={(e) => setText(e.target.value)}
        onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === "Enter") (e.target as HTMLInputElement).blur();
        }}
        aria-label="この日の目標の在店人数"
        className="h-5 w-9 rounded border border-input bg-background px-1 text-right font-numeric text-[11px] text-foreground"
      />
      人
    </label>
  );
}
