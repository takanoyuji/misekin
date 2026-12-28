/**
 * 在店予定の表の名前の並び（星狼 2026-12-29 透）。boardOrder の小さい順、null（まだ動かしていない・新しく入った人）は末尾。
 * 同じ順位どうしは、渡された順（所属の主→名前順）を保つ
 */
export function sortBoardStaff<T extends { boardOrder: number | null }>(rows: T[]): T[] {
  return rows
    .map((r, i) => ({ r, i }))
    .sort((a, b) => {
      const ao = a.r.boardOrder ?? Number.POSITIVE_INFINITY;
      const bo = b.r.boardOrder ?? Number.POSITIVE_INFINITY;
      return ao === bo ? a.i - b.i : ao - bo;
    })
    .map((x) => x.r);
}
