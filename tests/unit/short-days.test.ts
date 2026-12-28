import { describe, expect, it } from "vitest";
import { findShortDays, formatShortDay } from "@/lib/business/short-days";

const p = (staffId: string, businessDate: string) => ({ staffId, businessDate });

describe("findShortDays", () => {
  it("今日から公開済みの最後の日まで、キャストが1名以下の日を出す。内勤は数えない", () => {
    const shifts = [
      p("a", "2026-12-29"), p("b", "2026-12-29"),            // 2名 → 足りる
      p("a", "2026-12-30"), p("n", "2026-12-30"),            // キャスト1名＋内勤 → 足りない
      p("n", "2026-12-31"),                                   // 内勤だけ → 足りない
      // 2027-01-01 の前の日（なし）
      p("a", "2027-01-01"), p("b", "2027-01-01"), p("c", "2027-01-01"),
      p("a", "2026-12-28"),                                   // 過ぎた日は見ない
    ];
    expect(findShortDays("2026-12-29", shifts, new Set(["n"]))).toEqual(["2026-12-30", "2026-12-31"]);
  });
  it("誰の予定も無い日は休みとみなして出さない", () => {
    const shifts = [p("a", "2026-12-29"), p("a", "2027-01-01"), p("b", "2027-01-01")];
    expect(findShortDays("2026-12-29", shifts, new Set())).toEqual(["2026-12-29"]);
  });
  it("公開済みの予定が今日以降に無ければ出さない", () => {
    expect(findShortDays("2026-12-29", [p("a", "2026-12-20")], new Set())).toEqual([]);
  });
  it("休みの日は除く", () => {
    const shifts = [p("a", "2026-12-30"), p("a", "2026-12-31"), p("a", "2027-01-01")];
    expect(findShortDays("2026-12-30", shifts, new Set(), new Set(["2026-12-31"]))).toEqual(["2026-12-30", "2027-01-01"]);
  });
});

describe("formatShortDay", () => {
  it("月/日（曜）", () => {
    expect(formatShortDay("2026-12-31")).toBe("12/31（木）");
    expect(formatShortDay("2027-01-02")).toBe("1/2（土）");
  });
});
