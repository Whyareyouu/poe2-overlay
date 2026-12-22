import { test, expect } from "vitest";
import {
  parse,
  parseDescription,
  tradeQuery,
  tradeURL,
  loosen,
  modifier,
} from "../src/item";
import { similar } from "../src/search";
import { editFilter } from "../src/totals";
import stats from "../data/trade-stats.json";
const wand = `Item Class: Wands
Rarity: Unique
Cursecarver
Acrid Wand
--------
Requirements:
Level: 50
--------
Sockets: S S
--------
Item Level: 80
--------
+1 to Level of all Spell Skills (rune)
--------
16(10-20)% increased Cast Speed
Lose 10 Life per enemy killed
--------
Ancient words.
--------
Corrupted`;
test("unique, rolls, negative and rune mods", () => {
  const p = parse(wand.replaceAll("\n", "\r\n"));
  expect(p.base).toBe("Acrid Wand");
  expect(p.filters.find((f) => f.tag === "rune")?.id).toBe(
    "rune.stat_124131830",
  );
  expect(p.filters.find((f) => f.roll)?.roll).toBe(60);
  const broad = loosen(p.filters, true);
  expect(broad.find((f) => f.label.startsWith("Lose"))?.min).toBe(-11);
  expect(broad.find((f) => f.id === "lvl")?.max).toBe(55);
  expect(broad.find((f) => f.id === "rune_sockets")?.min).toBe(2);
  const q = JSON.parse(
    new URL(tradeURL(broad, "Fresh League")).searchParams.get("q")!,
  ).query;
  expect(q.name).toBe("Cursecarver");
  expect(q.filters.misc_filters.filters.corrupted.option).toBe("true");
});
test("corrupted unique uses the displayed roll, not the original value in parentheses", () => {
  const { filters } = parse(`Item Class: Body Armours
Rarity: Unique
Bristleboar
Leather Vest
--------
Item Level: 79
--------
{ Unique Modifier }
51(50)% reduced Evasion Rating
{ Unique Modifier }
+41(40-60) to maximum Life
{ Unique Modifier }
Every Rage also grants 1.12(1) Life Regeneration per second
{ Unique Modifier }
Gain 6(5) Rage when Hit by an Enemy
{ Unique Modifier }
Gain 29(30) Rage when Critically Hit by an Enemy
{ Unique Modifier }
+16(15-20) to Maximum Rage
--------
Corrupted`);
  const mods = filters.filter((f) => f.tag === "explicit");
  expect(mods.map((f) => [f.id, f.min])).toEqual([
    ["explicit.stat_124859000", -51],
    ["explicit.stat_3299347043", 41],
    ["explicit.stat_990861711", 1.12],
    ["explicit.stat_3292710273", 6],
    ["explicit.stat_1466716929", 29],
    ["explicit.stat_1181501418", 16],
  ]);
  expect(mods.map((f) => f.roll)).toEqual([
    undefined,
    5,
    undefined,
    undefined,
    undefined,
    20,
  ]);
  expect(mods[3]).toMatchObject({
    label: "Gain 6 Rage when Hit by an Enemy",
    detail: "Gain 6(5) Rage when Hit by an Enemy",
  });
  expect(tradeQuery(mods).query.stats).toMatchObject([
    {
      filters: mods.map(({ id, min }) => ({ id, value: { min } })),
    },
  ]);
});
test("unscalable unique affinities can be selected independently in Trade", () => {
  const { filters } = parse(`Item Class: Jewels
Rarity: Unique
Pale Sovereign's Demand
Diamond
--------
Limited to: 1
--------
Item Level: 82
--------
{ Unique Modifier }
Grants Lesser Assault Affinity(...) — Unscalable Value
{ Unique Modifier }
Grants Moderate Gelid Affinity(...) — Unscalable Value
--------
Her endeavours to halt the Waking Decay demanded blood,
and the nations fell over themselves to answer her call.
Each offering was a new thread to unravel the Flaw of Flesh,
though treading new ground does result in some failures...
--------
Place into an allocated Jewel Socket on the Passive Skill Tree. Right click to remove from the Socket.`);
  let rows = similar(filters, false);
  const ids = ["explicit.stat_1867001943|15", "explicit.stat_3850797892|6"];
  expect(rows.filter((f) => f.group === "stat").map((f) => f.label)).toEqual([
    "Grants Lesser Assault Affinity",
    "Grants Moderate Gelid Affinity",
  ]);
  const toggle = (id: string, enabled: boolean) => {
    rows = editFilter(
      rows,
      rows.findIndex((f) => f.id === id),
      { enabled },
    );
  };
  const query = () =>
    JSON.parse(new URL(tradeURL(rows, "Standard")).searchParams.get("q")!).query
      .stats[0].filters;
  expect(query()).toEqual([]);
  for (const id of ids) toggle(id, true);
  expect(query()).toEqual(
    ids.map((id) => ({ id, value: {}, disabled: false })),
  );
  toggle(ids[0], false);
  expect(query()).toEqual([{ id: ids[1], value: {}, disabled: false }]);
});
test("explicit Trade templates survive advanced copy annotations on unique items", () => {
  const missed = stats.filter(({ id, text }) => {
    if (!id.startsWith("explicit.")) return false;
    const line =
      text.replaceAll("#", "13(12)") +
      (id.includes("|") ? "(...) — Unscalable Value" : "");
    const { filters } = parse(`Item Class: Rings
Rarity: Unique
Test Ring
Gold Ring
--------
Item Level: 80
--------
{ Unique Modifier }
${line}`);
    return !filters.some((f) => f.alternatives?.includes(id));
  });
  expect(missed).toEqual([]);
});
test("fixed conditions are not averaged into rolls or confused with different thresholds", () => {
  expect(
    modifier("4(3-6)% increased Attack Speed per 10 Dexterity", "explicit"),
  ).toMatchObject({ id: "explicit.stat_889691035", min: 4 });
  expect(
    modifier("4% increased Attack Speed per 20 Dexterity", "explicit"),
  ).toMatchObject({ id: "explicit.stat_720908147", min: 4 });
  expect(
    modifier("4% increased Attack Speed per 27 Dexterity", "explicit").id,
  ).toBe("");
  expect(modifier("8% reduced Charm Charges used", "explicit")).toMatchObject({
    id: "explicit.stat_1570770415",
    min: 8,
  });
});
test("a multiline unique option stays within its modifier block", () => {
  const first = "Passives in Radius of Ritual Cadence(...) can be Allocated";
  const second = "without being connected to your tree";
  const jewel = `Item Class: Jewels
Rarity: Unique
From Nothing
Diamond
--------
Item Level: 82
--------
{ Unique Modifier }
${first}
${second}
{ Unique Modifier }
+15 to maximum Life`;
  const { parsed, blocks } = parseDescription(jewel);
  expect(blocks.map((b) => b.lines)).toEqual([
    [first, second],
    ["+15 to maximum Life"],
  ]);
  expect(
    parsed.filters.filter((f) => f.tag === "explicit").map((f) => f.id),
  ).toEqual(["explicit.stat_2422708892|11230", "explicit.stat_3299347043"]);
  const split = parse(jewel.replace(second, "{ Unique Modifier }\n" + second));
  expect(split.filters.some((f) => f.id.includes("|11230"))).toBe(false);
});
test("rare weapon DPS and user filter selection", () => {
  const p = parse(`Item Class: Bows
Rarity: Rare
Dream Needle
Dualstring Bow
--------
Physical Damage: 10-30
Elemental Damage: 1-3, 10-20
Attacks per Second: 2
--------
Item Level: 80
--------
+45 to maximum Life`);
  expect(p.filters.find((f) => f.id === "dps")?.min).toBe(74);
  const f = p.filters.find((f) => f.id === "explicit.stat_3299347043")!;
  expect(f.enabled).toBe(true);
  f.enabled = false;
  expect(tradeURL(p.filters, "Standard")).not.toContain("3299347043");
});
test("magic item uses its actual base and implicit stat", () => {
  const p = parse(
    "Item Class: Wands\nRarity: Magic\nFine Acrid Wand of Ice\n--------\nItem Level: 80\n--------\n+12 to maximum Life (implicit)",
  );
  expect(p.base).toBe("Acrid Wand");
  expect(p.filters.find((f) => f.tag === "implicit")?.id).toBe(
    "implicit.stat_3299347043",
  );
});
test("stack and map", () => {
  expect(
    parse(
      "Item Class: Stackable Currency\nRarity: Currency\nExalted Orb\n--------\nStack Size: 7/20",
    ).count,
  ).toBe(7);
  expect(
    parse(
      "Item Class: Waystones\nRarity: Normal\nWaystone (Tier 11)\n--------\nWaystone Tier: 11",
    ).filters.find((f) => f.id === "map_tier")?.min,
  ).toBe(11);
});
test("charm slots, fractured, sanctified, tablet uses, priced and instant buyout status", () => {
  const belt = parse(`Item Class: Belts
Rarity: Rare
Storm Clasp
Fine Belt
--------
Item Level: 82
--------
Has 2 Charm Slots
+80 to maximum Life (fractured)
--------
Fractured Item
Sanctified`);
  const charm = belt.filters.find((f) => f.id === "sum:Has # Charm Slot");
  expect(charm).toMatchObject({ min: 2, enabled: true });
  expect(loosen(belt.filters, true).find((f) => f.id === charm?.id)?.min).toBe(
    2,
  );
  const q = tradeQuery(belt.filters, "securable").query;
  expect(q.status).toEqual({ option: "securable" });
  expect(q.filters).toMatchObject({
    misc_filters: {
      filters: {
        fractured_item: { option: "true" },
        sanctified: { option: "true" },
      },
    },
    trade_filters: {
      filters: {
        collapse: { option: "true" },
        sale_type: { option: "priced" },
      },
    },
  });
  expect(
    JSON.parse(
      new URL(
        tradeURL(belt.filters, "Standard", undefined, "securable"),
      ).searchParams.get("q")!,
    ).query.status,
  ).toEqual({ option: "securable" });
  const tablet = parse(`Item Class: Tablets
Rarity: Magic
Breach Precursor Tablet
--------
Uses Remaining: 7
--------
Item Level: 80
--------
7% increased Quantity of Items found in your Maps`);
  const uses = tablet.filters.find(
    (f) => f.id === "pseudo.pseudo_number_of_uses_remaining",
  );
  expect(uses).toMatchObject({ min: 7, enabled: true });
  expect(loosen(tablet.filters, true).find((f) => f.id === uses?.id)?.min).toBe(
    7,
  );
});
test("local, jewel, flask, charm and global Trade stat variants follow item class", () => {
  const thunderstep = parse(`Item Class: Boots
Rarity: Unique
Thunderstep
Studded Boots
--------
Evasion Rating: 202 (augmented)
--------
Requires: Level 28, 39 Dex
--------
Item Level: 82
--------
Grants Skill: Level 19 Thunderous Impact
--------
{ Unique Modifier — Speed }
17(15-25)% increased Movement Speed
{ Unique Modifier — Evasion }
98(80-100)% increased Evasion Rating
{ Unique Modifier — Attribute }
+15(10-15) to Dexterity
{ Unique Modifier — Elemental, Lightning, Resistance }
+34(30-50)% to Lightning Resistance
{ Unique Modifier }
Skills which leap into the air Trigger Thunderous Impact when you land — Unscalable Value`);
  expect(
    thunderstep.filters.find(
      (f) => f.label === "98% increased Evasion Rating",
    ),
  ).toMatchObject({
    id: "explicit.stat_124859000",
    min: 98,
    roll: 90,
  });

  const gloves = parse(`Item Class: Gloves
Rarity: Rare
Storm Grip
Velvet Gloves
--------
Armour: 40 (augmented)
Evasion Rating: 55 (augmented)
Energy Shield: 35 (augmented)
--------
Item Level: 80
--------
+20 to Armour
45% increased Armour
+25 to Evasion Rating
60% increased Evasion Rating
+15 to maximum Energy Shield
12% increased Attack Speed
+110 to Accuracy Rating
10% increased Block chance`);
  expect(
    Object.fromEntries(
      gloves.filters.filter((f) => f.tag === "explicit").map((f) => [f.label, f.id]),
    ),
  ).toEqual({
    "+20 to Armour": "explicit.stat_3484657501",
    "45% increased Armour": "explicit.stat_1062208444",
    "+25 to Evasion Rating": "explicit.stat_53045048",
    "60% increased Evasion Rating": "explicit.stat_124859000",
    "+15 to maximum Energy Shield": "explicit.stat_4052037485",
    "12% increased Attack Speed": "explicit.stat_681332047",
    "+110 to Accuracy Rating": "explicit.stat_803737631",
    "10% increased Block chance": "explicit.stat_4147897060",
  });

  const shield = parse(`Item Class: Shields
Rarity: Rare
Aegis Wall
Tower Shield
--------
Block Chance: 32% (augmented)
Armour: 240 (augmented)
--------
Item Level: 80
--------
30% increased Block chance
+40 to Armour (rune)`);
  expect(
    shield.filters
      .filter((f) => f.group === "stat" && f.tag !== "pseudo")
      .map((f) => [f.label, f.id]),
  ).toEqual([
    ["30% increased Block chance", "explicit.stat_2481353198"],
    ["+40 to Armour (rune)", "rune.stat_3484657501"],
  ]);

  const bow = parse(`Item Class: Bows
Rarity: Rare
Wind Song
Dualstring Bow
--------
Physical Damage: 50-100
Attacks per Second: 1.40
--------
Item Level: 80
--------
Culling Strike (implicit)
--------
14% increased Attack Speed
+180 to Accuracy Rating
10% increased Attack Speed (rune)`);
  expect(
    bow.filters
      .filter((f) => f.group === "stat" && f.tag !== "pseudo")
      .map((f) => [f.label, f.id]),
  ).toEqual([
    ["Culling Strike (implicit)", "implicit.stat_1574531783"],
    ["14% increased Attack Speed", "explicit.stat_210067635"],
    ["+180 to Accuracy Rating", "explicit.stat_691932474"],
    ["10% increased Attack Speed (rune)", "rune.stat_210067635"],
  ]);

  const ring = parse(`Item Class: Rings
Rarity: Rare
Dusk Band
Gold Ring
--------
Item Level: 80
--------
+30 to Armour
20% increased Armour
+40 to Evasion Rating
25% increased Evasion Rating
+25 to maximum Energy Shield
8% increased Attack Speed
+120 to Accuracy Rating
Recover 2% of maximum Mana on Kill
+1 Charm Slot (rune)`);
  expect(
    Object.fromEntries(
      ring.filters
        .filter((f) => f.group === "stat" && f.tag !== "pseudo")
        .map((f) => [f.label, f.id]),
    ),
  ).toEqual({
    "+30 to Armour": "explicit.stat_809229260",
    "20% increased Armour": "explicit.stat_2866361420",
    "+40 to Evasion Rating": "explicit.stat_2144192055",
    "25% increased Evasion Rating": "explicit.stat_2106365538",
    "+25 to maximum Energy Shield": "explicit.stat_3489782002",
    "8% increased Attack Speed": "explicit.stat_681332047",
    "+120 to Accuracy Rating": "explicit.stat_803737631",
    "Recover 2% of maximum Mana on Kill": "explicit.stat_1030153674",
    "+1 Charm Slot (rune)": "rune.stat_554899692",
  });

  const jewel = parse(`Item Class: Jewels
Rarity: Rare
Mind Shard
Sapphire
--------
Item Level: 80
--------
Recover 2% of maximum Mana on Kill`);
  expect(jewel.filters.find((f) => f.tag === "explicit")?.id).toBe(
    "explicit.stat_1604736568",
  );

  const flask = parse(`Item Class: Life Flasks
Rarity: Magic
Enduring Ultimate Life Flask
--------
Item Level: 80
--------
30% increased Duration`);
  expect(flask.filters.find((f) => f.tag === "explicit")?.id).toBe(
    "explicit.stat_1256719186",
  );

  const charm = parse(`Item Class: Charms
Rarity: Magic
Enduring Thawing Charm
--------
Item Level: 80
--------
25% increased Duration`);
  expect(charm.filters.find((f) => f.tag === "explicit")?.id).toBe(
    "explicit.stat_2541588185",
  );
});
