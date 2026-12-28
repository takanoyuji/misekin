/**
 * 在店予定の表を半月ごとに出す（星狼 2026-12-29 透「1-15 16-30など、別ページで作業出来たらうれしい」）。
 * 期間（ふつうは月）が15日と16日をまたぐときだけ、前半（〜15日）・後半（16日〜）・全部 を選べる。
 * 日付は "YYYY-MM-DD"。文字列で比べる
 */
export type HalfKey = "1" | "2" | "all";

export interface HalfView {
  key: HalfKey;
  label: string;
  from: string;
  to: string;
}

/** 期間を半月に分ける。15日と16日をまたがない期間なら [] */
export function splitHalves(from: string, to: string): HalfView[] {
  const mid15 = `${from.slice(0, 8)}15`;
  const mid16 = `${from.slice(0, 8)}16`;
  if (!(from <= mid15 && to >= mid16)) return [];
  return [
    { key: "1", label: "前半（〜15日）", from, to: mid15 },
    { key: "2", label: "後半（16日〜）", from: mid16, to },
    { key: "all", label: "全部", from, to },
  ];
}

/**
 * 表に出す範囲を決める。param が "1" / "2" / "all" ならそれ、無いか不正なら
 * 今日が入っている半月（今日が期間の外なら前半）
 */
export function pickHalf(from: string, to: string, today: string, param?: string): HalfView | null {
  const halves = splitHalves(from, to);
  if (halves.length === 0) return null;
  const byParam = halves.find((h) => h.key === param);
  if (byParam) return byParam;
  const containing = halves.find((h) => h.key !== "all" && today >= h.from && today <= h.to);
  return containing ?? halves[0];
}
