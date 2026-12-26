import { describe, expect, it } from "vitest";
import { MAX_DAY_TARGET, parseDayTargets } from "@/lib/business/time-shift-day-targets";

describe("日ごとの目標の在店人数（2026-12-27 透）", () => {
  it("日付と0〜上限の整数だけを残す", () => {
    expect(parseDayTargets({ "2027-01-02": 4, "2027-01-03": 0 })).toEqual({ "2027-01-02": 4, "2027-01-03": 0 });
  });
  it("壊れた値・範囲外・日付でないキーは捨てる", () => {
    expect(
      parseDayTargets({ "2027-01-02": -1, "2027-01-03": 2.5, "2027-01-04": "3", x: 3, "2027-01-05": MAX_DAY_TARGET + 1 })
    ).toEqual({});
  });
  it("空・配列・null は空", () => {
    expect(parseDayTargets(null)).toEqual({});
    expect(parseDayTargets([])).toEqual({});
    expect(parseDayTargets({})).toEqual({});
  });
});
