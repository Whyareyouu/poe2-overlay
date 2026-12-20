import { existsSync } from "node:fs";
import { join } from "node:path";
import { classes, portrait } from "../src/dashboard/classes";
import { describe, it, expect } from "vitest";
import { parseHero, artwork } from "../src/dashboard/profile";
import { filterDeals, totals, csv, type Deal } from "../src/dashboard/ledger";
import { acts } from "../src/dashboard/routes";

describe("PoE 2 account data", () => {
  const character = {
    class: "Pathfinder",
    name: "Ranger",
    level: 87,
    league: "Standard",
    equipment: [
      {
        inventoryId: "Weapon",
        typeLine: "Dualstring Bow",
        explicitMods: ["test"],
        icon: "https://web.poecdn.com/image/test.png",
      },
      {
        inventoryId: "Ring",
        name: "Blood Coil",
        baseType: "Ruby Ring",
        icon: "file:///C:/test.png",
      },
    ],
  };
  it("maps both API envelopes and bare characters without inventing stats", () => {
    const hero = parseHero({ character });
    expect(hero).toEqual(parseHero(character));
    expect(hero.gear[0]).toMatchObject({
      name: "Dualstring Bow",
      slot: "Оружие",
      mods: ["test"],
      icon: character.equipment[0].icon,
    });
    expect(hero.gear[1].icon).toBeUndefined();
    expect(hero.stats).toEqual({});
    expect(artwork(hero.gear[1].base)).toContain("Ruby_Ring.webp");
    expect(artwork("../icon")).toBeUndefined();
  });
  it("rejects malformed or unavailable characters", () => {
    for (const item of [
      null,
      {},
      { character: null },
      { ...character, level: 0 },
      { ...character, name: "  " },
    ])
      expect(() => parseHero(item)).toThrow();
  });
});
describe("local trades", () => {
  const now = new Date(2026, 1, 1, 14, 30);
  const row: Deal = {
    id: "a",
    player: "Player",
    item: "Ring",
    base: "Ruby",
    unit: "Exalted Orb",
    value: 0.3,
    at: now.getTime(),
  };
  const rows = [
    row,
    {
      ...row,
      id: "b",
      value: -0.1,
      at: new Date(2026, 0, 31, 23, 59).getTime(),
    },
    { ...row, id: "c", unit: "Divine Orb", value: 3 },
  ];
  it("compares local calendar days and only sums the selected currency", () => {
    expect(filterDeals(rows, "", 0, 1, row.unit, now)).toEqual([row]);
    expect(filterDeals(rows, "pLaY", -1, 7, row.unit, now)).toEqual([rows[1]]);
    expect(totals(filterDeals(rows, "ruby", 0, 0, row.unit, now))).toEqual([
      0.3, 0.1, 0.2,
    ]);
  });
  it("quotes delimiters and neutralizes formula-like fields for CSV", () => {
    const data = csv([{ ...row, item: 'A;"B"', player: "=1+1" }]);
    expect(data).toContain('"A;""B"""');
    expect(data).toContain('"\'=1+1"');
  });
});
it("has a fast route for all six acts and keeps the entry and final zones", () => {
  expect(acts).toHaveLength(6);
  for (const steps of acts) {
    expect(steps.filter((s) => !s[4]).length).toBeGreaterThan(5);
    expect(steps[0][4] || steps.at(-1)?.[4]).toBeFalsy();
  }
});
it("uses the active ascendancy before the base class", () => {
  const hero = parseHero({
    class: "Witch",
    name: "Test",
    level: 92,
    ascendancy: "Blood Mage",
  });
  expect(portrait(hero)?.avatar).toBe("./classes/bloodmage.webp");
  expect(portrait({ class: "Маг крови" })?.background).toBe(
    "./classes/bloodmage-bg.webp",
  );
  expect(portrait({ class: "BloodMage" })?.avatar).toBe(
    "./classes/bloodmage.webp",
  );
  expect(portrait({ ...hero, ascendancy: "unknown" })?.avatar).toBe(
    "./classes/witch.webp",
  );
  expect(portrait({ class: "unknown" })).toBeUndefined();
});
it("bundles both images for every supported class and ascendancy", () => {
  for (const [en, ru] of classes) {
    const art = portrait({ class: en })!;
    expect(portrait({ class: ru })?.avatar).toBe(art.avatar);
    for (const asset of [art.avatar, art.background])
      expect(existsSync(join("public", asset)), asset).toBe(true);
  }
  expect(portrait({ class: "unlisted" })).toBeUndefined();
});
