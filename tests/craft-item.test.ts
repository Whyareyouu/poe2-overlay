import { readFileSync } from "node:fs";
import { beforeAll, expect, test } from "vitest";
import { parse, weaponDps } from "../src/item";
import type { Catalog } from "../src/craft/catalog.mts";
import { loadCatalog } from "../src/craft/store.mts";
import { importItem } from "../src/craft/import.mts";
import { calculateItem } from "../src/craft/properties.mts";
import {
  itemState,
  rulesFor,
  currency,
  type ItemState,
} from "../src/craft/rules.mts";
import { action } from "../src/craft/actions.mts";

let c: Catalog;
beforeAll(() => {
  c = loadCatalog("data/craft").catalog;
}, 20000);
const bow = readFileSync("tools/craft-bow.txt", "utf8");
const rune = "Metadata/Items/SoulCores/";
function base(name: string) {
  return Object.keys(c.data.base_items).find(
    (k) => c.data.base_items[k].name === name,
  )!;
}
function manual(name: string, fields: Partial<ItemState> = {}) {
  const baseId = base(name);
  return calculateItem(
    rulesFor(c, baseId),
    itemState.parse({ baseId, rarity: "Rare", ilvl: 82, ...fields }),
  );
}
function copy(name: string, mods: string, header = "") {
  const cls = c.data.base_items[base(name)].item_class;
  return (
    "Item Class: " +
    c.data.item_classes[cls].name +
    "\nRarity: Rare\nTest\n" +
    name +
    "\n--------\n" +
    header +
    "Item Level: 82\n--------\n" +
    mods
  );
}
test("a bow retains its separate rolls before Trade merges them, including both ends of a damage roll", () => {
  const result = importItem(c, bow);
  expect(result).toMatchObject({
    status: "calculated",
    free: { prefix: 0, suffix: 2, sockets: 1 },
    item: {
      baseId: base("Dualstring Bow"),
      affixes: [
        { values: [42] },
        {
          modId: "LocalIncreasedPhysicalDamagePercentAndAccuracyRating1",
          values: [17, 18],
        },
        { values: [2, 5] },
        { values: [6], fractured: true },
      ],
      augments: [rune + "RuneFireLesser"],
    },
    properties: {
      physical: { min: 40, max: 76 },
      attacksPerSecond: { value: 1.22 },
    },
    dps: { dps: 76, pdps: 70, edps: 6 },
    issues: [],
  });
  if (result.status !== "calculated") throw Error("import");
  expect(result.blocks[3]).toMatchObject({
    tier: 8,
    side: "prefix",
    lines: [expect.stringContaining("17"), expect.stringContaining("18")],
  });
  expect(result.dps).toEqual(weaponDps(bow));
  expect(
    parse(bow).filters.find((f) => f.label === "59% increased Physical Damage"),
  ).toMatchObject({ tiers: ["P8", "P8"] });
  const r = rulesFor(c, result.item.baseId);
  const original = structuredClone(result.item);
  const first = calculateItem(r, result.item);
  expect(first).toMatchObject({
    properties: result.properties,
    dps: result.dps,
  });
  expect(calculateItem(r, result.item)).toEqual(first);
  expect(result.item).toEqual(original);
});

test("shield block is floored independently of armour quality and an inserted rune", () => {
  const shield = copy(
    "Splintered Tower Shield",
    '{ Rune Modifier }\n16% increased Armour, Evasion and Energy Shield (rune)\n--------\n{ Prefix Modifier "Lacquered" (Tier: 10) }\n+21(16-27) to Armour\n{ Prefix Modifier "Steadfast" (Tier: 3) }\n18(15-19)% increased Block chance',
    "Quality: +20% (augmented)\nArmour: 54 (augmented)\nBlock Chance: 30% (augmented)\n--------\nSockets: S\n--------\n",
  );
  expect(importItem(c, shield)).toMatchObject({
    status: "calculated",
    properties: { armour: { value: 54 }, block: { value: 30 } },
    free: { prefix: 1, sockets: 0 },
  });
  expect(importItem(c, shield.replace("30%", "31%"))).toMatchObject({
    status: "unknown",
    issues: [{ field: "block" }],
  });
});

