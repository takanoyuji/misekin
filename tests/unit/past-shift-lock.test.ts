import { describe, expect, it } from "vitest";
import {
  clampRangeToEditable,
  isPastBusinessDate,
  todayBusinessDate,
} from "@/lib/business/past-shift-lock";

// 星狼の店: 日本時間・朝6時で営業日が変わる
const store = { timezone: "Asia/Tokyo", dayChangeHour: 6, dayChangeMinute: 0 };
// 2026-12-29 02:00 JST（= 12-28 17:00 UTC）。まだ 12/28 の営業日
const lateNight = new Date("2026-12-28T17:00:00Z");
// 2026-12-29 10:00 JST
const morning = new Date("2026-12-29T01:00:00Z");

describe("過ぎた日のシフトは変えられない（2026-12-29 透）", () => {
  it("今日の営業日は切替時刻で変わる。深夜0〜6時は前の日", () => {
    expect(todayBusinessDate(store, lateNight)).toBe("2026-12-28");
    expect(todayBusinessDate(store, morning)).toBe("2026-12-29");
  });

  it("今日は変えられる。昨日以前は変えられない。明日以降は変えられる", () => {
    expect(isPastBusinessDate("2026-12-28", store, lateNight)).toBe(false);
    expect(isPastBusinessDate("2026-12-27", store, lateNight)).toBe(true);
    expect(isPastBusinessDate("2026-12-28", store, morning)).toBe(true);
    expect(isPastBusinessDate("2026-12-29", store, morning)).toBe(false);
    expect(isPastBusinessDate("2027-01-02", store, morning)).toBe(false);
  });

  it("期間の操作は頭を今日に切り上げ、まるごと過去なら null", () => {
    expect(clampRangeToEditable("2026-12-16", "2026-12-31", store, morning)).toEqual({
      from: "2026-12-29",
      to: "2026-12-31",
    });
    expect(clampRangeToEditable("2027-01-01", "2027-01-15", store, morning)).toEqual({
      from: "2027-01-01",
      to: "2027-01-15",
    });
    expect(clampRangeToEditable("2026-12-01", "2026-12-15", store, morning)).toBeNull();
    expect(clampRangeToEditable("2026-12-29", "2026-12-29", store, morning)).toEqual({
      from: "2026-12-29",
      to: "2026-12-29",
    });
  });
});
