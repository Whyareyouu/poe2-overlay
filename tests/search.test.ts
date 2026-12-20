import { expect, test } from "vitest";
import { parse, tradeQuery, type Filter } from "../src/item";
import { compare, similar, wider } from "../src/listings";
import { editFilter } from "../src/totals";

function rare(slot: string, base: string, mods: string, properties = "") {
  return parse(`Item Class: ${slot}
Rarity: Rare
Test Item
${base}
--------
${properties}
Item Level: 82
--------
${mods}`);
}

const active = (rows: Filter[]) =>
  Object.fromEntries(
    rows.filter((f) => f.enabled && f.min).map((f) => [f.id, f.min]),
  );

test("boots prioritise movement, life and total resistance, independently of affix order", () => {
  const mods = [
    "+8 to Dexterity",
    "+40 to maximum Mana",
    "+30% to Cold Resistance",
    "+110 to maximum Life (desecrated)",
    "30% increased Movement Speed",
    "+12% to Fire Resistance (rune)",
  ];
  for (const batch of [mods, mods.slice().reverse()]) {
    const boots = rare(
      "Boots",
      "Bulwark Greaves",
      batch.join("\n"),
      "Armour: 354\n",
    );
    const rows = similar(boots.filters);
    expect(active(rows)).toEqual({
      "pseudo.pseudo_increased_movement_speed": 27,
      "pseudo.pseudo_total_life": 99,
      "pseudo.pseudo_total_elemental_resistance": 37.8,
    });
    expect(active(wider(rows)!)).toEqual({
      "pseudo.pseudo_increased_movement_speed": 27,
      "pseudo.pseudo_total_life": 99,
    });
    const result = compare(
      {
        id: "boots",
        at: 1,
        listings: [
          {
            item: {
              explicitMods: [
                "30% increased Movement Speed",
                "+110 to maximum Life",
                "+42% to Lightning Resistance",
              ],
            },
            listing: { price: { amount: 17, currency: "exalted" } },
          },
        ],
      },
      boots,
      rows,
    );
    expect(result.estimate).toMatchObject({ value: 17, count: 1 });
  }
});

test("tiers break ties between otherwise equivalent modifiers and survive relaxation", () => {
  const sample = rare(
    "Jewels",
    "Ruby",
    `{ Prefix Modifier (Tier: 8) }
14% increased Projectile Damage
{ Prefix Modifier (Tier: 2) }
14% increased Fire Damage
{ Suffix Modifier (Tier: 1) }
14% increased Cold Damage
{ Suffix Modifier (Tier: 3) }
14% increased Lightning Damage`,
  );
  const rows = similar(sample.filters);
  const tiers = (r: Filter[]) =>
    r.filter((f) => f.enabled).flatMap((f) => f.tiers ?? []);
  expect(tiers(rows)).toEqual(["P2", "S1", "S3"]);
  expect(tiers(wider(rows)!)).toEqual(["P2", "S1"]);
  expect(tradeQuery(rows).query.type).toBe("Ruby");
});

test("a rare with four strong stats relaxes to three while keeping its defining properties", () => {
  const ring = rare(
    "Rings",
    "Gold Ring",
    `+124 to maximum Life
+35% to Chaos Resistance
{ Suffix Modifier (Tier: 1) }
+45% to Cold Resistance
{ Prefix Modifier (Tier: 1) }
Adds 12 to 22 Physical Damage to Attacks`,
  );
  const rows = similar(ring.filters);
  expect(Object.keys(active(rows))).toHaveLength(4);
  const expanded = active(wider(rows)!);
  expect(Object.keys(expanded)).toHaveLength(3);
  expect(expanded["pseudo.pseudo_total_life"]).toBe(111.6);
});

test("a physical weapon does not match elemental DPS alone", () => {
  const mace = rare(
    "Two Hand Maces",
    "Giant Maul",
    "110% increased Physical Damage",
    "Physical Damage: 200-400\nElemental Damage: 10-20\nAttacks per Second: 1.20\n--------\n",
  );
  expect(active(similar(mace.filters))).toEqual({ pdps: 324 });
});

