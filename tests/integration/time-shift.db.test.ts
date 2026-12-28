/**
 * 時刻で組む在店予定（Store.timeBasedShifts。星狼）を実DBで通す。
 * 自分用の店舗2つ（フラグあり / なし）・キャスト1人・APIキーを作り、終わったら消す。
 *
 * 実行には seed 済みの Postgres が要る（migrations.sql まで流したもの）:
 *   DATABASE_URL=postgresql://... npx vitest run tests/integration
 * DATABASE_URL が無ければ丸ごとスキップする。
 */
import { describe, it, expect, vi, beforeAll, afterAll } from "vitest";

vi.mock("@/lib/auth", () => ({ auth: vi.fn() }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: vi.fn() }));
// jp-holiday.ts の import "server-only" は Next の外では解決できないので空にする
vi.mock("server-only", () => ({}));

import { NextRequest } from "next/server";
import { auth } from "@/lib/auth";
import { db } from "@/lib/db";
import {
  moveStaffOnBoard,
  setStaffInternalForStore,
  setTimeAvailabilityByAdmin,
  updateTimeAvailabilityDeadlines,
  updateTimeShiftPresets,
  fillTimeShiftsFromAvailability,
  publishTimeShifts,
  removeTimeShift,
  submitTimeAvailability,
  upsertTimeShift,
} from "@/actions/time-shift";
import { submitAvailability } from "@/actions/shift-availability";
import { createShift, publishShifts } from "@/actions/shift";
import { getBusinessDate } from "@/lib/business/business-day";
import { generateApiKey } from "@/lib/api/api-key";
import { isTimeBasedShiftsOnly } from "@/lib/business/time-shift-scope";
import { GET as getShiftsApi } from "@/app/api/v1/shifts/route";
import { PAST_SHIFT_LOCKED_MESSAGE } from "@/lib/business/past-shift-lock";

const HAS_DB = Boolean(process.env.DATABASE_URL && !process.env.DATABASE_URL.includes("johndoe"));

const authMock = auth as unknown as ReturnType<typeof vi.fn>;
const asUser = (id: string) => authMock.mockResolvedValue({ user: { id } });

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

