import { db } from "@/lib/db";

/**
 * その人が見る店がすべて「時刻で組む出演予定」の店（Store.timeBasedShifts）か。
 * メニューの言葉（シフト希望→入れる時間 / シフト管理→出演予定）を切り替えるのに使う。
 * - MEMBER: 自分が所属する店（有効な StaffStore）
 * - ADMIN: 担当店舗（StoreAdmin。無ければ組織の全店）
 * - OWNER: 組織の全店
 * 該当する店が1つも無ければ false（従来の言葉のまま）。
 */
export async function isTimeBasedShiftsOnly(
  userId: string,
  organizationId: string,
  role: "OWNER" | "ADMIN" | "MEMBER" | null
): Promise<boolean> {
  if (!role) return false;

  let flags: boolean[] = [];
  if (role === "MEMBER") {
    const rows = await db.staffStore.findMany({
      where: {
        isActive: true,
        staff: { userId, organizationId },
        store: { isActive: true },
      },
      select: { store: { select: { timeBasedShifts: true } } },
    });
    flags = rows.map((r) => r.store.timeBasedShifts);
  } else {
    const scoped =
      role === "ADMIN"
        ? await db.storeAdmin.findMany({
            where: { member: { userId, organizationId, isActive: true } },
            select: { store: { select: { timeBasedShifts: true, isActive: true } } },
          })
        : [];
    if (scoped.length > 0) {
      flags = scoped.filter((r) => r.store.isActive).map((r) => r.store.timeBasedShifts);
    } else {
      const stores = await db.store.findMany({
        where: { organizationId, isActive: true },
        select: { timeBasedShifts: true },
      });
      flags = stores.map((s) => s.timeBasedShifts);
    }
  }
  return flags.length > 0 && flags.every(Boolean);
}