test("Vile Robe orders reversed hybrid lines by stat, then applies the quality action once", () => {
  const robe = copy(
    "Vile Robe",
    '{ Prefix Modifier "Protective" (Tier: 8) }\n25(15-26)% increased Energy Shield\n{ Prefix Modifier "Deacon\'s" (Tier: 6) }\n+6(4-7) to maximum Energy Shield\n10(6-13)% increased Energy Shield',
    "Energy Shield: 239 (augmented)\n--------\n",
  );
  const result = importItem(c, robe);
  expect(result).toMatchObject({
    status: "calculated",
    properties: { energyShield: { value: 239 } },
    free: { prefix: 1 },
    item: { affixes: [{ values: [25] }, { values: [10, 6] }] },
  });
  if (result.status !== "calculated") throw Error("import");
  const r = rulesFor(c, result.item.baseId);
  const next = action(r, result.item, {
    id: currency("CurrencyArmourQuality"),
    quality: 20,
  });
  if (next.status !== "applied") throw Error("quality");
  expect(calculateItem(r, next.item)).toMatchObject({
    properties: { energyShield: { value: 287 } },
  });
  expect(result.item.quality).toBe(0);
});

test("ring implicit and all-element roll contribute once per resistance, catalyst uses raw rolls", () => {
  const ring = copy(
    "Ruby Ring",
    "+25% to Fire Resistance (implicit)\n--------\n+8% to Fire Resistance\n+4% to all Elemental Resistances\n+5% to Chaos Resistance",
  );
  const result = importItem(c, ring);
  expect(result).toMatchObject({
    status: "calculated",
    free: { suffix: 0 },
    totals: {
      fire: 37,
      cold: 4,
      lightning: 4,
      chaos: 5,
      elementalResistance: 45,
      resistance: 50,
    },
  });
  if (result.status !== "calculated") throw Error("import");
  expect(
    manual("Ruby Ring", {
      ...result.item,
      quality: 20,
      catalyst: currency("CurrencyJewelleryQualityFire"),
    }),
  ).toMatchObject({ totals: { fire: 43, resistance: 56 } });
  expect(manual("Ruby Ring")).toMatchObject({
    status: "unknown",
    issues: [{ field: "implicitValues.RingImplicitFireResistance1" }],
  });
});
test("alternate bases must be disambiguated and the chosen implicit counts twice", () => {
  const text = copy(
    "Two-Stone Ring",
    "+13% to Fire and Cold Resistances (implicit)",
  );
  const result = importItem(c, text);
  expect(result).toMatchObject({
    status: "unknown",
    issues: [{ field: "baseId" }],
  });
  expect(importItem(c, text, base("Two-Stone Ring"))).toMatchObject({
    status: "calculated",
    totals: { fire: 13, cold: 13, resistance: 26 },
  });
});

test("a hidden prefix, an unknown suffix and empty slots are different states", () => {
  const result = importItem(
    c,
    copy(
      "Crude Bow",
      "{ Desecrated Prefix Modifier }\nUnrevealed Prefix\n{ Suffix Modifier }\nUnrecognised modifier",
    ),
  );
  expect(result).toMatchObject({
    status: "unknown",
    draft: { hidden: { side: "prefix" }, affixes: [] },
    free: { prefix: 2, suffix: 2 },
    issues: [{ field: "hidden.minimum" }, { field: "blocks[1]" }],
  });
  expect(result).not.toHaveProperty("item");
  expect(result.blocks[1].tier).toBeUndefined();
  expect(
    importItem(
      c,
      copy(
        "Vile Robe",
        "25% increased Energy Shield\n+15 to maximum Energy Shield",
      ),
    ),
  ).toMatchObject({ status: "unknown" });
});
test("a mismatch cannot become the starting point of a craft", () => {
  expect(importItem(c, bow.replace("Tier: 8", "Tier: 1"))).toMatchObject({
    status: "unknown",
    issues: [{ field: "blocks[2].tier" }],
  });
  const result = importItem(c, bow.replace("40-76", "50-88"));
  expect(result).toMatchObject({
    status: "unknown",
    issues: [{ field: "physical", reason: expect.stringContaining("50,88") }],
  });
  expect(result).not.toHaveProperty("item");
  expect(importItem(c, bow.replace("42(40-49)", "42(41-50)"))).toMatchObject({
    status: "unknown",
    issues: [{ field: "blocks[2]" }],
  });
  expect(importItem(c, bow.replace("5.00%", "5.55%"))).toMatchObject({
    status: "unknown",
    issues: [{ field: "critChance" }],
  });
});

