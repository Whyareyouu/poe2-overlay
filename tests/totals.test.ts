import { expect, test } from "vitest";
import { loosen, parse, tradeURL } from "../src/item";
import { editFilter } from "../src/totals";
import { compare, similar } from "../src/listings";

function robe(mods: string) {
  return parse(`Item Class: Body Armours
Rarity: Rare
Dream Shroud
Vile Robe
--------
Energy Shield: 603 (augmented)
--------
Requirements:
Level: 65
Int: 95
--------
Item Level: 81
--------
${mods}`);
}
const sample = robe(`132% increased Energy Shield
+46 to Spirit
+6 to Intelligence
+27(24-28)% to Fire Resistance
+31% to Cold Resistance
+15 to maximum Energy Shield (crafted)`);
const elemental = "pseudo.pseudo_total_elemental_resistance";
const fire = "pseudo.pseudo_total_fire_resistance";
const cold = "pseudo.pseudo_total_cold_resistance";

test("Vile Robe has per-stat and combined totals plus mod counts", () => {
  const rows = sample.filters.filter((f) => f.tag === "pseudo");
  expect(rows.filter((f) => f.enabled).map((f) => f.label)).toEqual([
    "Σ 46 to Spirit",
  ]);
  expect(Object.fromEntries(rows.map((f) => [f.id, f.min]))).toEqual({
    "sum:# to Spirit": 46,
    "pseudo.pseudo_total_intelligence": 6,
    "pseudo.pseudo_total_attributes": 6,
    [fire]: 27,
    [cold]: 31,
    [elemental]: 58,
    "pseudo.pseudo_number_of_affix_mods": 6,
    "pseudo.pseudo_number_of_crafted_mods": 1,
  });
  const automatic = similar(sample.filters);
  expect(automatic.find((f) => f.id === elemental)).toMatchObject({
    enabled: true,
    min: 52.2,
  });
  expect(
    automatic.filter((f) => f.enabled && f.parts?.includes("fire")),
  ).toHaveLength(1);
  expect(
    loosen(rows, true)
      .slice(-2)
      .map((f) => f.min),
  ).toEqual([6, 1]);
});
test("sum and components replace each other, not unrelated filters", () => {
  let filters = sample.filters;
  const select = (id: string) => {
    filters = editFilter(
      filters,
      filters.findIndex((f) => f.id === id),
      { enabled: true },
    );
  };
  const selected = () => filters.filter((f) => f.enabled).map((f) => f.id);
  select(elemental);
  expect(selected()).toContain("explicit.stat_328541901");
  expect(selected()).not.toContain("explicit.stat_3372524247");
  expect(selected()).not.toContain("explicit.stat_4220027924");
  select(fire);
  select(cold);
  expect(selected()).not.toContain(elemental);
  expect(selected()).toEqual(expect.arrayContaining([fire, cold]));
  select("explicit.stat_3372524247");
  expect(selected()).not.toContain(fire);
  expect(selected()).toContain(cold);
  filters = editFilter(
    filters,
    filters.findIndex((f) => f.id === elemental),
    { min: 50, max: 80, enabled: true },
  );
  const query = JSON.parse(
    new URL(tradeURL(filters, "Standard")).searchParams.get("q")!,
  ).query;
  expect(
    query.stats[0].filters.filter((f: { id: string }) =>
      f.id.startsWith("pseudo."),
    ),
  ).toEqual([{ id: elemental, value: { min: 50, max: 80 }, disabled: false }]);
});
test("multiple sources, hybrids and penalties are summed without conditional or maximum bonuses", () => {
  const { filters } = robe(`+10% to all Elemental Resistances (implicit)
+5% to Fire Resistance (rune)
+7% to Cold and Chaos Resistances
-3% to Lightning Resistance
+2% to Maximum Lightning Resistance
+9% to Fire Resistance while on Low Life
+4 to all Attributes
+8 to Strength and Dexterity
+10 to Intelligence (fractured)
+20 to maximum Life (rune)
+70 to maximum Life
+15 to maximum Mana`);
  const total = (key: string) =>
    filters.find((f) => f.id === "pseudo.pseudo_total_" + key)?.min;
  expect(total("fire_resistance")).toBe(15);
  expect(total("cold_resistance")).toBe(17);
  expect(total("lightning_resistance")).toBe(7);
  expect(total("elemental_resistance")).toBe(39);
  expect(total("resistance")).toBe(46);
  expect(total("intelligence")).toBe(14);
  expect(total("attributes")).toBe(38);
  expect(total("life")).toBe(90);
  expect(total("mana")).toBe(15);
});
test("estimation uses the original total and accepts different elements, with no price bonus for affix counts", () => {
  const rows = sample.filters.map((f) => ({
    ...f,
    min: 40,
    enabled: f.id === elemental || f.id.includes("number_of"),
  }));
  const offer = {
    item: {
      implicitMods: ["+10% to all Elemental Resistances"],
      explicitMods: [
        { description: "+28% to [Resistances|Lightning Resistance]" },
      ],
    },
    listing: { price: { amount: 20, currency: "exalted" } },
  };
  const { estimate, offers } = compare(
    { id: "test", listings: [offer], at: 1 },
    sample,
    rows,
  );
  expect(offers[0].delta).toBe(0);
  expect(estimate?.value).toBe(20);
});
