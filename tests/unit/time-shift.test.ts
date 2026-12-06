import { describe, it, expect } from "vitest";
import {
  checkBusinessRange,
  formatBusinessRange,
  formatBusinessTime,
  instantToTime,
  intervalsOverlap,
  parseTimePresetText,
  parseTimePresets,
  isHalfHourTime,
  timeOptions,
  toBusinessInterval,
} from "@/lib/business/time-shift";
import { timeAvailabilitySubmitSchema, timeShiftUpsertSchema } from "@/lib/validations/time-shift";

const DC6 = { dayChangeHour: 6, dayChangeMinute: 0 };
const TZ = "Asia/Tokyo";

describe("30分単位", () => {
  it("00分・30分だけ通す", () => {
    expect(isHalfHourTime("18:00")).toBe(true);
    expect(isHalfHourTime("21:30")).toBe(true);
    expect(isHalfHourTime("21:15")).toBe(false);
    expect(isHalfHourTime("24:00")).toBe(false);
    expect(isHalfHourTime("9:00")).toBe(false);
  });

  it("入力の検証でも 15分刻みは弾く", () => {
    const base = {
      storeId: "cmt89659v001n09o9pbn1pwew",
      staffId: "cmt89659v001n09o9pbn1pwew",
      businessDate: "2026-12-10",
    };
    expect(timeShiftUpsertSchema.safeParse({ ...base, start: "18:00", end: "21:30" }).success).toBe(true);
    expect(timeShiftUpsertSchema.safeParse({ ...base, start: "18:15", end: "21:30" }).success).toBe(false);
    expect(
      timeAvailabilitySubmitSchema.safeParse({
        storeId: base.storeId,
        days: [{ businessDate: "2026-12-10", start: "19:00", end: "23:45" }],
      }).success
    ).toBe(false);
  });

  it("選択肢は切替時刻から1日分、30分刻み。終了の最後は翌切替時刻", () => {
    const start = timeOptions(DC6, "start");
    const end = timeOptions(DC6, "end");
    expect(start).toHaveLength(48);
    expect(start[0]).toEqual({ value: "06:00", label: "06:00" });
    expect(start.find((o) => o.value === "18:00")?.label).toBe("18:00");
    expect(start.find((o) => o.value === "02:00")?.label).toBe("翌2:00");
    expect(start[start.length - 1].value).toBe("05:30");
    expect(end).toHaveLength(48);
    expect(end[0].value).toBe("06:30");
    expect(end[end.length - 1]).toEqual({ value: "06:00", label: "翌6:00" });
  });
});

describe("営業日の中の区間（日跨ぎ）", () => {
  it("18:00〜21:30 はその日のうち", () => {
    const r = toBusinessInterval("2026-12-10", "18:00", "21:30", TZ, DC6);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.startAt.toISOString()).toBe("2026-12-10T09:00:00.000Z");
    expect(r.endAt.toISOString()).toBe("2026-12-10T12:30:00.000Z");
  });

  it("23:00〜翌2:00 は終わりが翌日の日付になる", () => {
    const r = toBusinessInterval("2026-12-10", "23:00", "02:00", TZ, DC6);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.startAt.toISOString()).toBe("2026-12-10T14:00:00.000Z");
    expect(r.endAt.toISOString()).toBe("2026-12-10T17:00:00.000Z"); // 12/11 02:00 JST
  });

  it("翌0:30〜翌5:00 のように始まりも翌日でよい", () => {
    const r = toBusinessInterval("2026-12-10", "00:30", "05:00", TZ, DC6);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.startAt.toISOString()).toBe("2026-12-10T15:30:00.000Z");
    expect(r.endAt.toISOString()).toBe("2026-12-10T20:00:00.000Z");
  });

  it("終わりが切替時刻ちょうど（6:00）は営業日の終わり＝翌6:00", () => {
    const r = toBusinessInterval("2026-12-10", "20:00", "06:00", TZ, DC6);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.endAt.toISOString()).toBe("2026-12-10T21:00:00.000Z"); // 12/11 06:00 JST
  });

  it("終わりが始まり以前は弾く（営業日をまたいで翌日の切替時刻を越えるものも）", () => {
    expect(checkBusinessRange("21:00", "18:00", DC6).ok).toBe(false);
    expect(checkBusinessRange("18:00", "18:00", DC6).ok).toBe(false);
    // 2:00 始まり（翌日）で 23:00 終わり（当日）は逆順
    expect(checkBusinessRange("02:00", "23:00", DC6).ok).toBe(false);
    // 切替時刻を越える 7:00 終わりは「当日の7:00」と読まれるので 23:00 始まりより前になる
    expect(checkBusinessRange("23:00", "07:00", DC6).ok).toBe(false);
  });

  it("店舗のタイムゾーンで解釈する（サーバーのTZに依らない）", () => {
    const r = toBusinessInterval("2026-12-10", "19:00", "23:00", TZ, DC6);
    if (!r.ok) throw new Error(r.error);
    expect(instantToTime(r.startAt, TZ)).toBe("19:00");
    expect(instantToTime(r.endAt, TZ)).toBe("23:00");
  });
});

describe("表示", () => {
  it("翌日の時刻に「翌」を付ける", () => {
    expect(formatBusinessTime("18:00", DC6)).toBe("18:00");
    expect(formatBusinessTime("02:00", DC6)).toBe("翌2:00");
    expect(formatBusinessRange("23:00", "02:00", DC6)).toBe("23:00〜翌2:00");
    expect(formatBusinessRange("18:00", "21:30", DC6)).toBe("18:00〜21:30");
  });
});

describe("時間の型", () => {
  it("入力文を型にする（区切り・翌・26:00 表記・重複を吸収）", () => {
    const r = parseTimePresetText("18:00-23:00, 18:00〜22:00\n19:00~翌2:00、19:00-26:00、18:00-23:00", DC6);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.presets).toEqual([
      { start: "18:00", end: "23:00" },
      { start: "18:00", end: "22:00" },
      { start: "19:00", end: "02:00" },
    ]);
    expect(parseTimePresetText("", DC6)).toEqual({ ok: true, presets: [] });
  });

  it("30分単位でない・逆順・読めないものは弾く", () => {
    expect(parseTimePresetText("18:15-23:00", DC6).ok).toBe(false);
    expect(parseTimePresetText("23:00-18:00", DC6).ok).toBe(false);
    expect(parseTimePresetText("夜", DC6).ok).toBe(false);
  });

  it("保存値から読むときは壊れた要素を捨てる", () => {
    expect(
      parseTimePresets(
        [{ start: "18:00", end: "21:30" }, { start: "18:10", end: "21:30" }, "x", null, { start: "18:00", end: "21:30" }],
        DC6
      )
    ).toEqual([{ start: "18:00", end: "21:30" }]);
    expect(parseTimePresets("nope", DC6)).toEqual([]);
  });
});

describe("重なり", () => {
  const iv = (s: string, e: string) => ({ startAt: new Date(s), endAt: new Date(e) });
  it("一部でも重なれば true、端が接するだけは false", () => {
    expect(intervalsOverlap(iv("2026-12-10T09:00Z", "2026-12-10T14:00Z"), iv("2026-12-10T13:00Z", "2026-12-10T15:00Z"))).toBe(true);
    expect(intervalsOverlap(iv("2026-12-10T09:00Z", "2026-12-10T13:00Z"), iv("2026-12-10T13:00Z", "2026-12-10T15:00Z"))).toBe(false);
  });
});
