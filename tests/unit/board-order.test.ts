import { describe, expect, it } from "vitest";
import { sortBoardStaff } from "@/lib/business/board-order";

describe("sortBoardStaff", () => {
  it("番号の小さい順。番号の無い人は末尾で、元の順を保つ", () => {
    const rows = [
      { n: "a", boardOrder: null },
      { n: "b", boardOrder: 1 },
      { n: "c", boardOrder: null },
      { n: "d", boardOrder: 0 },
    ];
    expect(sortBoardStaff(rows).map((r) => r.n)).toEqual(["d", "b", "a", "c"]);
  });
});
