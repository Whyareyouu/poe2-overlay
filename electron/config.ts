import { defaults, type Settings } from "../src/model";
export function validate(data: Settings) {
  for (const [k, v] of Object.entries(defaults))
    if (typeof data[k as keyof Settings] !== typeof v)
      throw Error("Неверные настройки");
  for (const [value, min, max] of [
    [data.scale, 0.65, 1.5],
    [data.opacity, 0.35, 1],
    [data.floor, 0, 1e12],
  ]) {
    if (!Number.isFinite(value) || value < min || value > max)
      throw Error("Значение вне допустимого диапазона");
  }
  if (
    !["Auto", "Exalted", "Chaos", "Divine"].includes(data.currency) ||
    !["available", "securable", "online"].includes(data.tradeStatus) ||
    data.league.length > 120 ||
    data.scan.length > 40 ||
    data.inventory.length > 40 ||
    data.item.length > 40 ||
    data.craft.length > 40
  )
    throw Error("Неверные параметры");
  return Object.fromEntries(
    Object.keys(defaults).map((k) => [k, data[k as keyof Settings]]),
  ) as Settings;
}
export const example = `Item Class: Wands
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
50% increased Spell Damage (rune)
+1 to Level of all Spell Skills (rune)
--------
Grants Skill: Level 18 Decompose
--------
38% more Spell Damage
16% increased Cast Speed
Lose 10 Life per enemy killed
49% increased Mana Regeneration Rate
+4 to Level of Elemental Weakness Skills
--------
The ink of an ancient curse.
--------
Corrupted`;
