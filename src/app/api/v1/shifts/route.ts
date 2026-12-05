/**
 * 公開済みの出演予定（読み取り専用）。星狼HP（concafe-app）のマイページに「出演予定」を出すための口。
 * 仕様の正は docs/api-spec.md の「GET /api/v1/shifts」。
 *
 * - 認証は他の /api/v1 と同じ APIキー（Bearer）。店舗スコープの外は 403
 * - 返すのは「時刻で組む出演予定」の店（Store.timeBasedShifts）の PUBLISHED だけ。
 *   下書き・取消・フラグの無い店（VLL など）のシフトは返さない
 * - キャストの対応は staffEmployeeCode（みせ勤の社員コード ＝ concafe の castCode。給与連携と同じ名寄せ）
 */
import { NextRequest, NextResponse } from "next/server";

import { db } from "@/lib/db";
import { hashApiKey, extractApiKey } from "@/lib/api/api-key";
import { getBusinessDate } from "@/lib/business/business-day";
import { formatBusinessRange, instantToTime } from "@/lib/business/time-shift";

const ENDPOINT = "/api/v1/shifts";
const DATE = /^\d{4}-\d{2}-\d{2}$/;
/** 1回に取れる期間の上限（日） */
const MAX_RANGE_DAYS = 93;

function err(status: number, code: string, message: string) {
  return NextResponse.json({ error: { code, message } }, { status });
}

function addDays(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

function daysBetween(from: string, to: string): number {
  return Math.round(
    (new Date(`${to}T00:00:00Z`).getTime() - new Date(`${from}T00:00:00Z`).getTime()) / 86400000
  );
}

export async function GET(req: NextRequest) {
  try {
    const rawKey = extractApiKey(req.headers.get("Authorization"));
    if (!rawKey) return err(401, "UNAUTHORIZED", "APIキーが必要です");

    const apiKey = await db.apiKey.findFirst({
      where: { keyPrefix: rawKey.substring(0, 16), keyHash: hashApiKey(rawKey), isActive: true },
    });
    if (!apiKey) return err(401, "UNAUTHORIZED", "無効なAPIキーです");
    if (apiKey.expiresAt && apiKey.expiresAt < new Date()) {
      return err(401, "UNAUTHORIZED", "APIキーの有効期限が切れています");
    }

    const sp = new URL(req.url).searchParams;
    const storeId = sp.get("storeId");
    const staffId = sp.get("staffId");
    const employeeCode = sp.get("employeeCode");
    const page = Math.max(1, parseInt(sp.get("page") ?? "1", 10) || 1);
    const limit = Math.min(200, Math.max(1, parseInt(sp.get("limit") ?? "100", 10) || 100));

    const storeScope = apiKey.storeScope as string[] | null;
    if (storeId && storeScope && !storeScope.includes(storeId)) {
      return err(403, "FORBIDDEN", "指定された店舗へのアクセス権がありません");
    }

    // スコープ内で「時刻で組む出演予定」の店だけ
    const stores = await db.store.findMany({
      where: {
        organizationId: apiKey.organizationId,
        timeBasedShifts: true,
        ...(storeId ? { id: storeId } : storeScope ? { id: { in: storeScope } } : {}),
      },
      select: { id: true, name: true, timezone: true, dayChangeHour: true, dayChangeMinute: true },
    });
    if (storeId && stores.length === 0) {
      return err(404, "NOT_FOUND", "出演予定を使っている店舗ではありません");
    }

    // 期間の既定は「今日（最初の店の営業日）から31日」
    const firstTz = stores[0];
    const today = firstTz
      ? getBusinessDate(new Date(), firstTz.timezone, firstTz.dayChangeHour, firstTz.dayChangeMinute)
      : new Date().toISOString().slice(0, 10);
    const from = sp.get("from") ?? today;
    const to = sp.get("to") ?? addDays(from, 31);
    if (!DATE.test(from) || !DATE.test(to)) {
      return err(400, "BAD_REQUEST", "from / to は YYYY-MM-DD で指定してください");
    }
    if (from > to) return err(400, "BAD_REQUEST", "from は to 以前にしてください");
    if (daysBetween(from, to) > MAX_RANGE_DAYS) {
      return err(400, "BAD_REQUEST", `期間は${MAX_RANGE_DAYS}日以内にしてください`);
    }

    const storeById = new Map(stores.map((s) => [s.id, s]));
    const where = {
      organizationId: apiKey.organizationId,
      storeId: { in: stores.length ? stores.map((s) => s.id) : ["__none__"] },
      status: "PUBLISHED" as const,
      businessDate: { gte: from, lte: to },
      ...(staffId ? { staffId } : {}),
      ...(employeeCode ? { staff: { employeeCode } } : {}),
    };

    const [shifts, total] = await Promise.all([
      db.shift.findMany({
        where,
        include: { staff: { select: { displayName: true, employeeCode: true } } },
        orderBy: [{ businessDate: "asc" }, { startAt: "asc" }, { id: "asc" }],
        take: limit,
        skip: (page - 1) * limit,
      }),
      db.shift.count({ where }),
    ]);

    await db.apiKey.update({ where: { id: apiKey.id }, data: { lastUsedAt: new Date() } });
    await db.apiAccessLog.create({
      data: {
        apiKeyId: apiKey.id,
        endpoint: ENDPOINT,
        method: "GET",
        statusCode: 200,
        ipAddress: req.headers.get("x-forwarded-for") ?? req.headers.get("x-real-ip") ?? undefined,
        userAgent: req.headers.get("user-agent") ?? undefined,
      },
    });

    return NextResponse.json({
      data: shifts.map((s) => {
        const store = storeById.get(s.storeId)!;
        const startTime = instantToTime(s.startAt, store.timezone);
        const endTime = instantToTime(s.endAt, store.timezone);
        return {
          id: s.id,
          storeId: s.storeId,
          storeName: store.name,
          staffId: s.staffId,
          staffName: s.staff.displayName,
          staffEmployeeCode: s.staff.employeeCode,
          businessDate: s.businessDate,
          startAt: s.startAt.toISOString(),
          endAt: s.endAt.toISOString(),
          startTime,
          endTime,
          label: formatBusinessRange(startTime, endTime, store),
          publishedAt: s.publishedAt?.toISOString() ?? null,
          revisionCount: s.revisionCount,
          updatedAt: s.updatedAt.toISOString(),
        };
      }),
      range: { from, to },
      pagination: { total, page, limit, hasNextPage: page * limit < total },
    });
  } catch (error) {
    console.error("API error:", error);
    return err(500, "INTERNAL_ERROR", "サーバーエラーが発生しました");
  }
}
