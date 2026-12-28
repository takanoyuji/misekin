import "server-only";

import { db } from "@/lib/db";
import { getBusinessDate } from "@/lib/business/business-day";
import { findShortDays } from "@/lib/business/short-days";

/**
 * スタッフが所属している「時刻で組む店」（星狼）ごとに、人が足りない日を返す（2026-12-29 透）。
 * 判定は findShortDays。数えるのは公開済みの在店予定だけ（キャストに見えている予定）
 */
export async function getShortDaysForStaff(staffId: string, organizationId: string) {
  const memberships = await db.staffStore.findMany({
    where: { staffId, isActive: true, store: { organizationId, timeBasedShifts: true } },
    select: {
      store: { select: { id: true, name: true, timezone: true, dayChangeHour: true, dayChangeMinute: true } },
    },
  });
  const result: { storeId: string; storeName: string; dates: string[] }[] = [];
  for (const { store } of memberships) {
    const today = getBusinessDate(new Date(), store.timezone, store.dayChangeHour, store.dayChangeMinute);
    const [published, internal] = await Promise.all([
      db.shift.findMany({
        where: { storeId: store.id, status: "PUBLISHED", businessDate: { gte: today } },
        select: { staffId: true, businessDate: true },
      }),
      db.staffStore.findMany({
        where: { storeId: store.id, isInternalStaff: true },
        select: { staffId: true },
      }),
    ]);
    const dates = findShortDays(today, published, new Set(internal.map((i) => i.staffId)));
    if (dates.length) result.push({ storeId: store.id, storeName: store.name, dates });
  }
  return result;
}
