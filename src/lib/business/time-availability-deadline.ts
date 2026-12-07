/**
 * 入れる時間の提出の締め切り（Store.timeAvailabilityDeadlines。星狼 2026-12-07）。
 * DB に触らない純粋関数だけを置く。仕様の正は docs/requirements.md 3.11。
 *
 * - 店ごとに「対象の日（月の何日〜何日）」と「締め切り（その◯か月前の何日 24時）」の組を持つ
 *   星狼: 1〜15日の分は前月25日24時まで / 16日〜月末の分は前月28日24時まで（店長 透 2026-12-06）
 * - 24時＝その日の終わり（翌日 0:00）。店舗のタイムゾーンの暦日で数える（営業日の切替時刻 6:00 とは関係しない）
 * - 締め切りを過ぎた日の入れる時間は、キャスト本人は追加・変更できない（管理者は直せる）
 * - 組を1つも持たない店（既定）は締め切りなし（従来どおり）
 */
import { fromZonedTime } from "date-fns-tz";

export interface DeadlineRule {
  /** 対象の日（月の何日から。1〜31） */
  fromDay: number;
  /** 対象の日（月の何日まで。1〜31。31 で月末まで） */
  toDay: number;
  /** 何か月前か（0=当月 / 1=前月 / 2=前々月） */
  monthsBefore: number;
  /** その月の何日の24時まで（1〜31。月の日数を超えたら月末） */
  closeDay: number;
}

export const DEADLINE_CLOSED_MESSAGE = "締め切りを過ぎています。変更はお店に連絡してください";

const MONTH_WORD: Record<number, string> = { 0: "当月", 1: "前月", 2: "前々月" };

function isInt(v: unknown, min: number, max: number): v is number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max;
}

/** 保存値（JSON）から組を読む。壊れた組・重なる組は捨てる */
export function parseDeadlineRules(value: unknown): DeadlineRule[] {
  if (!Array.isArray(value)) return [];
  const out: DeadlineRule[] = [];
  for (const v of value) {
    if (!v || typeof v !== "object") continue;
    const { fromDay, toDay, monthsBefore, closeDay } = v as Record<string, unknown>;
    if (!isInt(fromDay, 1, 31) || !isInt(toDay, 1, 31) || fromDay > toDay) continue;
    if (!isInt(monthsBefore, 0, 2) || !isInt(closeDay, 1, 31)) continue;
    if (out.some((r) => fromDay <= r.toDay && r.fromDay <= toDay)) continue;
    out.push({ fromDay, toDay, monthsBefore, closeDay });
  }
  return out.sort((a, b) => a.fromDay - b.fromDay);
}

function daysInMonth(year: number, month1: number): number {
  return new Date(Date.UTC(year, month1, 0)).getUTCDate();
}

function pad(n: number): string {
  return String(n).padStart(2, "0");
}

/** 営業日（YYYY-MM-DD）にかかる組と、締め切りの日（YYYY-MM-DD。この日の24時まで） */
export function deadlineDateFor(businessDate: string, rules: DeadlineRule[]): string | null {
  const [y, m, d] = businessDate.split("-").map(Number);
  const rule = rules.find((r) => d >= r.fromDay && d <= r.toDay);
  if (!rule) return null;
  let year = y;
  let month = m - rule.monthsBefore;
  while (month < 1) {
    month += 12;
    year -= 1;
  }
  const day = Math.min(rule.closeDay, daysInMonth(year, month));
  return `${year}-${pad(month)}-${pad(day)}`;
}

/** 締め切りの時刻（締め切り日の翌日 0:00、店舗のタイムゾーン）。締め切りが無ければ null */
export function deadlineInstantFor(
  businessDate: string,
  rules: DeadlineRule[],
  timezone: string
): Date | null {
  const date = deadlineDateFor(businessDate, rules);
  if (!date) return null;
  const next = new Date(`${date}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return fromZonedTime(`${next.toISOString().slice(0, 10)}T00:00:00`, timezone);
}

/** その日の入れる時間が締め切りを過ぎているか（キャスト本人が変えられないか） */
export function isPastDeadline(
  businessDate: string,
  rules: DeadlineRule[],
  timezone: string,
  now: Date
): boolean {
  const at = deadlineInstantFor(businessDate, rules, timezone);
  return at !== null && now.getTime() >= at.getTime();
}

/** 表示用「11/25 24時まで」 */
export function formatDeadline(deadlineDate: string): string {
  const [, m, d] = deadlineDate.split("-").map(Number);
  return `${m}/${d} 24時まで`;
}

/** 設定画面の表示用。1行1組「1-15: 前月25日」 */
export function formatDeadlineRules(rules: DeadlineRule[]): string {
  return rules
    .map((r) => `${r.fromDay}-${r.toDay}: ${MONTH_WORD[r.monthsBefore]}${r.closeDay}日`)
    .join("\n");
}

/**
 * 「1-15: 前月25日」「16-31 前月28日」のような入力を組の並びにする（空なら締め切りなし）。
 * 区切りは改行かカンマ。月の言い方は 当月・今月・前月・先月・前々月。「日」「:」は省いてよい。
 */
export function parseDeadlineRuleText(
  text: string
): { ok: true; rules: DeadlineRule[] } | { ok: false; error: string } {
  const items = text
    .split(/[,、，\n]/)
    .map((s) => s.trim())
    .filter(Boolean);
  const rules: DeadlineRule[] = [];
  const months: Record<string, number> = { 当月: 0, 今月: 0, 前月: 1, 先月: 1, 前々月: 2 };
  for (const item of items) {
    const m =
      /^(\d{1,2})\s*日?\s*[-〜~～]\s*(\d{1,2})\s*日?\s*(?:分)?\s*[:：]?\s*(当月|今月|前月|先月|前々月)\s*(\d{1,2})\s*日?$/.exec(
        item
      );
    if (!m) return { ok: false, error: `「${item}」を読めません（例: 1-15: 前月25日）` };
    const rule: DeadlineRule = {
      fromDay: Number(m[1]),
      toDay: Number(m[2]),
      monthsBefore: months[m[3]],
      closeDay: Number(m[4]),
    };
    if (!isInt(rule.fromDay, 1, 31) || !isInt(rule.toDay, 1, 31) || rule.fromDay > rule.toDay) {
      return { ok: false, error: `「${item}」: 対象の日は 1〜31 で、前が後より小さくなるように書いてください` };
    }
    if (!isInt(rule.closeDay, 1, 31)) {
      return { ok: false, error: `「${item}」: 締め切りの日は 1〜31 で書いてください` };
    }
    if (rule.monthsBefore === 0 && rule.closeDay >= rule.fromDay) {
      return { ok: false, error: `「${item}」: 当月の締め切りは対象の日より前にしてください` };
    }
    if (rules.some((r) => rule.fromDay <= r.toDay && r.fromDay <= rule.toDay)) {
      return { ok: false, error: `「${item}」: ほかの行と対象の日が重なっています` };
    }
    rules.push(rule);
  }
  if (rules.length > 6) return { ok: false, error: "締め切りは6行までにしてください" };
  return { ok: true, rules: rules.sort((a, b) => a.fromDay - b.fromDay) };
}