test("weapons compare actual mixed DPS once and keep skill levels and arrows discrete", () => {
  const bow = rare(
    "Bows",
    "Fanatic Bow",
    `120% increased Physical Damage
Adds 28 to 46 Fire Damage
Adds 2 to 103 Lightning Damage
15% increased Attack Speed
Bow Attacks fire an additional Arrow
+4 to Level of all Projectile Skills`,
    `Physical Damage: 99-165
Elemental Damage: 28-46, 2-103
Chaos Damage: 28-64
Attacks per Second: 1.20
--------\n`,
  );
  const rows = similar(bow.filters);
  expect(active(rows)).toEqual({
    dps: 288.9,
    "explicit.stat_3885405204": 1,
    "explicit.stat_1202301673": 4,
  });
  const result = compare(
    {
      id: "bow",
      at: 1,
      listings: [
        {
          listing: { price: { amount: 50, currency: "exalted" } },
          item: {
            extended: { dps: 352.8, pdps: 190.2, edps: 107.4 },
            properties: [
              { name: "[Physical] Damage", values: [["99-165", 1]] },
              {
                name: "[ElementalDamage|Elemental] Damage",
                values: [
                  ["28-46", 4],
                  ["2-103", 6],
                ],
              },
              { name: "[Chaos] Damage", values: [["28-64", 7]] },
              { name: "Attacks per Second", values: [["1.20", 0]] },
            ],
            explicitMods: [
              "Bow Attacks fire 1 additional Arrows",
              "+4 to Level of all Projectile Skills",
            ],
          },
        },
      ],
    },
    bow,
    rows,
  );
  expect(result.offers[0].delta).toBe(0);
  expect(result.offers[0].lines).toContain("Elemental Damage · 28-46, 2-103");
});

test("class search is reversible, exact when little is known, and never crosses slots", () => {
  const ring = rare(
    "Rings",
    "Gold Ring",
    "+80 to maximum Life\n+30% to Cold Resistance",
  );
  const rows = similar(ring.filters);
  const base = editFilter(
    rows,
    rows.findIndex((f) => f.id === "type"),
    { enabled: true },
  );
  expect(tradeQuery(base).query.type).toBe("Gold Ring");
  expect(base.find((f) => f.id === "category")?.enabled).toBe(false);
  const single = similar(
    rare("Rings", "Gold Ring", "+80 to maximum Life").filters,
  );
  expect(tradeQuery(single).query.type).toBe("Gold Ring");
  expect(tradeQuery(wider(single)!).query).toMatchObject({
    filters: {
      type_filters: { filters: { category: { option: "accessory.ring" } } },
    },
  });
  expect(tradeQuery(wider(single)!).query.type).toBeUndefined();
  const blank = similar(rare("Rings", "Gold Ring", "Unidentified").filters);
  expect(tradeQuery(blank).query.type).toBe("Gold Ring");
  expect(wider(blank)).toBeUndefined();
});

test("skill gems use gem filters and retain exact level regardless of tolerance", () => {
  const gem = parse(`Item Class: Skill Gems
Rarity: Gem
Spark
--------
Level: 20 (Max)
Quality: +20% (augmented)
--------
Sockets: S S S S S
--------
Corrupted`);
  const { query } = tradeQuery(similar(gem.filters));
  expect(query.type).toBe("Spark");
  expect(query.filters).toMatchObject({
    misc_filters: {
      filters: {
        gem_level: { min: 20, max: 20 },
        gem_sockets: { min: 5 },
        corrupted: { option: "true" },
      },
    },
    type_filters: { filters: { quality: { min: 18 } } },
  });
  expect(query.filters).not.toHaveProperty("equipment_filters");
});

test("craft bases retain item level and sockets, uniques keep name, base, corruption and variable rolls", () => {
  const base = parse(
    "Item Class: Body Armours\nRarity: Normal\nSuperior Vile Robe\n--------\nSockets: S S\n--------\nItem Level: 82",
  );
  expect(base.base).toBe("Vile Robe");
  expect(active(similar(base.filters))).toEqual({ ilvl: 82, rune_sockets: 2 });
  const unique = parse(`Item Class: Wands
Rarity: Unique
Cursecarver
Acrid Wand
--------
Item Level: 80
--------
49% increased Mana Regeneration Rate
16(10-20)% increased Cast Speed
38(30-40)% more Spell Damage
+4(1-4) to Level of Elemental Weakness Skills
--------
Corrupted`);
  const rows = similar(unique.filters);
  expect(rows.filter((f) => f.enabled && f.min).map((f) => f.roll)).toEqual([
    60, 100, 80,
  ]);
  expect(tradeQuery(wider(rows)!).query).toMatchObject({
    name: "Cursecarver",
    type: "Acrid Wand",
    filters: { misc_filters: { filters: { corrupted: { option: "true" } } } },
  });
});
