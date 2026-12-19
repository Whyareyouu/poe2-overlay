import { test, expect } from "vitest";
import { type Book, money, quote } from "../src/price";
const b: Book = {
  League: "Demo",
  Leagues: [],
  Prices: { Alloy: 5 },
  Updated: 1,
  Stale: false,
  Rates: { exalted: 1, chaos: 15, divine: 300 },
};
test("currency boundaries, stacks and missing prices", () => {
  expect(money(14, "Auto", b)).toBe("14 ex");
  expect(money(quote(b, ["Alloy"], 3), "Auto", b)).toBe("1 c");
  expect(money(300, "Auto", b)).toBe("1 div");
  expect(money(300, "Chaos", b)).toBe("20 c");
  expect(money(quote(b, ["Missing"]), "Auto", b)).toBe("?");
  expect(money(1, "Divine")).toBe("?");
});
