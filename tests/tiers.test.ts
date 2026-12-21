import { expect, test } from "vitest";
import { parse, tradeQuery } from "../src/item";
import { compare, similar } from "../src/listings";
import { editFilter } from "../src/totals";
import { TradeClient } from "../electron/trade";

function item(mods: string) {
  return parse(`Item Class: Amulets
Rarity: Rare
Test Charm
Gold Amulet
--------
Item Level: 80
--------
${mods}`);
}
test.runIf(process.env.TRADE_LIVE === "1")(
  "Standard Spirit aliases and tiers",
  async () => {
    const sample = item(`{ Prefix Modifier "Spirit" (Tier: 5) }
+30(30-33) to Spirit`);
    const rows = similar(sample.filters);
    const result = await new TradeClient().search("Standard", tradeQuery(rows));
    const { offers } = compare(result, sample, rows);
    expect(offers.length).toBeGreaterThan(0);
    expect(offers.every((o) => o.delta != null && o.delta >= -0.1)).toBe(true);
    expect(offers.some((o) => o.tiers.size > 0)).toBe(true);
    console.log(offers.length, "matching amulets");
  },
  30000,
);

test("advanced headers apply to all lines of an affix and stop at the next block", () => {
  const { filters } = item(`{ Implicit Modifier }
18(12-20)% increased Rarity of Items found
--------
{ Prefix Modifier "Pure" (Tier: 1) — Defence }
108(101-110)% increased Energy Shield
{ Prefix Modifier "Hybrid" (Tier: 4) — Defence }
24(21-25)% increased Energy Shield
+15 to maximum Life
{ Fractured Suffix Modifier "of the Ice" (Tier: 2) }
+37(36-40)% to Cold Resistance
{ Desecrated Suffix Modifier "of Fire" (Tier: 3) }
+27% to Fire Resistance
{ Suffix Modifier "of the Veil" }
+5 to Intelligence
--------
+10 to maximum Mana`);
  expect(filters.find((f) => f.tag === "implicit")?.tiers).toBeUndefined();
  expect(
    filters.find((f) => f.label.includes("increased Energy Shield")),
  ).toMatchObject({ min: 132, tiers: ["P1", "P4"] });
  expect(filters.find((f) => f.min === 15)?.tiers).toEqual(["P4"]);
  expect(filters.find((f) => f.tag === "fractured")).toMatchObject({
    tiers: ["S2"],
    roll: 25,
  });
  expect(filters.find((f) => f.tag === "desecrated")?.tiers).toEqual(["S3"]);
  expect(
    filters.find((f) => f.id.endsWith("total_elemental_resistance"))?.tiers,
  ).toEqual(["S2", "S3"]);
  expect(filters.find((f) => f.min === 5)?.tiers).toEqual(["S"]);
  expect(filters.find((f) => f.min === 10)?.tiers).toBeUndefined();
  expect(filters.some((f) => f.label.includes("{"))).toBe(false);
  expect(filters.find((f) => f.id.endsWith("affix_mods"))?.min).toBe(5);
});
test("crafted hybrid ES shares a single range and both tiers with the pure prefix", () => {
  const sample = item(`{ Prefix Modifier "Pure" (Tier: 1) }
108(101-110)% increased Energy Shield
{ Crafted Prefix Modifier "Hybrid" (Tier: 4) }
+15 to maximum Energy Shield
24(21-25)% increased Energy Shield (crafted)`);
  const es = sample.filters.filter((f) =>
    f.label.includes("increased Energy Shield"),
  );
  expect(es).toHaveLength(1);
  expect(es[0]).toMatchObject({
    label: "132% increased Energy Shield",
    min: 132,
    enabled: true,
    tiers: ["P1", "P4"],
    detail:
      "P1 · 108(101-110)% increased Energy Shield\nP4 · 24(21-25)% increased Energy Shield (crafted)",
    roll: undefined,
  });
  expect(sample.filters.find((f) => f.min === 15)?.tiers).toEqual(["P4"]);
  expect(sample.filters.find((f) => f.id.endsWith("affix_mods"))?.min).toBe(2);
  expect(sample.filters.find((f) => f.id.endsWith("crafted_mods"))?.min).toBe(
    1,
  );
  expect(tradeQuery(es).query.stats).toMatchObject([
    { type: "and", filters: [] },
    {
      type: "weight",
      value: { min: 132 },
      filters: [
        { id: "explicit.stat_4015621042", value: { weight: 1 } },
        { id: "crafted.stat_4015621042", value: { weight: 1 } },
      ],
    },
  ]);
  const rows = sample.filters.map((f) => ({
    ...f,
    enabled: f === es[0],
    max: 132,
  }));
  const roll = (n: number, tier: string) => ({
    description: n + "% increased Energy Shield",
    mods: [{ tier }],
  });
  const listings = [
    { explicitMods: [roll(108, "P1")], craftedMods: [roll(24, "P4")] },
    { explicitMods: [roll(108, "P1"), roll(24, "P4")] },
    {
      explicitMods: [
        { ...roll(132, "P1"), mods: [{ tier: "P1" }, { tier: "P4" }] },
      ],
    },
    { explicitMods: [roll(108, "P1")], craftedMods: [roll(23, "P4")] },
    { explicitMods: [roll(133, "P1")] },
  ].map((item) => ({
    item,
    listing: { price: { amount: 20, currency: "exalted" } },
  }));
  const { offers, estimate } = compare(
    { id: "test", listings, at: 1 },
    sample,
    rows,
  );
  expect(estimate).toMatchObject({ count: 3, value: 20 });
  expect(offers).toHaveLength(3);
  for (const offer of offers) {
    expect(offer.lines).toEqual(["132% increased Energy Shield"]);
    expect(offer.tiers.get(0)).toEqual(["P1", "P4"]);
    expect(offer.delta).toBe(0);
  }
});
test("merges matching affixes across sources without mixing units, conditions or implicit mods", () => {
  const { filters } = item(`{ Fractured Suffix Modifier "Fire" (Tier: 2) }
+18% to Fire Resistance
{ Desecrated Suffix Modifier "Hybrid" (Tier: 3) }
+18% to Fire Resistance
+9% to Fire Resistance while on Low Life
{ Prefix Modifier "Pure" (Tier: 2) }
70% increased Physical Damage
{ Crafted Prefix Modifier "Hybrid" (Tier: 3) }
21% increased Physical Damage
Adds 2 to 5 Physical Damage
--------
+10% to Fire Resistance (implicit)`);
  expect(
    filters.find((f) => f.label === "+36% to Fire Resistance")?.tiers,
  ).toEqual(["S2", "S3"]);
  expect(filters.find((f) => f.id.endsWith("total_fire_resistance"))?.min).toBe(
    46,
  );
  expect(
    filters.find((f) => f.label === "91% increased Physical Damage")?.tiers,
  ).toEqual(["P2", "P3"]);
  expect(filters.some((f) => f.label === "Adds 2 to 5 Physical Damage")).toBe(
    true,
  );
});
test("normal copy merges repeated armour rolls without inventing tiers or losing the crafted count", () => {
  const { filters } = item(
    "15% increased Armour (crafted)\n65% increased Armour",
  );
  expect(
    filters.find((f) => f.label === "80% increased Armour")?.tiers?.length,
  ).toBeFalsy();
  expect(
    filters
      .filter((f) => f.label.includes("increased Armour"))
      .map((f) => f.min),
  ).toEqual([80]);
  expect(filters.find((f) => f.id.endsWith("crafted_mods"))?.min).toBe(1);
});
test("one Spirit sum searches across either ID and compares either listing without counting aliases twice", () => {
  const sample = item(`{ Prefix Modifier "Spirit" (Tier: 1) }
+46(45-50) to [Spirit|Spirit]`);
  const rows = similar(sample.filters);
  const ids = ["explicit.stat_2704225257", "explicit.stat_3981240776"];
  const sum = rows.find((f) => f.sumIds)!;
  expect(sum).toMatchObject({
    enabled: true,
    min: 41.4,
    tiers: ["P1"],
    sumIds: ids,
  });
  expect(tradeQuery(rows).query.stats).toEqual([
    { type: "and", filters: [] },
    {
      type: "count",
      value: { min: 1 },
      filters: ids.map((id) => ({ id, value: { min: 41.4 }, disabled: false })),
    },
  ]);
  const listings = ids.map((id) => ({
    listing: { price: { amount: 20, currency: "exalted" } },
    item: {
      explicitMods: [
        {
          description: "+46 to [Spirit|Spirit]",
          hash: "stat." + id,
          mods: [{ tier: "P1" }],
        },
      ],
    },
  }));
  const { offers, estimate } = compare(
    { id: "test", listings, at: 1 },
    sample,
    rows,
  );
  expect(estimate).toMatchObject({ count: 2, value: 20 });
  expect(offers[0].tiers.get(0)).toEqual(["P1"]);
  const raw = editFilter(
    rows,
    rows.findIndex((f) => f.tag === "explicit"),
    { enabled: true },
  );
  expect(raw.find((f) => f.sumIds)?.enabled).toBe(false);
});
test("sum across sources applies both limits locally and keeps flat Spirit separate from percent", () => {
  const sample = item(
    "+10 to Spirit (implicit)\n+30 to Spirit\n12% increased Spirit",
  );
  const rows = sample.filters.map((f) => ({
    ...f,
    enabled: f.label === "Σ 40 to Spirit",
    max: 45,
  }));
  expect(rows.filter((f) => f.sumIds).map((f) => f.min)).toEqual([40, 12]);
  const listings = [29, 30, 36].map((n) => ({
    listing: { price: { amount: 12, currency: "exalted" } },
    item: {
      implicitMods: ["+10 to Spirit"],
      explicitMods: ["+" + n + " to Spirit", "12% increased Spirit"],
    },
  }));
  const { estimate } = compare({ id: "test", listings, at: 1 }, sample, rows);
  expect(estimate).toMatchObject({ count: 1, value: 12 });
});
test("duplicate numeric templates work beyond Spirit, ordinary copies have no invented tiers", () => {
  const sample = item("16% increased Critical Hit Chance");
  expect(sample.filters.find((f) => f.sumIds)?.sumIds).toHaveLength(2);
  expect(sample.filters.some((f) => f.tiers?.length)).toBe(false);
});
