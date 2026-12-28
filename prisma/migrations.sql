-- 既存DBに差分だけを適用するためのファイル
--
-- schema.sql は「DBが未初期化のとき」だけ流れる (Dockerfile の CMD を参照)。
-- 既に初期化済みのDBには、このファイルだけを毎回流して差分を反映する。
-- そのため、ここに書く文はすべて冪等 (何度実行しても安全) であること。
--   例: ADD COLUMN IF NOT EXISTS / CREATE TABLE IF NOT EXISTS
--       ADD VALUE IF NOT EXISTS / DO $$ ... EXCEPTION WHEN duplicate_object $$
--
-- スキーマを変更したら schema.sql と両方に追記すること。

-- MakeEmailOptional
ALTER TABLE "staff" ALTER COLUMN "email" DROP NOT NULL;

ALTER TABLE "staff_stores" ADD COLUMN IF NOT EXISTS "requirePin" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "attendances" ADD COLUMN IF NOT EXISTS "clockOutMemo" TEXT;

-- AddMemberRole: スタッフ本人用のロール（既存DBへの追加。既存データは変わらない）
ALTER TYPE "OrganizationRole" ADD VALUE IF NOT EXISTS 'MEMBER';

-- CreateTable: 交通費の変更申請
CREATE TABLE IF NOT EXISTS "transportation_change_requests" (
    "id" TEXT NOT NULL,
    "staffStoreId" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "status" "CorrectionRequestStatus" NOT NULL DEFAULT 'PENDING',
    "currentType" "TransportationType",
    "currentAmount" DECIMAL(10,2),
    "requestedType" "TransportationType" NOT NULL,
    "requestedAmount" DECIMAL(10,2) NOT NULL,
    "requestedLimit" DECIMAL(10,2),
    "reason" TEXT NOT NULL,
    "reviewedByUserId" TEXT,
    "reviewedAt" TIMESTAMP(3),
    "reviewNotes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "transportation_change_requests_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "transportation_change_requests_status_idx" ON "transportation_change_requests"("status");
CREATE INDEX IF NOT EXISTS "transportation_change_requests_staffStoreId_idx" ON "transportation_change_requests"("staffStoreId");

DO $$ BEGIN
    ALTER TABLE "transportation_change_requests" ADD CONSTRAINT "transportation_change_requests_staffStoreId_fkey" FOREIGN KEY ("staffStoreId") REFERENCES "staff_stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "transportation_change_requests" ADD CONSTRAINT "transportation_change_requests_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "transportation_change_requests" ADD CONSTRAINT "transportation_change_requests_reviewedByUserId_fkey" FOREIGN KEY ("reviewedByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AllowMissingAttendanceRequest: 打刻の付け忘れ(勤怠レコードが無い日)も修正申請で扱えるようにする
ALTER TABLE "correction_requests" ALTER COLUMN "attendanceId" DROP NOT NULL;
ALTER TABLE "correction_requests" ADD COLUMN IF NOT EXISTS "storeId" TEXT;
ALTER TABLE "correction_requests" ADD COLUMN IF NOT EXISTS "businessDate" TEXT;

DO $$ BEGIN
    ALTER TABLE "correction_requests" ADD CONSTRAINT "correction_requests_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ShiftManagement: シフト管理（第1段階: 希望収集・必要人数・確定シフト）
DO $$ BEGIN
    CREATE TYPE "AvailabilityType" AS ENUM ('AVAILABLE', 'UNAVAILABLE', 'PREFERRED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE "ShiftStatus" AS ENUM ('DRAFT', 'PUBLISHED', 'CANCELLED');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "shift_availabilities" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "businessDate" TEXT NOT NULL,
    "type" "AvailabilityType" NOT NULL DEFAULT 'AVAILABLE',
    "startAt" TIMESTAMP(3),
    "endAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "shift_availabilities_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "shift_availabilities_staffId_storeId_businessDate_key" ON "shift_availabilities"("staffId", "storeId", "businessDate");
CREATE INDEX IF NOT EXISTS "shift_availabilities_storeId_businessDate_idx" ON "shift_availabilities"("storeId", "businessDate");

CREATE TABLE IF NOT EXISTS "shift_requirements" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "businessDate" TEXT NOT NULL,
    "requiredCount" INTEGER NOT NULL DEFAULT 0,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "shift_requirements_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "shift_requirements_storeId_businessDate_key" ON "shift_requirements"("storeId", "businessDate");
CREATE INDEX IF NOT EXISTS "shift_requirements_storeId_businessDate_idx" ON "shift_requirements"("storeId", "businessDate");

CREATE TABLE IF NOT EXISTS "shifts" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "businessDate" TEXT NOT NULL,
    "startAt" TIMESTAMP(3) NOT NULL,
    "endAt" TIMESTAMP(3) NOT NULL,
    "status" "ShiftStatus" NOT NULL DEFAULT 'DRAFT',
    "note" TEXT,
    "publishedAt" TIMESTAMP(3),
    "revisionCount" INTEGER NOT NULL DEFAULT 0,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "shifts_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "shifts_storeId_businessDate_idx" ON "shifts"("storeId", "businessDate");
CREATE INDEX IF NOT EXISTS "shifts_staffId_businessDate_idx" ON "shifts"("staffId", "businessDate");
CREATE INDEX IF NOT EXISTS "shifts_organizationId_status_idx" ON "shifts"("organizationId", "status");

DO $$ BEGIN
    ALTER TABLE "shift_availabilities" ADD CONSTRAINT "shift_availabilities_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "shift_availabilities" ADD CONSTRAINT "shift_availabilities_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "shift_availabilities" ADD CONSTRAINT "shift_availabilities_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "shift_requirements" ADD CONSTRAINT "shift_requirements_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "shift_requirements" ADD CONSTRAINT "shift_requirements_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    ALTER TABLE "shifts" ADD CONSTRAINT "shifts_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "shifts" ADD CONSTRAINT "shifts_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "shifts" ADD CONSTRAINT "shifts_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "shifts" ADD CONSTRAINT "shifts_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ShiftRules: シフト作成ルール（Claude翻訳器が生成する構造化ルール）
DO $$ BEGIN
    CREATE TYPE "ShiftRuleWeight" AS ENUM ('HARD', 'SOFT');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "shift_rules" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "ruleType" TEXT NOT NULL,
    "weight" "ShiftRuleWeight" NOT NULL DEFAULT 'SOFT',
    "params" JSONB NOT NULL DEFAULT '{}',
    "sourceText" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "enabled" BOOLEAN NOT NULL DEFAULT true,
    "createdByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "shift_rules_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "shift_rules_storeId_enabled_idx" ON "shift_rules"("storeId", "enabled");

DO $$ BEGIN
    ALTER TABLE "shift_rules" ADD CONSTRAINT "shift_rules_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "shift_rules" ADD CONSTRAINT "shift_rules_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "shift_rules" ADD CONSTRAINT "shift_rules_createdByUserId_fkey" FOREIGN KEY ("createdByUserId") REFERENCES "users"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- ShiftPeriod: 店舗ごとのシフト希望提出期間設定（既定は月次・1日区切り）
DO $$ BEGIN
    CREATE TYPE "ShiftPeriodUnit" AS ENUM ('MONTHLY', 'WEEKLY');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "shiftPeriodUnit" "ShiftPeriodUnit" NOT NULL DEFAULT 'MONTHLY';
ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "shiftPeriodStartDay" INTEGER NOT NULL DEFAULT 1;

-- StoreCategory: 店舗の業態カテゴリ
DO $$ BEGIN
    CREATE TYPE "StoreCategory" AS ENUM ('CONCAFE','MAID_CAFE','GIRLS_BAR','CABARET','CLUB_LOUNGE','SNACK','BAR','SHISHA','OTHER');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "category" "StoreCategory" NOT NULL DEFAULT 'OTHER';

-- ShiftSlot: シフト時間帯（早番・遅番など）
CREATE TABLE IF NOT EXISTS "shift_slots" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "shift_slots_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "shift_slots_storeId_isActive_idx" ON "shift_slots"("storeId", "isActive");
DO $$ BEGIN
    ALTER TABLE "shift_slots" ADD CONSTRAINT "shift_slots_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "shift_slots" ADD CONSTRAINT "shift_slots_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 既存の各店舗に既定の時間帯を1つ作る（未作成時のみ）
INSERT INTO "shift_slots" ("id", "organizationId", "storeId", "name", "startTime", "endTime", "sortOrder", "updatedAt")
SELECT md5(random()::text || s.id), s."organizationId", s.id, '通常', '18:00', '24:00', 0, now()
FROM "stores" s
WHERE NOT EXISTS (SELECT 1 FROM "shift_slots" ss WHERE ss."storeId" = s.id);

-- slotId カラムを追加（まず nullable）
ALTER TABLE "shift_availabilities" ADD COLUMN IF NOT EXISTS "slotId" TEXT;
ALTER TABLE "shift_requirements" ADD COLUMN IF NOT EXISTS "slotId" TEXT;
ALTER TABLE "shifts" ADD COLUMN IF NOT EXISTS "slotId" TEXT;

-- 既存行を店舗の既定時間帯にひも付け
UPDATE "shift_availabilities" a SET "slotId" = (SELECT ss.id FROM "shift_slots" ss WHERE ss."storeId" = a."storeId" ORDER BY ss."sortOrder" LIMIT 1) WHERE a."slotId" IS NULL;
UPDATE "shift_requirements" r SET "slotId" = (SELECT ss.id FROM "shift_slots" ss WHERE ss."storeId" = r."storeId" ORDER BY ss."sortOrder" LIMIT 1) WHERE r."slotId" IS NULL;
UPDATE "shifts" sh SET "slotId" = (SELECT ss.id FROM "shift_slots" ss WHERE ss."storeId" = sh."storeId" ORDER BY ss."sortOrder" LIMIT 1) WHERE sh."slotId" IS NULL;

-- availability / requirement は slotId 必須に。unique を張り替え。
ALTER TABLE "shift_availabilities" ALTER COLUMN "slotId" SET NOT NULL;
ALTER TABLE "shift_requirements" ALTER COLUMN "slotId" SET NOT NULL;

DROP INDEX IF EXISTS "shift_availabilities_staffId_storeId_businessDate_key";
CREATE UNIQUE INDEX IF NOT EXISTS "shift_availabilities_staffId_storeId_businessDate_slotId_key" ON "shift_availabilities"("staffId", "storeId", "businessDate", "slotId");
DROP INDEX IF EXISTS "shift_requirements_storeId_businessDate_key";
CREATE UNIQUE INDEX IF NOT EXISTS "shift_requirements_storeId_businessDate_slotId_key" ON "shift_requirements"("storeId", "businessDate", "slotId");

-- 外部キー
DO $$ BEGIN
    ALTER TABLE "shift_availabilities" ADD CONSTRAINT "shift_availabilities_slotId_fkey" FOREIGN KEY ("slotId") REFERENCES "shift_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "shift_requirements" ADD CONSTRAINT "shift_requirements_slotId_fkey" FOREIGN KEY ("slotId") REFERENCES "shift_slots"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "shifts" ADD CONSTRAINT "shifts_slotId_fkey" FOREIGN KEY ("slotId") REFERENCES "shift_slots"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddVertical: 業態版（獲得経路）と表示用語を組織に持たせる
-- vertical  … どの版のLPから登録したかの記録。あとから変えない
-- staffTerm … 画面上の呼び方。複数業態を運営する組織は STAFF に寄せる運用
DO $$ BEGIN
    CREATE TYPE "Vertical" AS ENUM ('CONCAFE', 'SHISHA');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

DO $$ BEGIN
    CREATE TYPE "StaffTerm" AS ENUM ('CAST', 'STAFF');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "vertical" "Vertical" NOT NULL DEFAULT 'CONCAFE';
ALTER TABLE "organizations" ADD COLUMN IF NOT EXISTS "staffTerm" "StaffTerm" NOT NULL DEFAULT 'CAST';

-- AddStoreSalesTxn: 取り込んだ生の会計（売上の一次情報）
-- 集計はここから作り直せるので、滞在時間や時間帯の区切りを変えても再取り込みが要らない。
CREATE TABLE IF NOT EXISTS "store_sales_txns" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "occurredAt" TIMESTAMP(3) NOT NULL,
    "amount" INTEGER NOT NULL,
    "customerCount" INTEGER,
    "externalId" TEXT NOT NULL,
    "source" TEXT NOT NULL DEFAULT 'CSV_AIRREGI',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "store_sales_txns_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "store_sales_txns_storeId_externalId_key" ON "store_sales_txns"("storeId", "externalId");
CREATE INDEX IF NOT EXISTS "store_sales_txns_storeId_occurredAt_idx" ON "store_sales_txns"("storeId", "occurredAt");

DO $$ BEGIN
    ALTER TABLE "store_sales_txns" ADD CONSTRAINT "store_sales_txns_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "store_sales_txns" ADD CONSTRAINT "store_sales_txns_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddStoreSalesDaily: 営業日×1時間バケットの売上（StoreSalesTxn からの派生データ）
-- 客は会計時刻の stayMinutes 前から滞在していたとみなして按分する。
-- 日合計の行は作らない（粒度を1種類に保ち、二重計上を構造的に防ぐ）。
CREATE TABLE IF NOT EXISTS "store_sales_daily" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "businessDate" TEXT NOT NULL,
    "hourBucket" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "customerCount" INTEGER,
    "source" TEXT NOT NULL DEFAULT 'MANUAL',
    "stayMinutes" INTEGER NOT NULL DEFAULT 120,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "store_sales_daily_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "store_sales_daily_storeId_businessDate_hourBucket_key" ON "store_sales_daily"("storeId", "businessDate", "hourBucket");
CREATE INDEX IF NOT EXISTS "store_sales_daily_storeId_businessDate_idx" ON "store_sales_daily"("storeId", "businessDate");

DO $$ BEGIN
    ALTER TABLE "store_sales_daily" ADD CONSTRAINT "store_sales_daily_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "store_sales_daily" ADD CONSTRAINT "store_sales_daily_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddStaffInvitedRole: スタッフを管理者として招待できるようにする
-- 招待時点では相手のアカウントが無いため、意図したロールと担当店舗を保持しておき、
-- 受諾時に OrganizationMember / StoreAdmin へ反映してクリアする。
-- ADMIN を入れられるのはオーナーのみ（アプリ側で検証）。
ALTER TABLE "staff" ADD COLUMN IF NOT EXISTS "invitedRole" "OrganizationRole";
ALTER TABLE "staff" ADD COLUMN IF NOT EXISTS "invitedStoreIds" TEXT[] DEFAULT ARRAY[]::TEXT[];

-- AddMaxStaffPerSlot: 必要人数の提案で立てる上限（1時間あたり）を店舗ごとに持つ
ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "maxStaffPerSlot" INTEGER NOT NULL DEFAULT 2;

-- AllowMultipleClockIns: 同じ営業日に退勤後もう一度出勤できる店舗（VLLの遠隔推し活）
-- 勤怠は1営業日に複数件ありうるので (staffId, storeId, businessDate) の一意制約を外す。
-- 代わりに「退勤していない勤怠は1件まで」を部分インデックスで守る（出勤ボタンの二度押し対策）。
-- 部分インデックスを先に作ってから一意制約を外す（間に二重の出勤が入らないように）。
-- ⚠️ 一意制約は、同じ日に2件目が入った時点で元に戻せなくなる。本番反映の前にDBのバックアップを取る。
ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "allowMultipleClockIns" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX IF NOT EXISTS "attendances_one_open_per_day" ON "attendances"("staffId", "storeId", "businessDate") WHERE "clockOutAt" IS NULL;
CREATE INDEX IF NOT EXISTS "attendances_staffId_storeId_businessDate_idx" ON "attendances"("staffId", "storeId", "businessDate");
DROP INDEX IF EXISTS "attendances_staffId_storeId_businessDate_key";

-- AddDailyReport: VLLの退勤日報（売上・バック発生商品）とお客様の台帳
ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "requireDailyReport" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "dailyReportProducts" JSONB NOT NULL DEFAULT '[]';
DO $$ BEGIN
    CREATE TYPE "SaleDuplicateDecision" AS ENUM ('ADOPTED', 'EXCLUDED', 'SEPARATE');
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

CREATE TABLE IF NOT EXISTS "customers" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "normalizedName" TEXT NOT NULL,
    "mergedIntoId" TEXT,
    "mergedAt" TIMESTAMP(3),
    "mergedByUserId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "customers_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "daily_reports" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "attendanceId" TEXT NOT NULL,
    "businessDate" TEXT NOT NULL,
    "noSales" BOOLEAN NOT NULL DEFAULT false,
    "submittedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "daily_reports_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "daily_report_sales" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "customerId" TEXT NOT NULL,
    "customerName" TEXT NOT NULL,
    "amount" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "duplicateDecision" "SaleDuplicateDecision",
    "decidedByUserId" TEXT,
    "decidedAt" TIMESTAMP(3),

    CONSTRAINT "daily_report_sales_pkey" PRIMARY KEY ("id")
);

CREATE TABLE IF NOT EXISTS "daily_report_back_items" (
    "id" TEXT NOT NULL,
    "reportId" TEXT NOT NULL,
    "productName" TEXT NOT NULL,
    "unitPrice" INTEGER NOT NULL,
    "quantity" INTEGER NOT NULL,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,

    CONSTRAINT "daily_report_back_items_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "customers_storeId_mergedIntoId_idx" ON "customers"("storeId", "mergedIntoId");
CREATE UNIQUE INDEX IF NOT EXISTS "customers_storeId_normalizedName_key" ON "customers"("storeId", "normalizedName");
CREATE UNIQUE INDEX IF NOT EXISTS "daily_reports_attendanceId_key" ON "daily_reports"("attendanceId");
CREATE INDEX IF NOT EXISTS "daily_reports_storeId_businessDate_idx" ON "daily_reports"("storeId", "businessDate");
CREATE INDEX IF NOT EXISTS "daily_reports_staffId_businessDate_idx" ON "daily_reports"("staffId", "businessDate");
CREATE INDEX IF NOT EXISTS "daily_report_sales_reportId_idx" ON "daily_report_sales"("reportId");
CREATE INDEX IF NOT EXISTS "daily_report_sales_customerId_idx" ON "daily_report_sales"("customerId");
CREATE INDEX IF NOT EXISTS "daily_report_back_items_reportId_idx" ON "daily_report_back_items"("reportId");

DO $$ BEGIN
    ALTER TABLE "customers" ADD CONSTRAINT "customers_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "customers" ADD CONSTRAINT "customers_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "customers" ADD CONSTRAINT "customers_mergedIntoId_fkey" FOREIGN KEY ("mergedIntoId") REFERENCES "customers"("id") ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "daily_reports" ADD CONSTRAINT "daily_reports_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "daily_reports" ADD CONSTRAINT "daily_reports_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "daily_reports" ADD CONSTRAINT "daily_reports_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "daily_reports" ADD CONSTRAINT "daily_reports_attendanceId_fkey" FOREIGN KEY ("attendanceId") REFERENCES "attendances"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "daily_report_sales" ADD CONSTRAINT "daily_report_sales_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "daily_reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "daily_report_sales" ADD CONSTRAINT "daily_report_sales_customerId_fkey" FOREIGN KEY ("customerId") REFERENCES "customers"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "daily_report_back_items" ADD CONSTRAINT "daily_report_back_items_reportId_fkey" FOREIGN KEY ("reportId") REFERENCES "daily_reports"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- 日報ごとの「どこの店の分か」（VLL: 池袋 / 札幌。2026-11-22）
ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "dailyReportLocations" JSONB NOT NULL DEFAULT '[]';
ALTER TABLE "daily_reports" ADD COLUMN IF NOT EXISTS "location" TEXT;

-- AddShiftSlotDaysOfWeek: 時間帯を出す曜日（0=日〜6=土、7=祝日。空 = 毎日）
-- 既存の時間帯は空配列になり、これまでどおり毎日出る。
ALTER TABLE "shift_slots" ADD COLUMN IF NOT EXISTS "daysOfWeek" INTEGER[] NOT NULL DEFAULT ARRAY[]::INTEGER[];

-- AddAttendanceAnomalyNotice: 打刻漏れ等を本人に知らせた記録（docs/requirements.md 3.10.1）
-- 1勤怠1行。初回＋7日後の再送1回までの判定に使う。
ALTER TYPE "NotificationType" ADD VALUE IF NOT EXISTS 'ATTENDANCE_ANOMALY_DETECTED';
CREATE TABLE IF NOT EXISTS "attendance_anomaly_notices" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "attendanceId" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "reasons" JSONB NOT NULL DEFAULT '[]',
    "firstSentAt" TIMESTAMP(3) NOT NULL,
    "lastSentAt" TIMESTAMP(3) NOT NULL,
    "sendCount" INTEGER NOT NULL DEFAULT 1,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "attendance_anomaly_notices_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "attendance_anomaly_notices_attendanceId_key" ON "attendance_anomaly_notices"("attendanceId");
CREATE INDEX IF NOT EXISTS "attendance_anomaly_notices_staffId_idx" ON "attendance_anomaly_notices"("staffId");

DO $$ BEGIN
    ALTER TABLE "attendance_anomaly_notices" ADD CONSTRAINT "attendance_anomaly_notices_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "attendance_anomaly_notices" ADD CONSTRAINT "attendance_anomaly_notices_attendanceId_fkey" FOREIGN KEY ("attendanceId") REFERENCES "attendances"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "attendance_anomaly_notices" ADD CONSTRAINT "attendance_anomaly_notices_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddTimeBasedShifts: 時刻で組む出演予定（星狼。2026-12-05。docs/requirements.md 3.11）
-- 店舗のフラグ（既定オフ＝従来どおり）と、キャストの「入れる時間」（1日1区間）。追加のみ。
ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "timeBasedShifts" BOOLEAN NOT NULL DEFAULT false;
CREATE TABLE IF NOT EXISTS "shift_time_availabilities" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "storeId" TEXT NOT NULL,
    "staffId" TEXT NOT NULL,
    "businessDate" TEXT NOT NULL,
    "type" "AvailabilityType" NOT NULL DEFAULT 'AVAILABLE',
    "startAt" TIMESTAMP(3),
    "endAt" TIMESTAMP(3),
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "shift_time_availabilities_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "shift_time_availabilities_staffId_storeId_businessDate_key" ON "shift_time_availabilities"("staffId", "storeId", "businessDate");
CREATE INDEX IF NOT EXISTS "shift_time_availabilities_storeId_businessDate_idx" ON "shift_time_availabilities"("storeId", "businessDate");

DO $$ BEGIN
    ALTER TABLE "shift_time_availabilities" ADD CONSTRAINT "shift_time_availabilities_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "organizations"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "shift_time_availabilities" ADD CONSTRAINT "shift_time_availabilities_storeId_fkey" FOREIGN KEY ("storeId") REFERENCES "stores"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;
DO $$ BEGIN
    ALTER TABLE "shift_time_availabilities" ADD CONSTRAINT "shift_time_availabilities_staffId_fkey" FOREIGN KEY ("staffId") REFERENCES "staff"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION WHEN duplicate_object THEN NULL; END $$;

-- AddTimeShiftPresets: 入れる時間の「時間の型」（星狼。2026-12-06）。[{start,end}]。追加のみ
ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "timeShiftPresets" JSONB NOT NULL DEFAULT '[]';

-- AddTimeAvailabilityDeadlines: 入れる時間の提出の締め切り（星狼。2026-12-07）。[{fromDay,toDay,monthsBefore,closeDay}]。追加のみ
ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "timeAvailabilityDeadlines" JSONB NOT NULL DEFAULT '[]';

-- AddTimeShiftDayTargets: 日ごとの目標の在店人数（星狼。2026-12-27）。{"YYYY-MM-DD": 人数}。追加のみ
ALTER TABLE "stores" ADD COLUMN IF NOT EXISTS "timeShiftDayTargets" JSONB NOT NULL DEFAULT '{}';

-- AddStaffStoreInternal: この店では内勤か（星狼。2026-12-29 透「内勤さんは人数を別で考えたい」）。追加のみ
ALTER TABLE "staff_stores" ADD COLUMN IF NOT EXISTS "isInternalStaff" BOOLEAN NOT NULL DEFAULT false;

-- AddStaffStoreBoardOrder: 在店予定の表での並び順（星狼。2026-12-29 透「名前の並びを自分で動かしたい」）。null は末尾。追加のみ
ALTER TABLE "staff_stores" ADD COLUMN IF NOT EXISTS "boardOrder" INTEGER;
