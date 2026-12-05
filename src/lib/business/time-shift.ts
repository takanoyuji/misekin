/**
 * 時刻で組む出演予定（Store.timeBasedShifts。星狼 2026-12-05）の時刻の扱い。
 * DB に触らない純粋関数だけを置く。仕様の正は docs/requirements.md 3.11。
 *
 * - 入れる時間・出演予定は 30分単位の「HH:mm」で入出力する
 * - 1つの営業日は「切替時刻（dayChangeHour:dayChangeMinute）〜翌日の切替時刻」。
 *   切替時刻より前の時刻（例 切替6:00 で 2:00）は、営業日の翌日の時刻として解釈する。
 *   これで 23:00〜翌2:00 のような日跨ぎを「開始 23:00 / 終了 2:00」と書ける
 * - 終了は開始より後、かつ営業日の終わり（翌日の切替時刻）まで
 * - タイムゾーンは店舗のもので解釈する（shift-slot-time.ts と同じ理由。TZ 無しの文字列は
 *   サーバーのローカル時刻＝本番 UTC で読まれて9時間ずれる）
 */
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

/** 刻み（分） */
export const TIME_STEP_MINUTES = 30;

export interface DayChange {
  dayChangeHour: number;
  dayChangeMinute: number;
}

const HHMM = /^([01]\d|2[0-3]):([0-5]\d)$/;

function toMinutes(hhmm: string): number {
  const m = HHMM.exec(hhmm);
  if (!m) return NaN;
  return Number(m[1]) * 60 + Number(m[2]);
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

function fromMinutes(total: number): string {
  const t = ((total % 1440) + 1440) % 1440;
  return `${pad(Math.floor(t / 60))}:${pad(t % 60)}`;
}

/** "HH:mm" が30分刻みの正しい時刻か */
export function isHalfHourTime(hhmm: string): boolean {
  const m = toMinutes(hhmm);
  return Number.isFinite(m) && m % TIME_STEP_MINUTES === 0;
}

function changeMinutes(dc: DayChange): number {
  return dc.dayChangeHour * 60 + dc.dayChangeMinute;
}

/**
 * 営業日の始まり（切替時刻）から数えた分。切替時刻より前の時刻は翌日扱いで +24h。
 * 例 切替6:00: 18:00 → 720 / 2:00 → 1200 / 6:00 → 0
 */
export function minutesFromDayStart(hhmm: string, dc: DayChange): number {
  const m = toMinutes(hhmm);
  const c = changeMinutes(dc);
  return m >= c ? m - c : m + 1440 - c;
}

/** その時刻が営業日の翌日（日付が変わったあと）にあたるか。表示の「翌」に使う */
export function isNextCalendarDay(hhmm: string, dc: DayChange): boolean {
  return toMinutes(hhmm) < changeMinutes(dc);
}

/** 表示用。翌日の時刻は「翌2:00」、それ以外は「18:00」 */
export function formatBusinessTime(hhmm: string, dc: DayChange): string {
  if (!isNextCalendarDay(hhmm, dc)) return hhmm;
  const m = toMinutes(hhmm);
  return `翌${Math.floor(m / 60)}:${pad(m % 60)}`;
}

/** 表示用の区間。例「18:00〜21:30」「23:00〜翌2:00」 */
export function formatBusinessRange(start: string, end: string, dc: DayChange): string {
  return `${formatBusinessTime(start, dc)}〜${formatBusinessTime(end, dc)}`;
}

export interface TimeOption {
  value: string; // "HH:mm"
  label: string; // "18:00" / "翌2:00"
}

/**
 * 選択肢（30分刻み）。営業日の切替時刻から始めて1日分。
 * - 開始用: 切替時刻 〜 翌切替時刻の30分前
 * - 終了用: 切替時刻+30分 〜 翌切替時刻（"翌6:00" まで）
 */
export function timeOptions(dc: DayChange, kind: "start" | "end"): TimeOption[] {
  const c = changeMinutes(dc);
  const out: TimeOption[] = [];
  const from = kind === "start" ? 0 : TIME_STEP_MINUTES;
  const to = kind === "start" ? 1440 - TIME_STEP_MINUTES : 1440;
  // 切替時刻が30分刻みでない店（例 5:15）でも、時刻そのものは30分刻みに揃える
  const firstAligned = Math.ceil((c + from) / TIME_STEP_MINUTES) * TIME_STEP_MINUTES - c;
  for (let off = firstAligned; off <= to; off += TIME_STEP_MINUTES) {
    const v = fromMinutes(c + off);
    // 終了の「翌切替時刻」は 06:00 だが、営業日の頭の 06:00 と区別するため翌表記にする
    const label =
      kind === "end" && off === 1440
        ? `翌${Math.floor((c % 1440) / 60)}:${pad(c % 60)}`
        : formatBusinessTime(v, dc);
    out.push({ value: v, label });
  }
  return out;
}

export type RangeCheck =
  | { ok: true; startOffset: number; endOffset: number }
  | { ok: false; error: string };

/**
 * 開始・終了（"HH:mm"）を営業日の中の区間として検証する。
 * 終了が切替時刻ちょうど（例 6:00）のときは「翌6:00＝営業日の終わり」とみなす。
 */
export function checkBusinessRange(start: string, end: string, dc: DayChange): RangeCheck {
  if (!isHalfHourTime(start) || !isHalfHourTime(end)) {
    return { ok: false, error: "時刻は30分単位で選んでください" };
  }
  const s = minutesFromDayStart(start, dc);
  let e = minutesFromDayStart(end, dc);
  if (e === 0) e = 1440; // 翌切替時刻
  if (e <= s) {
    return { ok: false, error: "終わりは始まりより後にしてください" };
  }
  return { ok: true, startOffset: s, endOffset: e };
}

/** YYYY-MM-DD に日数を足す */
function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/**
 * 営業日・"HH:mm" から UTC の時刻を作る。切替時刻より前の時刻は翌日の日付で解釈する。
 * isEnd のとき、切替時刻ちょうどは営業日の終わり（翌日）とみなす。
 */
export function businessTimeToInstant(
  businessDate: string,
  hhmm: string,
  timezone: string,
  dc: DayChange,
  isEnd = false
): Date {
  const atChange = toMinutes(hhmm) === changeMinutes(dc);
  const nextDay = isNextCalendarDay(hhmm, dc) || (isEnd && atChange);
  const date = nextDay ? addDays(businessDate, 1) : businessDate;
  return fromZonedTime(`${date}T${hhmm}:00`, timezone);
}

/**
 * 営業日と開始・終了（"HH:mm"）から UTC の区間を作る。検証も兼ねる。
 */
export function toBusinessInterval(
  businessDate: string,
  start: string,
  end: string,
  timezone: string,
  dc: DayChange
): { ok: true; startAt: Date; endAt: Date } | { ok: false; error: string } {
  const check = checkBusinessRange(start, end, dc);
  if (!check.ok) return check;
  return {
    ok: true,
    startAt: businessTimeToInstant(businessDate, start, timezone, dc),
    endAt: businessTimeToInstant(businessDate, end, timezone, dc, true),
  };
}

/** UTC の時刻を店舗のタイムゾーンの "HH:mm" にする */
export function instantToTime(at: Date, timezone: string): string {
  return formatInTimeZone(at, timezone, "HH:mm");
}
