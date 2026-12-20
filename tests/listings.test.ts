import { expect, test } from "vitest";
import { parse, tradeQuery } from "../src/item";
import {
  compare,
  reliability,
  similar,
  wider,
  type Listing,
} from "../src/listings";
import { TradeClient } from "../electron/trade";

test("reliability reflects usable sample size, dispersion and relaxed filters", () => {
  const sample = { count: 8, low: 85, high: 120, value: 100 };
  expect(reliability(sample, false)).toBe("high");
  expect(reliability(sample, true)).toBe("medium");
  expect(reliability({ ...sample, count: 3 }, false)).toBe("low");
  expect(reliability({ ...sample, high: 121 }, false)).toBe("medium");
  expect(reliability({ ...sample, high: 186 }, false)).toBe("low");
});

const robe = parse(`Item Class: Body Armours
Rarity: Rare
Dream Shroud
Vile Robe
--------
Energy Shield: 300 (augmented)
--------
Item Level: 80
--------
+100 to maximum Life
+30% to Fire Resistance
+40% to Cold Resistance
+25 to Intelligence`);
const filters = similar(robe.filters);
const book = {
  League: "Standard",
  Leagues: [],
  Prices: { "Vaal Orb": 10 },
  Rates: { exalted: 2, chaos: 40, divine: 600 },
  Updated: 1,
  Stale: false,
};
function offer(amount: number, currency = "exalted", scale = 1): Listing {
  return {
    listing: { price: { amount, currency }, account: { name: "Demo" } },
    item: {
      ilvl: 77,
      extended: { es: 360 },
      properties: [
        {
          name: "[EnergyShield|Energy Shield]",
          values: [[String(300 * scale), 1]],
        },
        { name: "Quality", values: [["+20%", 1]] },
      ],
      explicitMods: [
        {
          hash: "stat.explicit.stat_3299347043",
          description: "+" + 100 * scale + " to maximum Life",
        },
        "+" + 30 * scale + "% to [Resistances|Fire Resistance]",
        "+" + 40 * scale + "% to [Resistances|Lightning Resistance]",
      ],
    },
  };
}
function evaluate(...listings: Listing[]) {
  return compare({ id: "test", listings, at: 1 }, robe, filters, book);
}
test("rare equipment with several characteristics matches the slot and total bonuses", () => {
  const { query } = tradeQuery(filters);
  expect(query.type).toBeUndefined();
  expect(query).toMatchObject({
    filters: {
      equipment_filters: { filters: { es: { min: 270 } } },
      type_filters: {
        filters: {
          rarity: { option: "rare" },
          category: { option: "armour.chest" },
        },
      },
      misc_filters: { filters: { corrupted: { option: "false" } } },
    },
  });
  expect(
    filters.filter((f) => f.enabled && f.group === "stat").map((f) => f.min),
  ).toEqual([63, 90]);
  expect(query.stats).toMatchObject([
    {
      filters: [
        { id: "pseudo.pseudo_total_elemental_resistance", value: { min: 63 } },
        { id: "pseudo.pseudo_total_life", value: { min: 90 } },
      ],
    },
  ]);
});
test("key properties can use the item's thresholds without changing selection", () => {
  const exact = similar(robe.filters, false);
  expect(exact.map((f) => f.enabled)).toEqual(filters.map((f) => f.enabled));
  expect(exact.filter((f) => f.enabled && f.min).map((f) => f.min)).toEqual([
    300, 70, 100,
  ]);
});
test("wider relaxes the lowest priority, retaining the class and at least one stat", () => {
  const next = wider(filters)!;
  expect(
    next.filter((f) => f.enabled && f.group === "stat").map((f) => f.min),
  ).toEqual([90]);
  expect(next.find((f) => f.id === "category")?.enabled).toBe(true);
  expect(wider(wider(next)!)).toBeUndefined();
  expect(filters.filter((f) => f.enabled && f.group === "stat")).toHaveLength(
    2,
  );
});
test("automatic pricing prefers genuinely close items even if signed differences cancel", () => {
  const far = offer(1);
  far.item.explicitMods = ["+140 to maximum Life", "+42% to Cold Resistance"];
  const matches = [10, 11, 12, 13, 14].map((n) => offer(n));
  const result = {
    id: "closest",
    at: 1,
    listings: [far, ...matches, offer(15, "exalted", 0.9)],
  };
  const auto = compare(result, robe, filters, book, true);
  expect(auto.offers[0].price.amount).toBe(10);
  expect(auto.offers.at(-1)?.delta).toBeCloseTo(0);
  expect(auto.offers.at(-1)?.excluded).toContain("более близких");
  expect(auto.estimate).toMatchObject({ count: 6, raw: 12.5 });
  const manual = evaluate(...result.listings);
  expect(manual.offers[0].price.amount).toBe(1);
  expect(manual.estimate?.count).toBe(7);
});
test("uses original values, structured and string mods, actual defences, and bounded corrections", () => {
  const { offers, estimate } = evaluate(offer(20, "exalted", 0.9));
  expect(offers[0].quality).toBe(20);
  expect(offers[0].delta).toBeCloseTo(-0.1);
  expect(offers[0].lines).toContain("+27% to Fire Resistance");
  expect(estimate?.value).toBeCloseTo(26.62);
  expect(evaluate(offer(20, "exalted", 1.1)).estimate?.value).toBeLessThan(20);
  expect(evaluate(offer(20, "exalted", 0.2)).estimate?.value).toBe(30);
});
test("only priced, convertible offers influence median, even with an outlier", () => {
  const x = evaluate(
    offer(0),
    offer(2, "vaal"),
    offer(50, "divine"),
    offer(1, "chaos"),
    offer(10, "unknown"),
  );
  expect(x.offers.length).toBe(4);
  expect(x.estimate).toMatchObject({ value: 20, count: 3 });
  expect(evaluate(offer(20), offer(40)).estimate?.value).toBe(30);
  expect(evaluate().estimate).toBeUndefined();
  expect(evaluate(offer(5, "unknown")).estimate).toBeUndefined();
});
test("unreadable stats do not invent a difference; manual base-only searches use raw prices", () => {
  const listing = offer(33);
  listing.item = {};
  expect(evaluate(listing).estimate).toBeUndefined();
  expect(
    compare(
      { listings: [listing], at: 1, id: "test" },
      robe,
      filters.map((f) => ({ ...f, enabled: f.group === "identity" })),
    ).estimate,
  ).toMatchObject({ adjusted: false, value: 33 });
});
test("both medians use the same fully comparable offers even when correction changes their order", () => {
  const partial = offer(1);
  partial.item.explicitMods = ["+100 to maximum Life"];
  const result = compare(
    {
      id: "sample",
      total: 80,
      at: 1,
      listings: [
        partial,
        offer(20, "exalted", 0.9),
        offer(22),
        offer(30),
        offer(1, "unknown"),
      ],
    },
    robe,
    filters,
    book,
  );
  expect(result).toMatchObject({ total: 80, loaded: 5, targetCount: 3 });
  expect(result.offers).toHaveLength(5);
  expect(result.offers[0].matched).toBe(2);
  expect(result.offers[0].excluded).toContain("Elemental Resistance");
  expect(result.offers[0].delta).toBeUndefined();
  expect(result.offers[4].excluded).toContain("unknown");
  expect(result.estimate).toMatchObject({ count: 3, raw: 22 });
  expect(result.estimate?.value).toBeCloseTo(26.62);
  expect(evaluate(partial).estimate).toBeUndefined();
  expect(evaluate(offer(20), offer(40)).estimate?.raw).toBe(30);
});
test.runIf(process.env.TRADE_LIVE === "1")(
  "live Standard listing search",
  async () => {
    const sample = parse(`Item Class: Body Armours
Rarity: Rare
Dream Shroud
Vile Robe
--------
Energy Shield: 300 (augmented)
--------
Item Level: 80
--------
+28 to maximum Life`);
    const rows = similar(sample.filters);
    const result = await new TradeClient().search("Standard", tradeQuery(rows));
    const { offers, estimate } = compare(result, sample, rows, book);
    console.log("Trade", offers.length, "offers", estimate?.count, "priced");
    expect(offers.length).toBeGreaterThan(0);
    expect(estimate?.value).toBeGreaterThan(0);
  },
  30000,
);
