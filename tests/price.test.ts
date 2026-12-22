import { test, expect } from "vitest";
import { type Book, itemQuote, money, quote, uniqueQuote } from "../src/price";
import { parse, tradeQuery } from "../src/item";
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
  expect(money(14, "Auto", b)).toEqual({ amount: "14", currency: "exalted" });
  expect(money(quote(b, ["Alloy"], 3), "Auto", b)).toEqual({
    amount: "1",
    currency: "chaos",
  });
  expect(money(300, "Auto", b)).toEqual({ amount: "1", currency: "divine" });
  expect(money(300, "Chaos", b)).toEqual({ amount: "20", currency: "chaos" });
  expect(money(quote(b, ["Missing"]), "Auto", b)).toBeUndefined();
  expect(money(1, "Divine")).toBeUndefined();
  expect(
    quote(
      { ...b, Prices: { ...b.Prices, "Hysseg's Claw": 42 } },
      ["hysseg\u2019s claw"],
      2,
    ),
  ).toBe(84);
});
test("reward amounts keep compact precision separately from the orb", () => {
  expect(money(12345, "Exalted", b, true)).toEqual({
    amount: "12.3k",
    currency: "exalted",
  });
  expect(money(1234500, "Exalted", b, true)?.amount).toBe("1.23M");
  expect(money(1, "Divine", b, true)).toEqual({
    amount: "<0.01",
    currency: "divine",
  });
});
test("Scout and Trade use the uncut gem level, not its item level or a different variant", () => {
  const gem = parse(`Item Class: Uncut Skill Gems
Rarity: Currency
Uncut Skill Gem
--------
Level: 20
--------
Item Level: 82`);
  const prices = { "Uncut Skill Gem": 1, "Uncut Skill Gem (Level 19)": 5 };
  expect(itemQuote({ ...b, Prices: prices }, gem)).toBeUndefined();
  expect(
    itemQuote(
      { ...b, Prices: { ...prices, "Uncut Skill Gem (Level 20)": 80 } },
      gem,
    ),
  ).toBe(80);
  expect(tradeQuery(gem.filters).query.filters).toMatchObject({
    misc_filters: { filters: { gem_level: { min: 20, max: 20 } } },
  });
  expect(gem.filters.some((f) => f.id === "lvl")).toBe(false);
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
