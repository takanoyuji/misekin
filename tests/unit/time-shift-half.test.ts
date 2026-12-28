import { describe, expect, it } from "vitest";
import { pickHalf, splitHalves } from "@/lib/business/time-shift-half";

describe("splitHalves", () => {
  it("月の期間を前半・後半・全部に分ける", () => {
    const h = splitHalves("2027-01-01", "2027-01-31");
    expect(h.map((x) => [x.key, x.from, x.to])).toEqual([
      ["1", "2027-01-01", "2027-01-15"],
      ["2", "2027-01-16", "2027-01-31"],
      ["all", "2027-01-01", "2027-01-31"],
    ]);
  });
  it("15日と16日をまたがない期間は分けない", () => {
    expect(splitHalves("2027-01-16", "2027-01-31")).toEqual([]);
    expect(splitHalves("2027-01-01", "2027-01-15")).toEqual([]);
  });
});

describe("pickHalf", () => {
  it("指定が無ければ今日が入っている半月", () => {
    expect(pickHalf("2026-12-01", "2026-12-31", "2026-12-29")?.key).toBe("2");
    expect(pickHalf("2026-12-01", "2026-12-31", "2026-12-03")?.key).toBe("1");
  });
  it("今日が期間の外なら前半", () => {
    expect(pickHalf("2027-01-01", "2027-01-31", "2026-12-29")?.key).toBe("1");
  });
  it("指定があればそれ。不正な値は無視", () => {
    expect(pickHalf("2026-12-01", "2026-12-31", "2026-12-29", "all")?.to).toBe("2026-12-31");
    expect(pickHalf("2026-12-01", "2026-12-31", "2026-12-29", "1")?.to).toBe("2026-12-15");
    expect(pickHalf("2026-12-01", "2026-12-31", "2026-12-29", "x")?.key).toBe("2");
  });
  it("分けられない期間は null", () => {
    expect(pickHalf("2027-01-16", "2027-01-31", "2027-01-20")).toBeNull();
  });
});
