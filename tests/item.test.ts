import { test, expect } from "vitest";
import { parse, tradeURL, loosen } from "../src/item";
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
