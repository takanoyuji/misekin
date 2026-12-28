/**
 * 過ぎた日のシフト（在店予定）を変えられないようにする（星狼 透 2026-12-29
 * 「過ぎてしまった日付のシフトはここで言わないと変更できないようにして。間違って変更してしまうため」）。
 *
 * - 「過ぎた日」= 店の今日の営業日（切替時刻 dayChangeHour:dayChangeMinute で日付が変わる）より前の営業日。
 *   深夜0〜切替時刻の間は、まだ前の日の営業日なので、その日のシフトは直せる
 * - ロールに関係なく、作成・時刻の変更・削除・取消・公開・自動生成・担当替えのどれもできない
 * - 直したいときは Claude（LINE の claude相談）に頼む運用。打刻・勤怠の修正はこの対象ではない
 */
import { getBusinessDate } from "@/lib/business/business-day";

export const PAST_SHIFT_LOCKED_MESSAGE =
  "過ぎた日のシフトは変更できません。直すときは Claude（LINE の claude相談）に頼んでください";

export interface DayChangeStore {
  timezone: string;
  dayChangeHour: number;
  dayChangeMinute: number;
}

/** 店の今日の営業日（YYYY-MM-DD） */
export function todayBusinessDate(store: DayChangeStore, now: Date = new Date()): string {
  return getBusinessDate(now, store.timezone, store.dayChangeHour, store.dayChangeMinute);
}

/** 営業日 businessDate が、店の今日より前（＝変更不可）か */
export function isPastBusinessDate(
  businessDate: string,
  store: DayChangeStore,
  now: Date = new Date()
): boolean {
  return businessDate < todayBusinessDate(store, now);
}

/**
 * 期間指定の一括操作（公開・自動生成・入れる時間から作る）の開始日を、今日に切り上げる。
 * 期間がまるごと過去なら null（何もしない）
 */
export function clampRangeToEditable(
  from: string,
  to: string,
  store: DayChangeStore,
  now: Date = new Date()
): { from: string; to: string } | null {
  const today = todayBusinessDate(store, now);
  const start = from < today ? today : from;
  return start <= to ? { from: start, to } : null;
}
