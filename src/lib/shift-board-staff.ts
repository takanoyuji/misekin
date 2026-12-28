import "server-only";

import { db } from "@/lib/db";
import { sortBoardStaff } from "@/lib/business/board-order";

/**
 * 在店予定の表に出すスタッフを、表の並び順（左から）で返す。
 * boardOrder の小さい順、null（新しく入った人）は末尾。同じなら所属の主→名前順（2026-12-29 透）
 */
export async function listBoardStaff(storeId: string, organizationId: string) {
  const rows = await db.staffStore.findMany({
    where: { storeId, isActive: true, staff: { organizationId, status: "ACTIVE" } },
    orderBy: [{ isPrimary: "desc" }, { staff: { displayName: "asc" } }],
    select: { id: true, boardOrder: true, isInternalStaff: true, staff: { select: { id: true, displayName: true } } },
  });
  return sortBoardStaff(rows);
}
