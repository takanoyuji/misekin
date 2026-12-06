/**
 * 星狼（Store.timeBasedShifts の店）の画面の言葉（2026-12-06 透「在店予定」）。
 * 「出演予定」を「在店予定」に言い換えた。時刻で組まない店（VLL・Exhale）のメニューは「シフト管理」「シフト希望」のまま
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const read = (rel: string) => fs.readFileSync(path.resolve(__dirname, "../..", rel), "utf8");

describe("在店予定の言葉", () => {
  it("メニューは 時刻で組む店だけ「在店予定」「入れる時間」、ほかの店は「シフト管理」「シフト希望」のまま", () => {
    const sidebar = read("src/components/layout/app-sidebar.tsx");
    expect(sidebar).toContain('timeBasedShiftsOnly ? "在店予定" : "シフト管理"');
    expect(sidebar).toContain('timeBasedShiftsOnly ? "入れる時間" : "シフト希望"');
  });

  it("星狼の画面・API・操作の文言に「出演」が残っていない", () => {
    for (const f of [
      "src/components/layout/app-sidebar.tsx",
      "src/app/(app)/shifts/page.tsx",
      "src/app/(app)/shifts/time-shift-board.tsx",
      "src/app/(app)/shifts/time-shifts-view.tsx",
      "src/app/(app)/my-shifts/page.tsx",
      "src/app/(app)/my-shifts/time-availability-form.tsx",
      "src/actions/time-shift.ts",
      "src/app/api/v1/shifts/route.ts",
    ]) {
      expect(read(f), f).not.toContain("出演");
    }
    expect(read("src/app/(app)/shifts/time-shift-board.tsx")).toContain("在店予定（公開済み）");
  });
});
