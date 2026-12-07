import { describe, it, expect } from "vitest";
import {
  deadlineDateFor,
  deadlineInstantFor,
  formatDeadline,
  formatDeadlineRules,
  isPastDeadline,
  parseDeadlineRules,
  parseDeadlineRuleText,
  type DeadlineRule,
} from "@/lib/business/time-availability-deadline";

const TZ = "Asia/Tokyo";
// 星狼（店長 透 2026-12-06）: 1〜15日は前月25日24時まで / 16日〜月末は前月28日24時まで
const XL: DeadlineRule[] = [
  { fromDay: 1, toDay: 15, monthsBefore: 1, closeDay: 25 },
  { fromDay: 16, toDay: 31, monthsBefore: 1, closeDay: 28 },
];
const jst = (s: string) => new Date(`${s}+09:00`);

describe("入れる時間の締め切り", () => {
  it("星狼の決まり: 前半は前月25日、後半は前月28日。年をまたぐ", () => {
    expect(deadlineDateFor("2027-01-01", XL)).toBe("2026-12-25");
    expect(deadlineDateFor("2027-01-15", XL)).toBe("2026-12-25");
    expect(deadlineDateFor("2027-01-16", XL)).toBe("2026-12-28");
    expect(deadlineDateFor("2027-01-31", XL)).toBe("2026-12-28");
    expect(deadlineDateFor("2027-03-31", XL)).toBe("2027-02-28");
  });

  it("24時＝締め切り日の翌日 0:00（店舗のタイムゾーン）。その直前までは出せる", () => {
    expect(deadlineInstantFor("2027-01-05", XL, TZ)!.toISOString()).toBe(
      "2026-12-25T15:00:00.000Z"
    );
    expect(isPastDeadline("2027-01-05", XL, TZ, jst("2026-12-25T23:59:59"))).toBe(false);
    expect(isPastDeadline("2027-01-05", XL, TZ, jst("2026-12-26T00:00:00"))).toBe(true);
    // 後半は28日まで出せる
    expect(isPastDeadline("2027-01-20", XL, TZ, jst("2026-12-27T12:00:00"))).toBe(false);
    expect(isPastDeadline("2027-01-20", XL, TZ, jst("2026-12-29T00:00:00"))).toBe(true);
  });

  it("締め切りを設定していない店は過ぎない", () => {
    expect(deadlineDateFor("2026-12-01", [])).toBeNull();
    expect(isPastDeadline("2026-01-01", [], TZ, new Date())).toBe(false);
  });

  it("締め切りの日が月の日数を超えたら月末にする", () => {
    const rules: DeadlineRule[] = [{ fromDay: 1, toDay: 31, monthsBefore: 1, closeDay: 31 }];
    expect(deadlineDateFor("2027-03-10", rules)).toBe("2027-02-28");
  });

  it("文から読む・文に戻す", () => {
    const r = parseDeadlineRuleText("1-15: 前月25日\n16〜31日 前月28");
    expect(r).toEqual({ ok: true, rules: XL });
    expect(formatDeadlineRules(XL)).toBe("1-15: 前月25日\n16-31: 前月28日");
    expect(parseDeadlineRuleText("")).toEqual({ ok: true, rules: [] });
  });

  it("読めない・重なる・当月で対象の日より後は弾く", () => {
    expect(parseDeadlineRuleText("毎月25日").ok).toBe(false);
    expect(parseDeadlineRuleText("1-15: 前月25日\n10-31: 前月28日").ok).toBe(false);
    expect(parseDeadlineRuleText("15-1: 前月25日").ok).toBe(false);
    expect(parseDeadlineRuleText("16-31: 当月20日").ok).toBe(false);
    expect(parseDeadlineRuleText("16-31: 当月10日").ok).toBe(true);
  });

  it("保存値の壊れた組は捨てる", () => {
    expect(
      parseDeadlineRules([
        { fromDay: 1, toDay: 15, monthsBefore: 1, closeDay: 25 },
        { fromDay: "x" },
        { fromDay: 10, toDay: 20, monthsBefore: 1, closeDay: 28 }, // 前と重なる
        null,
      ])
    ).toEqual([XL[0]]);
    expect(parseDeadlineRules("[]")).toEqual([]);
  });

  it("表示「12/25 24時まで」", () => {
    expect(formatDeadline("2026-12-25")).toBe("12/25 24時まで");
  });
});
