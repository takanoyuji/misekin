/**
 * 人が足りない日（星狼 2026-12-29 透「この日は人数が足りないので、出られる人は連絡を」をキャストの画面の一番上に）。
 * - 対象は、今日から、その店の公開済みの在店予定がある最後の日まで
 * - その日に公開済みの在店予定があるキャスト（内勤を除く）が MAX_CAST_FOR_SHORT 人以下なら「足りない」
 *   （内勤が何人いても、キャストが1名以下なら足りない）
 * - 店休日の仕組みはみせ勤に無い。代わりに、公開済みの在店予定が誰にも（内勤も）無い日は休みとみなして出さない
 *   （休みの日は在店予定を入れない運用のため。12/31 の休みが「足りない」と出ないように）
 * 日付は "YYYY-MM-DD"
 */
export const MAX_CAST_FOR_SHORT = 1;

export function addDaysStr(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

export function findShortDays(
  today: string,
  published: { staffId: string; businessDate: string }[],
  internalStaffIds: Set<string>,
  closedDates: Set<string> = new Set()
): string[] {
  const future = published.filter((s) => s.businessDate >= today);
  if (future.length === 0) return [];
  const last = future.reduce((m, s) => (s.businessDate > m ? s.businessDate : m), today);
  const casts = new Map<string, Set<string>>();
  const anyone = new Set(future.map((s) => s.businessDate));
  for (const s of future) {
    if (internalStaffIds.has(s.staffId)) continue;
    const set = casts.get(s.businessDate) ?? new Set<string>();
    set.add(s.staffId);
    casts.set(s.businessDate, set);
  }
  const out: string[] = [];
  for (let d = today; d <= last; d = addDaysStr(d, 1)) {
    if (closedDates.has(d) || !anyone.has(d)) continue;
    if ((casts.get(d)?.size ?? 0) <= MAX_CAST_FOR_SHORT) out.push(d);
  }
  return out;
}

const WEEK = ["日", "月", "火", "水", "木", "金", "土"];
/** "12/31（水）" */
export function formatShortDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  return `${d.getUTCMonth() + 1}/${d.getUTCDate()}（${WEEK[d.getUTCDay()]}）`;
}