test("a corrupt implicit can be rolled, validated or left unknown", () => {
  const modId = "CorruptionLocalIncreasedEnergyShieldPercent1";
  const values = { corrupted: true, corruption: modId };
  expect(manual("Vile Robe", values)).toMatchObject({
    status: "unknown",
    issues: [{ field: "corruptionValues" }],
  });
  expect(
    manual("Vile Robe", { ...values, corruptionValues: [100] }),
  ).toMatchObject({ status: "blocked" });
  expect(
    importItem(
      c,
      copy(
        "Vile Robe",
        "20% increased Energy Shield (implicit)\n--------\nCorrupted",
      ),
    ),
  ).toMatchObject({
    status: "calculated",
    item: { ...values, corruptionValues: [20] },
    properties: { energyShield: { value: 205 } },
  });
});

test("the two tooltip-core reference cases also work with the bundled RePoE data", () => {
  expect(
    manual("Siege Crossbow", {
      quality: 23,
      sockets: 2,
      augments: Array(2).fill(rune + "RuneEnhancePerfect"),
      affixes: [
        { modId: "LocalAddedPhysicalDamageTwoHand8", values: [41, 67] },
        { modId: "LocalIncreasedPhysicalDamagePercent5", values: [116] },
      ],
    }),
  ).toMatchObject({ properties: { physical: { min: 205, max: 570 } } });
  expect(
    manual("Ultimate Life Flask", {
      rarity: "Magic",
      quality: 20,
      affixes: [{ modId: "FlaskExtraLifeCostsMana5_", values: [96, 15] }],
    }),
  ).toMatchObject({
    properties: {
      flask: { recovery: { value: 2164 }, duration: { value: 3 } },
    },
  });
});
test("other classes use their own properties and never borrow a weapon's DPS", () => {
  expect(
    manual("Rattling Sceptre", {
      affixes: [{ modId: "LocalIncreasedSpiritPercent1", values: [23] }],
    }),
  ).toMatchObject({ properties: { spirit: { value: 123 } }, dps: undefined });
  expect(manual("Hardwood Targe")).toMatchObject({
    properties: {
      armour: { value: 10 },
      evasion: { value: 7 },
      block: { value: 25 },
    },
  });
  expect(manual("Ice Nova", { rarity: "Normal", sockets: 3 })).toMatchObject({
    status: "calculated",
    free: { prefix: 0, suffix: 0, sockets: 3 },
    dps: undefined,
  });
  expect(
    importItem(
      c,
      "Item Class: Skill Gems\nRarity: Gem\nIce Nova\n--------\nLevel: 14\n--------\nSockets: S S S\n--------\nQuality: +10%",
    ),
  ).toMatchObject({
    status: "calculated",
    item: { gemLevel: 14, ilvl: null, sockets: 3, quality: 10 },
    properties: { requirements: null, gemLevel: 14 },
  });
  expect(manual("Crude Bow", { ilvl: null, gemLevel: 14 })).toMatchObject({
    status: "blocked",
  });
  expect(
    manual("Crude Bow", { affixes: [{ modId: "LocalAddedPhysicalDamage1" }] }),
  ).toMatchObject({
    status: "unknown",
    issues: [{ field: "affixes[0].values" }],
  });
});

