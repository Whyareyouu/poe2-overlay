import { test, expect } from "vitest";
import { type Book, money, quote, uniqueQuote } from "../src/price";
import { parse } from "../src/item";
import { example } from "../electron/config";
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
test("unique price labels follow the quoted key and original corruption, including legacy caches", () => {
  const wand = parse(example);
  const normal = parse(example.replace("Corrupted", ""));
  const prices = { ...b, Prices: { Cursecarver: 20 } };
  const book = { ...prices, UniqueCategories: { Cursecarver: "wand" } };
  expect(uniqueQuote(prices, wand)).toMatchObject({
    value: 20,
    label: "Базовая цена без учёта роллов",
  });
  expect(uniqueQuote(book, wand)?.label).toContain("неосквернённой версии");
  expect(uniqueQuote(book, normal)?.label).toBe("Нижняя цена без учёта роллов");
  expect(uniqueQuote(book, { ...wand, identified: false })).toBeUndefined();
  const jewel = parse(
    "Item Class: Jewels\nRarity: Unique\nTest\nRuby\n--------\nItem Level: 80\n--------\nCorrupted",
  );
  const jewels = {
    ...b,
    Prices: { Test: 10, "Test Ruby": 15 },
    UniqueCategories: { "Test Ruby": "jewel" },
  };
  expect(uniqueQuote(jewels, jewel)).toMatchObject({
    value: 15,
    label: expect.stringContaining("самоцветов"),
  });
});