describe.skipIf(!HAS_DB)("時刻で組む在店予定（実DB）", () => {
  const tag = `xl-test-${Date.now()}`;
  let organizationId = "";
  let adminUserId = "";
  let castUserId = "";
  let staffId = "";
  let timeStoreId = "";
  let slotStoreId = "";
  let timeStore2Id = "";
  let slotId = "";
  let apiKeyRaw = "";
  let unscopedKeyRaw = "";
  let today = "";
  let d1 = "";
  let d2 = "";
  let d3 = "";

  beforeAll(async () => {
    const admin = await db.user.findFirstOrThrow({ where: { email: "admin@example.com" } });
    adminUserId = admin.id;
    const member = await db.organizationMember.findFirstOrThrow({ where: { userId: admin.id } });
    organizationId = member.organizationId;

    const timeStore = await db.store.create({
      data: { organizationId, name: `${tag}-星狼`, timeBasedShifts: true },
    });
    const slotStore = await db.store.create({
      data: { organizationId, name: `${tag}-従来` },
    });
    timeStoreId = timeStore.id;
    const timeStore2 = await db.store.create({
      data: { organizationId, name: `${tag}-星狼2`, timeBasedShifts: true },
    });
    timeStore2Id = timeStore2.id;
    slotStoreId = slotStore.id;
    const slot = await db.shiftSlot.create({
      data: { organizationId, storeId: slotStoreId, name: "遅番", startTime: "19:00", endTime: "23:00" },
    });
    slotId = slot.id;

    const castUser = await db.user.create({
      data: { email: `${tag}@example.com`, name: "テストキャスト", emailVerified: new Date() },
    });
    castUserId = castUser.id;
    await db.organizationMember.create({
      data: { organizationId, userId: castUserId, role: "MEMBER" },
    });
    const staff = await db.staff.create({
      data: {
        organizationId,
        userId: castUserId,
        displayName: "テストキャスト",
        email: `${tag}@example.com`,
        employeeCode: `${tag}-C`,
        status: "ACTIVE",
      },
    });
    staffId = staff.id;
    for (const storeId of [timeStoreId, slotStoreId, timeStore2Id]) {
      await db.staffStore.create({
        data: { staffId, storeId, startDate: new Date("2026-01-01T00:00:00Z") },
      });
    }

    const k1 = generateApiKey();
    apiKeyRaw = k1.rawKey;
    await db.apiKey.create({
      data: {
        organizationId,
        name: `${tag}-scoped`,
        keyPrefix: k1.keyPrefix,
        keyHash: k1.keyHash,
        storeScope: [timeStoreId],
        createdByUserId: adminUserId,
      },
    });
    const k2 = generateApiKey();
    unscopedKeyRaw = k2.rawKey;
    await db.apiKey.create({
      data: {
        organizationId,
        name: `${tag}-unscoped`,
        keyPrefix: k2.keyPrefix,
        keyHash: k2.keyHash,
        createdByUserId: adminUserId,
      },
    });

    today = getBusinessDate(new Date(), "Asia/Tokyo", 6, 0);
    d1 = addDays(today, 1);
    d2 = addDays(today, 2);
    d3 = addDays(today, 3);
  });

  afterAll(async () => {
    if (!organizationId) return;
    const storeIds = [timeStoreId, slotStoreId, timeStore2Id].filter(Boolean);
    await db.auditLog.deleteMany({ where: { OR: [{ storeId: { in: storeIds } }, { staffId }] } });
    await db.apiKey.deleteMany({ where: { name: { startsWith: tag } } });
    await db.store.deleteMany({ where: { id: { in: storeIds } } });
    if (staffId) await db.staff.delete({ where: { id: staffId } });
    if (castUserId) await db.user.delete({ where: { id: castUserId } });
  });

  // ------------------------------------------------------------
  // キャスト: 入れる時間
  // ------------------------------------------------------------

  it("入れる時間を出す: 時刻のある日は AVAILABLE、空欄の日は UNAVAILABLE、日跨ぎもそのまま", async () => {
    asUser(castUserId);
    const r = await submitTimeAvailability({
      storeId: timeStoreId,
      days: [
        { businessDate: d1, start: "18:00", end: "21:30" },
        { businessDate: d2, start: null, end: null },
        { businessDate: d3, start: "23:00", end: "02:00" },
      ],
    });
    expect(r.error).toBeUndefined();
    expect(r.savedCount).toBe(3);

    const rows = await db.shiftTimeAvailability.findMany({
      where: { staffId, storeId: timeStoreId },
      orderBy: { businessDate: "asc" },
    });
    expect(rows.map((x) => x.type)).toEqual(["AVAILABLE", "UNAVAILABLE", "AVAILABLE"]);
    expect(rows[0].endAt!.getTime() - rows[0].startAt!.getTime()).toBe(3.5 * 3600_000);
    expect(rows[1].startAt).toBeNull();
    // 23:00〜翌2:00 は3時間、終わりは営業日の翌日の日付
    expect(rows[2].endAt!.getTime() - rows[2].startAt!.getTime()).toBe(3 * 3600_000);
    expect(rows[2].endAt!.toISOString().slice(0, 10)).toBe(d3); // 翌2:00 JST = 当日 17:00 UTC

    // 出し直しは上書き（行は増えない）
    const again = await submitTimeAvailability({
      storeId: timeStoreId,
      days: [{ businessDate: d2, start: "19:00", end: "23:00" }],
    });
    expect(again.error).toBeUndefined();
    expect(await db.shiftTimeAvailability.count({ where: { staffId, storeId: timeStoreId } })).toBe(3);
    const d2row = await db.shiftTimeAvailability.findFirstOrThrow({
      where: { staffId, storeId: timeStoreId, businessDate: d2 },
    });
    expect(d2row.type).toBe("AVAILABLE");
  });

  it("入れる時間: 30分単位でない・片方だけ・終わりが先・期間外は弾き、何も書かない", async () => {
    asUser(castUserId);
    const before = await db.shiftTimeAvailability.count({ where: { staffId } });
    const bad = [
      { businessDate: d1, start: "18:15", end: "21:30" },
      { businessDate: d1, start: "18:00", end: null },
      { businessDate: d1, start: "22:00", end: "21:00" },
      { businessDate: addDays(today, -1), start: "18:00", end: "21:00" },
      { businessDate: addDays(today, 70), start: "18:00", end: "21:00" },
    ];
    for (const day of bad) {
      const r = await submitTimeAvailability({ storeId: timeStoreId, days: [day] });
      expect(r.error, JSON.stringify(day)).toBeTruthy();
    }
    expect(await db.shiftTimeAvailability.count({ where: { staffId } })).toBe(before);
  });

  it("フラグの無い店では入れる時間を出せず、従来の時間帯ごとの希望はそのまま出せる", async () => {
    asUser(castUserId);
    const r = await submitTimeAvailability({
      storeId: slotStoreId,
      days: [{ businessDate: d1, start: "18:00", end: "21:00" }],
    });
    expect(r.error).toBe("この店舗では使えません");
    expect(await db.shiftTimeAvailability.count({ where: { storeId: slotStoreId } })).toBe(0);

    const legacy = await submitAvailability({
      storeId: slotStoreId,
      slotId,
      businessDate: d1,
      type: "PREFERRED",
    });
    expect(legacy.error).toBeUndefined();
    expect(
      await db.shiftAvailability.count({ where: { storeId: slotStoreId, staffId, slotId } })
    ).toBe(1);
  });

  // ------------------------------------------------------------
  // 管理者: 在店予定
  // ------------------------------------------------------------

  it("入れる時間どおりに下書きを作る: AVAILABLE の日だけ・既にある日は触らない", async () => {
    asUser(adminUserId);
    const r = await fillTimeShiftsFromAvailability(organizationId, {
      storeId: timeStoreId,
      from: d1,
      to: d3,
    });
    expect(r.error).toBeUndefined();
    expect(r.createdCount).toBe(3); // d1 18:00-21:30 / d2 19:00-23:00 / d3 23:00-翌2:00

    const again = await fillTimeShiftsFromAvailability(organizationId, {
      storeId: timeStoreId,
      from: d1,
      to: d3,
    });
    expect(again.createdCount).toBe(0);
    expect(again.skippedCount).toBe(3);

    const shifts = await db.shift.findMany({
      where: { storeId: timeStoreId, staffId },
      orderBy: { businessDate: "asc" },
    });
    expect(shifts.map((s) => s.status)).toEqual(["DRAFT", "DRAFT", "DRAFT"]);
    expect(shifts.every((s) => s.slotId === null)).toBe(true);
  });

  it("在店予定を30分単位で直す・作る。下書きの間は変更回数を数えない", async () => {
    asUser(adminUserId);
    const r = await upsertTimeShift(organizationId, {
      storeId: timeStoreId,
      staffId,
      businessDate: d1,
      start: "18:30",
      end: "21:30",
    });
    expect(r.error).toBeUndefined();
    const s = await db.shift.findFirstOrThrow({ where: { storeId: timeStoreId, staffId, businessDate: d1 } });
    expect(s.endAt.getTime() - s.startAt.getTime()).toBe(3 * 3600_000);
    expect(s.revisionCount).toBe(0);
    expect(await db.shift.count({ where: { storeId: timeStoreId, staffId, businessDate: d1 } })).toBe(1);

    const bad = await upsertTimeShift(organizationId, {
      storeId: timeStoreId,
      staffId,
      businessDate: d1,
      start: "18:00",
      end: "21:45",
    });
    expect(bad.error).toBeTruthy();
  });

  it("フラグの無い店では在店予定を作れない", async () => {
    asUser(adminUserId);
    const r = await upsertTimeShift(organizationId, {
      storeId: slotStoreId,
      staffId,
      businessDate: d1,
      start: "18:00",
      end: "21:00",
    });
    expect(r.error).toBe("この店舗では使えません");
    const p = await publishTimeShifts(organizationId, { storeId: slotStoreId, from: d1, to: d3 });
    expect(p.error).toBe("この店舗では使えません");
  });

  it("公開 → API に出る。公開後に直すと変更回数を数え、消すと取消になって API から消える", async () => {
    asUser(adminUserId);
    const p = await publishTimeShifts(organizationId, { storeId: timeStoreId, from: d1, to: d3 });
    expect(p.error).toBeUndefined();
    expect(p.publishedCount).toBe(3);

    const call = async (query: string, key = apiKeyRaw) =>
      getShiftsApi(
        new NextRequest(`http://localhost/api/v1/shifts?${query}`, {
          headers: key ? { Authorization: `Bearer ${key}` } : {},
        })
      );

    let res = await call(`from=${d1}&to=${d3}`);
    expect(res.status).toBe(200);
    let body = await res.json();
    expect(body.data).toHaveLength(3);
    expect(body.data[0]).toMatchObject({
      storeId: timeStoreId,
      staffId,
      staffEmployeeCode: `${tag}-C`,
      businessDate: d1,
      startTime: "18:30",
      endTime: "21:30",
      label: "18:30〜21:30",
      revisionCount: 0,
    });
    expect(body.data[2].label).toBe("23:00〜翌2:00");

    // 公開後の変更
    const u = await upsertTimeShift(organizationId, {
      storeId: timeStoreId,
      staffId,
      businessDate: d2,
      start: "19:00",
      end: "22:00",
    });
    expect(u.error).toBeUndefined();
    const s2 = await db.shift.findFirstOrThrow({ where: { storeId: timeStoreId, staffId, businessDate: d2 } });
    expect(s2.status).toBe("PUBLISHED");
    expect(s2.revisionCount).toBe(1);
    expect(
      await db.auditLog.count({ where: { targetId: s2.id, reason: "公開済みの在店予定の変更" } })
    ).toBe(1);

    // 公開後の取消
    const s3 = await db.shift.findFirstOrThrow({ where: { storeId: timeStoreId, staffId, businessDate: d3 } });
    const rm = await removeTimeShift(organizationId, s3.id);
    expect(rm.error).toBeUndefined();
    const s3after = await db.shift.findUniqueOrThrow({ where: { id: s3.id } });
    expect(s3after.status).toBe("CANCELLED");
    expect(s3after.revisionCount).toBe(1);

    res = await call(`from=${d1}&to=${d3}&employeeCode=${encodeURIComponent(`${tag}-C`)}`);
    body = await res.json();
    expect(body.data.map((x: { businessDate: string }) => x.businessDate)).toEqual([d1, d2]);
    expect(body.data[1].label).toBe("19:00〜22:00");
    expect(body.data[1].revisionCount).toBe(1);

    // 取消のあとに作り直すと新しい下書きになる（公開するまで API には出ない）
    const re = await upsertTimeShift(organizationId, {
      storeId: timeStoreId,
      staffId,
      businessDate: d3,
      start: "20:00",
      end: "23:00",
    });
    expect(re.error).toBeUndefined();
    res = await call(`from=${d3}&to=${d3}`);
    expect((await res.json()).data).toHaveLength(0);
  });

  it("API: キーなし 401 / スコープ外 403 / フラグの無い店 404 / 従来の店のシフトは返さない", async () => {
    const call = (query: string, key?: string) =>
      getShiftsApi(
        new NextRequest(`http://localhost/api/v1/shifts?${query}`, {
          headers: key ? { Authorization: `Bearer ${key}` } : {},
        })
      );
    expect((await call(`from=${d1}&to=${d3}`)).status).toBe(401);
    expect((await call(`storeId=${slotStoreId}`, apiKeyRaw)).status).toBe(403);
    expect((await call(`storeId=${slotStoreId}`, unscopedKeyRaw)).status).toBe(404);
    expect((await call(`from=${d3}&to=${d1}`, apiKeyRaw)).status).toBe(400);
    expect((await call(`from=${d1}&to=${addDays(d1, 120)}`, apiKeyRaw)).status).toBe(400);

    // 従来の店で公開したシフトは、スコープ無しのキーでも返らない
    asUser(adminUserId);
    const c = await createShift(organizationId, {
      storeId: slotStoreId,
      slotId,
      staffId,
      businessDate: d1,
    });
    expect(c.error).toBeUndefined();
    await publishShifts(organizationId, slotStoreId, d1, d1);
    const res = await call(`from=${d1}&to=${d3}`, unscopedKeyRaw);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.data.every((x: { storeId: string }) => x.storeId !== slotStoreId)).toBe(true);
  });

  it("メニューの言葉: フラグの店だけに所属するキャストは true、従来の店も持つと false", async () => {
    expect(await isTimeBasedShiftsOnly(castUserId, organizationId, "MEMBER")).toBe(false);
    await db.staffStore.updateMany({
      where: { staffId, storeId: slotStoreId },
      data: { isActive: false },
    });
    expect(await isTimeBasedShiftsOnly(castUserId, organizationId, "MEMBER")).toBe(true);
    // OWNER は組織の全店を見る（seed の店はフラグ無し）ので false
    expect(await isTimeBasedShiftsOnly(adminUserId, organizationId, "OWNER")).toBe(false);
    await db.staffStore.updateMany({
      where: { staffId, storeId: slotStoreId },
      data: { isActive: true },
    });
  });

  it("時間の型: 文で入れて保存し、監査ログを残す。読めない・フラグの無い店は弾く", async () => {
    asUser(adminUserId);
    const r = await updateTimeShiftPresets(organizationId, timeStoreId, "18:00-23:00\n18:00-22:00, 19:00-翌2:00");
    expect(r.error).toBeUndefined();
    const st = await db.store.findUniqueOrThrow({ where: { id: timeStoreId } });
    expect(st.timeShiftPresets).toEqual([
      { start: "18:00", end: "23:00" },
      { start: "18:00", end: "22:00" },
      { start: "19:00", end: "02:00" },
    ]);
    expect(
      await db.auditLog.count({ where: { storeId: timeStoreId, reason: "入れる時間の型を変更" } })
    ).toBe(1);
    expect((await updateTimeShiftPresets(organizationId, timeStoreId, "18:15-23:00")).error).toBeTruthy();
    expect((await updateTimeShiftPresets(organizationId, slotStoreId, "18:00-23:00")).error).toBe(
      "この店舗では使えません"
    );
    // 店舗の通常の保存では型は変わらない
    const { updateStore } = await import("@/actions/store");
    await updateStore(organizationId, timeStoreId, {
      name: `${tag}-星狼`,
      timeShiftPresets: [],
    } as unknown as Parameters<typeof updateStore>[2]);
    const st2 = await db.store.findUniqueOrThrow({ where: { id: timeStoreId } });
    expect((st2.timeShiftPresets as unknown[]).length).toBe(3);
  });

  it("店をまたぐ重なり: ほかの店の在店予定と重なると保存したうえで知らせる", async () => {
    asUser(adminUserId);
    // 星狼2 の d1 に 19:00〜23:00。星狼の d1（18:30〜21:30 公開済み）と、
    // 従来の店で API のテストのときに公開した d1 19:00〜23:00 の両方と重なる
    const r = await upsertTimeShift(organizationId, {
      storeId: timeStore2Id,
      staffId,
      businessDate: d1,
      start: "19:00",
      end: "23:00",
    });
    expect(r.error).toBeUndefined();
    expect(r.warnings).toHaveLength(2);
    expect(r.warnings!.some((w) => w.includes(`${tag}-星狼の`) && w.includes("18:30〜21:30"))).toBe(true);
    expect(r.warnings!.some((w) => w.includes(`${tag}-従来`))).toBe(true);
    expect(await db.shift.count({ where: { storeId: timeStore2Id, staffId, businessDate: d1 } })).toBe(1);
    await db.shift.deleteMany({ where: { storeId: slotStoreId } });

    // 重ならない時間なら知らせない（星狼の d1 は 21:30 まで）
    const ok = await upsertTimeShift(organizationId, {
      storeId: timeStore2Id,
      staffId,
      businessDate: d1,
      start: "21:30",
      end: "23:00",
    });
    expect(ok.warnings).toEqual([]);

    // 入れる時間どおりの一括作成も重なりの件数を返す
    asUser(castUserId);
    await submitTimeAvailability({
      storeId: timeStore2Id,
      days: [{ businessDate: d2, start: "18:00", end: "20:00" }],
    });
    asUser(adminUserId);
    const f = await fillTimeShiftsFromAvailability(organizationId, {
      storeId: timeStore2Id,
      from: d2,
      to: d2,
    });
    expect(f.createdCount).toBe(1);
    expect(f.overlapCount).toBe(1); // 星狼の d2 は 19:00〜22:00
  });

  // ------------------------------------------------------------
  // 入れる時間の締め切り（2026-12-07）
  // ------------------------------------------------------------

  it("締め切り: 設定は文で入れて監査ログを残す。キャスト・読めない文は弾く", async () => {
    asUser(castUserId);
    const denied = await updateTimeAvailabilityDeadlines(
      organizationId,
      timeStore2Id,
      "1-15: 前月25日"
    );
    expect(denied.error).toBeDefined();

    asUser(adminUserId);
    const bad = await updateTimeAvailabilityDeadlines(organizationId, timeStore2Id, "毎月25日");
    expect(bad.error).toContain("読めません");
    const noFlag = await updateTimeAvailabilityDeadlines(organizationId, slotStoreId, "1-15: 前月25日");
    expect(noFlag.error).toBeDefined();

    const ok = await updateTimeAvailabilityDeadlines(
      organizationId,
      timeStore2Id,
      "1-15: 前月25日\n16-31: 前月28日"
    );
    expect(ok.error).toBeUndefined();
    const store = await db.store.findUniqueOrThrow({ where: { id: timeStore2Id } });
    expect(store.timeAvailabilityDeadlines).toEqual([
      { fromDay: 1, toDay: 15, monthsBefore: 1, closeDay: 25 },
      { fromDay: 16, toDay: 31, monthsBefore: 1, closeDay: 28 },
    ]);
    const log = await db.auditLog.findFirst({
      where: { storeId: timeStore2Id, reason: "入れる時間の締め切りを変更" },
    });
    expect(log).not.toBeNull();
  });

  it("締め切り: 過ぎた日はキャストが出せない（サーバーで拒否・何も書かない）。お店は直せる。外すと出せる", async () => {
    // 2か月前の1日が締め切り → 近い日はどれも過ぎている
    await db.store.update({
      where: { id: timeStore2Id },
      data: { timeAvailabilityDeadlines: [{ fromDay: 1, toDay: 31, monthsBefore: 2, closeDay: 1 }] },
    });
    asUser(castUserId);
    const before = await db.shiftTimeAvailability.findMany({
      where: { staffId, storeId: timeStore2Id },
      orderBy: { businessDate: "asc" },
    });
    const r = await submitTimeAvailability({
      storeId: timeStore2Id,
      days: [{ businessDate: d3, start: "18:00", end: "22:00" }],
    });
    expect(r.error).toContain("締め切りを過ぎています。変更はお店に連絡してください");
    const after = await db.shiftTimeAvailability.findMany({
      where: { staffId, storeId: timeStore2Id },
      orderBy: { businessDate: "asc" },
    });
    expect(after).toEqual(before);

    // キャストは「お店で直す」経路も使えない
    const castFix = await setTimeAvailabilityByAdmin(organizationId, {
      storeId: timeStore2Id,
      staffId,
      businessDate: d3,
      start: "18:00",
      end: "22:00",
    });
    expect(castFix.error).toBeDefined();

    // お店（管理者）は締め切り後も直せる。監査ログを残す
    asUser(adminUserId);
    const fix = await setTimeAvailabilityByAdmin(organizationId, {
      storeId: timeStore2Id,
      staffId,
      businessDate: d3,
      start: "18:00",
      end: "22:00",
    });
    expect(fix.error).toBeUndefined();
    const row = await db.shiftTimeAvailability.findUniqueOrThrow({
      where: { staffId_storeId_businessDate: { staffId, storeId: timeStore2Id, businessDate: d3 } },
    });
    expect(row.type).toBe("AVAILABLE");
    expect(row.endAt!.getTime() - row.startAt!.getTime()).toBe(4 * 3600_000);
    const off = await setTimeAvailabilityByAdmin(organizationId, {
      storeId: timeStore2Id,
      staffId,
      businessDate: d3,
      start: null,
      end: null,
    });
    expect(off.error).toBeUndefined();
    const offRow = await db.shiftTimeAvailability.findUniqueOrThrow({
      where: { staffId_storeId_businessDate: { staffId, storeId: timeStore2Id, businessDate: d3 } },
    });
    expect(offRow.type).toBe("UNAVAILABLE");
    expect(offRow.startAt).toBeNull();
    expect(
      await db.auditLog.count({ where: { storeId: timeStore2Id, reason: "入れる時間をお店で変更" } })
    ).toBe(2);

    // フラグの無い店では使えない
    const noFlag = await setTimeAvailabilityByAdmin(organizationId, {
      storeId: slotStoreId,
      staffId,
      businessDate: d3,
      start: "18:00",
      end: "22:00",
    });
    expect(noFlag.error).toBeDefined();

    // 締め切りを外すと（空）キャストはまた出せる
    const clear = await updateTimeAvailabilityDeadlines(organizationId, timeStore2Id, "");
    expect(clear.error).toBeUndefined();
    asUser(castUserId);
    const again = await submitTimeAvailability({
      storeId: timeStore2Id,
      days: [{ businessDate: d3, start: "19:00", end: "23:00" }],
    });
    expect(again.error).toBeUndefined();

    // 締め切りの無い店（星狼）は従来どおり出せる
    const plain = await submitTimeAvailability({
      storeId: timeStoreId,
      days: [{ businessDate: d3, start: "19:00", end: "23:00" }],
    });
    expect(plain.error).toBeUndefined();
  });

  it("過ぎた日（昨日以前の営業日）の在店予定は、作る・直す・消す・公開するのどれもできない（透 2026-12-29）", async () => {
    asUser(adminUserId);
    const yesterday = addDays(today, -1);
    // 昨日の下書きを直接入れておく（画面・アクションからは作れないため）
    const past = await db.shift.create({
      data: {
        organizationId,
        storeId: timeStoreId,
        staffId,
        businessDate: yesterday,
        startAt: new Date(`${yesterday}T09:00:00Z`),
        endAt: new Date(`${yesterday}T12:00:00Z`),
        status: "DRAFT",
        createdByUserId: adminUserId,
      },
    });

    const upd = await upsertTimeShift(organizationId, {
      storeId: timeStoreId,
      staffId,
      businessDate: yesterday,
      start: "19:00",
      end: "22:00",
    });
    expect(upd.error).toBe(PAST_SHIFT_LOCKED_MESSAGE);
    const rm = await removeTimeShift(organizationId, past.id);
    expect(rm.error).toBe(PAST_SHIFT_LOCKED_MESSAGE);

    // 期間の頭が過去なら今日からにする: 昨日の下書きは公開されない
    const pub = await publishTimeShifts(organizationId, { storeId: timeStoreId, from: yesterday, to: yesterday });
    expect(pub.error).toBe(PAST_SHIFT_LOCKED_MESSAGE);
    const pub2 = await publishTimeShifts(organizationId, { storeId: timeStoreId, from: yesterday, to: d3 });
    expect(pub2.error).toBeUndefined();

    const after = await db.shift.findUniqueOrThrow({ where: { id: past.id } });
    expect(after.status).toBe("DRAFT");
    expect(after.startAt.getTime()).toBe(past.startAt.getTime());

    // 従来の時間帯のシフトも昨日の分は作れない
    const old = await createShift(organizationId, {
      storeId: slotStoreId,
      slotId,
      staffId,
      businessDate: yesterday,
    });
    expect(old.error).toBe(PAST_SHIFT_LOCKED_MESSAGE);

    await db.shift.delete({ where: { id: past.id } });
  });

  it("内勤の印: 店の管理者だけが付け外しでき、監査ログを残す。キャスト・所属していない店は弾く（透 2026-12-29）", async () => {
    asUser(castUserId);
    const denied = await setStaffInternalForStore(organizationId, timeStoreId, staffId, true);
    expect(denied.error).toBeTruthy();

    asUser(adminUserId);
    const ok = await setStaffInternalForStore(organizationId, timeStoreId, staffId, true);
    expect(ok.error).toBeUndefined();
    const ss = await db.staffStore.findFirstOrThrow({ where: { storeId: timeStoreId, staffId } });
    expect(ss.isInternalStaff).toBe(true);
    const log = await db.auditLog.findFirst({
      where: { organizationId, targetType: "StaffStore", targetId: ss.id },
      orderBy: { createdAt: "desc" },
    });
    expect(log?.reason).toBe("この店の内勤にした");

    const off = await setStaffInternalForStore(organizationId, timeStoreId, staffId, false);
    expect(off.error).toBeUndefined();
    const ss2 = await db.staffStore.findFirstOrThrow({ where: { storeId: timeStoreId, staffId } });
    expect(ss2.isInternalStaff).toBe(false);

    // 所属していない店
    const notHere = await setStaffInternalForStore(organizationId, timeStore2Id, "no-such-staff", true);
    expect(notHere.error).toBeTruthy();
  });

  it("並び順: 管理者が ←→ で動かすと店ごとに保存され、端では動かない。キャストは弾く（透 2026-12-29）", async () => {
    // 2人目を同じ店に入れる
    const u2 = await db.user.create({ data: { email: `${tag}-order@example.com`, name: "order" } });
    const s2 = await db.staff.create({
      data: { organizationId, userId: u2.id, displayName: `${tag}-あとの人`, status: "ACTIVE" },
    });
    await db.staffStore.create({ data: { staffId: s2.id, storeId: timeStoreId, startDate: new Date() } });
    try {
      const { listBoardStaff } = await import("@/lib/shift-board-staff");
      const ids = async () => (await listBoardStaff(timeStoreId, organizationId)).map((r) => r.staff.id);
      const first = await ids();
      expect(first).toContain(s2.id);

      asUser(castUserId);
      expect((await moveStaffOnBoard(organizationId, timeStoreId, s2.id, -1)).error).toBeTruthy();

      asUser(adminUserId);
      const last = first[first.length - 1];
      expect((await moveStaffOnBoard(organizationId, timeStoreId, last, 1)).error).toBeUndefined();
      expect(await ids()).toEqual(first); // 右端はそのまま
      expect((await moveStaffOnBoard(organizationId, timeStoreId, last, -1)).error).toBeUndefined();
      const moved = await ids();
      expect(moved.indexOf(last)).toBe(first.length - 2);
      const rows = await db.staffStore.findMany({ where: { storeId: timeStoreId }, select: { boardOrder: true } });
      expect(rows.every((r) => r.boardOrder !== null)).toBe(true);
    } finally {
      await db.staffStore.deleteMany({ where: { staffId: s2.id } });
      await db.staff.delete({ where: { id: s2.id } });
      await db.user.delete({ where: { id: u2.id } });
    }
  });

  it("人が足りない日: 公開済みでキャスト（内勤を除く）が1名以下の今日以降の日を返す（透 2026-12-29）", async () => {
    const { getShortDaysForStaff } = await import("@/lib/shift-short-days");
    const store = await db.store.findUniqueOrThrow({ where: { id: timeStoreId } });
    const today = getBusinessDate(new Date(), store.timezone, store.dayChangeHour, store.dayChangeMinute);
    const d2 = addDays(today, 2);
    const at = (d: string, h: number) => new Date(`${d}T${String(h).padStart(2, "0")}:00:00+09:00`);
    const made = await db.shift.create({
      data: {
        organizationId,
        storeId: timeStoreId,
        staffId,
        businessDate: d2,
        startAt: at(d2, 19),
        endAt: at(d2, 22),
        status: "PUBLISHED",
      },
    });
    try {
      const r = await getShortDaysForStaff(staffId, organizationId);
      const mine = r.find((x) => x.storeId === timeStoreId);
      expect(mine?.dates).toContain(d2); // キャスト1名 → 足りない
      // 内勤にすると、内勤だけの日になる → まだ足りない
      await db.staffStore.updateMany({ where: { storeId: timeStoreId, staffId }, data: { isInternalStaff: true } });
      const r2 = await getShortDaysForStaff(staffId, organizationId);
      expect(r2.find((x) => x.storeId === timeStoreId)?.dates).toContain(d2);
    } finally {
      await db.staffStore.updateMany({ where: { storeId: timeStoreId, staffId }, data: { isInternalStaff: false } });
      await db.shift.delete({ where: { id: made.id } });
    }
  });
});