test("the imported permyriad roll retains catalog units and a missing tier stays absent", () => {
  const result = importItem(
    c,
    copy(
      "Iron Ring",
      '{ Suffix Modifier "of the Locust" }\nLeech 6.4(6-6.9)% of Physical Attack Damage as Life',
    ),
  );
  expect(result).toMatchObject({
    status: "calculated",
    item: { affixes: [{ modId: "LifeLeech2", values: [640] }] },
  });
  expect(result.blocks[0].tier).toBeUndefined();
});

test("all supported bases compute from known intrinsic rolls without a class whitelist", () => {
  const classes = new Set<string>();
  for (const baseId of Object.keys(c.applicability)) {
    const r = rulesFor(c, baseId);
    if (r.support) continue;
    classes.add(r.cls);
    const implicitValues = Object.fromEntries(
      r.b.implicits.map((m) => [m.modId, m.stats.map((s) => s.min)]),
    );
    const item = itemState.parse({
      baseId,
      ilvl: 82,
      rarity: "Normal",
      implicitValues,
    });
    const result = calculateItem(r, item);
    expect(result.status, baseId).toBe("calculated");
    if (result.status === "calculated" && r.b.base.properties.attack_time)
      expect(Number.isFinite(result.dps?.dps), baseId).toBe(true);
  }
  expect(classes.size).toBeGreaterThan(40);
}, 15000);

test("simultaneous Crafted and Fractured flags are preserved on import", () => {
  const amu = copy(
    "Amber Amulet",
    '+12 to Strength (implicit)\n--------\n{ Crafted Prefix Modifier }\n+20% to Maximum Quality (crafted) (fractured)',
  );
  const res = importItem(c, amu);
  expect(res).toMatchObject({
    status: "calculated",
    item: {
      affixes: [
        {
          modId: "EssenceBreach",
          via: currency("CurrencyCorruptedEssenceBreach"),
          crafted: true,
          fractured: true,
        },
      ],
    },
  });
  // A Crafted modifier whose text matches a normal roll without a unique consumable source
  // keeps crafted: true and asks for source clarification rather than passing as a free natural mod.
  const unknownCrafted = copy(
    "Rawhide Boots",
    '{ Crafted Prefix Modifier }\n+10(10-19) to maximum Life (crafted)',
  );
  const resUnk = importItem(c, unknownCrafted);
  expect(resUnk).toMatchObject({
    status: "unknown",
    draft: {
      affixes: [
        {
          modId: "IncreasedLife1",
          crafted: true,
          unknownSource: true,
        },
      ],
    },
  });
});

test("catalysed rings unscale displayed rolls and Twice Corrupted is parsed on import", () => {
  const catRing = [
    "Item Class: Rings",
    "Rarity: Rare",
    "Solar Band",
    "Gold Ring",
    "--------",
    "Quality (Fire Modifiers): +20% (augmented)",
    "--------",
    "Item Level: 82",
    "--------",
    "{ Implicit Modifier — Rarity }",
    "10(6-15)% increased Rarity of Items found (implicit)",
    "--------",
    '{ Suffix Modifier "of Magma" (Tier: 2) — Elemental, Fire, Resistance }',
    "+45(36-40)% to Fire Resistance",
  ].join("\n");
  const res = importItem(c, catRing);
  expect(res).toMatchObject({
    status: "calculated",
    item: {
      catalyst: currency("CurrencyJewelleryQualityFire"),
      quality: 20,
      affixes: [{ modId: "FireResist7", values: [38] }],
    },
  });

  const twiceCorrupt = [
    "Item Class: Boots",
    "Rarity: Rare",
    "Viper Greaves",
    "Rawhide Boots",
    "--------",
    "Item Level: 82",
    "--------",
    '{ Suffix Modifier "of Magma" (Tier: 2) — Elemental, Fire, Resistance }',
    "+38(36-40)% to Fire Resistance",
    "--------",
    "Twice Corrupted",
  ].join("\n");
  const res2 = importItem(c, twiceCorrupt);
  expect(res2).toMatchObject({
    status: "calculated",
    item: {
      corrupted: true,
      doubleCorrupted: true,
    },
  });
});
