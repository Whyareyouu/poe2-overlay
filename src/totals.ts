import stats from "../data/trade-stats.json" with { type: "json" };
import type { Filter } from "./item";

const elements = ["fire", "cold", "lightning"];
const attributes = ["strength", "dexterity", "intelligence"];
const resistances = [...elements, "chaos"];
const attackElements = ["physical", "fire", "cold", "lightning"];
const flatAttackIds = stats
  .filter(
    (s) =>
      /^(explicit|fractured|desecrated)\./.test(s.id) &&
      /^adds # to # (physical|fire|cold|lightning) damage to attacks$/i.test(
        s.text.replace(/\+#/g, "#"),
      ),
  )
  .map((s) => s.id);
const pseudo = new Map(
  stats.filter((s) => s.id.startsWith("pseudo.")).map((s) => [s.id, s.text]),
);

// Match complete templates only. Conditional bonuses and maximum resistances
// must not contribute to unconditional Trade totals.
export function partsFor(template: string): string[] | undefined {
  if (template === "#% to all elemental resistances") return elements;
  if (template === "# to all attributes") return attributes;
  if (template === "# to maximum life") return ["life"];
  if (template === "# to maximum mana") return ["mana"];
  if (template === "# to maximum energy shield") return ["energy_shield"];
  if (template === "#% increased maximum energy shield")
    return ["energy_shield_pct"];
  if (template === "#% increased movement speed") return ["movement"];
  const flatAttack = template.match(
    /^adds # to # (physical|fire|cold|lightning) damage to attacks$/,
  );
  if (flatAttack) return ["attack_" + flatAttack[1]];
  const res = template.match(/^#% to (.+) resistances?$/);
  if (res) {
    const parts = res[1].split(" and ");
    if (parts.every((part) => resistances.includes(part))) return parts;
  }
  if (template.startsWith("# to ")) {
    const parts = template.slice(5).split(" and ");
    if (parts.every((part) => attributes.includes(part))) return parts;
  }
}

export function sumParts(mods: Pick<Filter, "parts" | "min">[]) {
  const sums = new Map<string, number>();
  for (const f of mods) {
    for (const part of f.parts ?? []) {
      if (f.min != null) sums.set(part, (sums.get(part) ?? 0) + f.min);
    }
  }
  return sums;
}

export function totals(
  mods: Filter[],
  options: { localEs?: boolean } = {},
): Filter[] {
  const sums = sumParts(mods);
  const result: Filter[] = [];
  function tiersFor(sources: Filter[]) {
    return sources.flatMap((f) => f.tiers ?? []);
  }
  for (const variant of new Set(mods.map((f) => f.variant))) {
    if (!variant) continue;
    const sources = mods.filter((f) => f.variant === variant);
    const min = Number(
      sources.reduce((sum, f) => sum + (f.min ?? 0), 0).toFixed(3),
    );
    const sumIds = [...new Set(sources.flatMap((f) => f.alternatives ?? []))];
    result.push({
      group: "stat",
      tag: "pseudo",
      id: "sum:" + variant,
      sumIds,
      template: sources[0].template,
      parts: sources[0].parts,
      min,
      tiers: tiersFor(sources),
      roll: sources.length === 1 ? sources[0].roll : undefined,
      label: "Σ " + variant.replace("#", String(min)),
      enabled: true,
    });
  }
  const flatAttackSources = mods.filter(
    (f) =>
      isAffix(f.tag) &&
      f.min != null &&
      f.min > 0 &&
      f.parts?.some((p) => p.startsWith("attack_")),
  );
  if (flatAttackSources.length >= 2 && flatAttackIds.length) {
    const min = Number(
      flatAttackSources.reduce((sum, f) => sum + f.min!, 0).toFixed(2),
    );
    result.push({
      group: "stat",
      tag: "pseudo",
      id: "sum:flat_attack_damage",
      sumIds: flatAttackIds,
      weightedSum: true,
      template: "adds # to # attack damage",
      parts: attackElements.map((e) => "attack_" + e),
      min,
      tiers: tiersFor(flatAttackSources),
      label: `Σ +${min} к урону атак`,
      enabled: false,
    });
  }
  function total(key: string, parts: string[], idOverride?: string) {
    const id =
      idOverride ??
      (key === "movement"
        ? "pseudo.pseudo_increased_movement_speed"
        : "pseudo.pseudo_total_" + key);
    const template = pseudo.get(id);
    const min = parts.reduce((sum, part) => sum + (sums.get(part) ?? 0), 0);
    if (!template || !min) return;
    const label = template.replace(/\+?#/, String(min));
    result.push({
      group: "stat",
      tag: "pseudo",
      id,
      label,
      min,
      parts,
      tiers: tiersFor(
        mods.filter((f) => f.parts?.some((part) => parts.includes(part))),
      ),
      enabled: false,
    });
  }
  for (const part of attributes) total(part, [part]);
  total("attributes", attributes);
  for (const part of resistances) total(part + "_resistance", [part]);
  total("elemental_resistance", elements);
  if (sums.has("chaos") && elements.some((k) => sums.has(k)))
    total("resistance", resistances);
  total("life", ["life"]);
  total("mana", ["mana"]);
  if (!options.localEs) {
    total("energy_shield", ["energy_shield"]);
    total(
      "energy_shield_pct",
      ["energy_shield_pct"],
      "pseudo.pseudo_increased_energy_shield",
    );
  }
  total("movement", ["movement"]);
  return result;
}

export function isAffix(tag?: string) {
  return (
    !!tag && ["explicit", "crafted", "fractured", "desecrated"].includes(tag)
  );
}

export function modCounts(
  mods: Filter[],
  rarity: string,
  text: string,
): Filter[] {
  if (rarity !== "Rare" && rarity !== "Magic") return [];
  const affixes = mods.filter((f) => isAffix(f.tag));
  const headers = text.match(/^\{[^}\n]*(?:Prefix|Suffix) Modifier[^}\n]*\}/gm);
  const result: Filter[] = [];
  function count(kind: string, min: number, approximate: boolean) {
    const id = "pseudo.pseudo_number_of_" + kind + "_mods";
    const template = pseudo.get(id);
    if (!template || !min) return;
    const label =
      (approximate ? "≈ " : "") + template.replace("#", String(min));
    result.push({
      id,
      group: "stat",
      tag: "pseudo",
      label,
      min,
      enabled: false,
    });
  }
  // A hybrid affix can occupy multiple lines in a normal Ctrl+C copy.
  const limit = rarity === "Magic" ? 2 : 6;
  count("affix", headers?.length ?? Math.min(limit, affixes.length), !headers);
  count(
    "crafted",
    headers?.filter((h) => /crafted/i.test(h)).length ??
      affixes.filter((f) => f.tag === "crafted").length,
    !headers,
  );
  return result;
}

export function overlaps(a: Filter, b: Filter) {
  if (
    (a.id === "category" && b.id === "type") ||
    (a.id === "type" && b.id === "category")
  )
    return true;
  return (
    (a.tag === "pseudo" || b.tag === "pseudo") &&
    !!a.parts?.some((part) => b.parts?.includes(part))
  );
}

export function editFilter(
  rows: Filter[],
  index: number,
  patch: Partial<Filter>,
) {
  const changed = { ...rows[index], ...patch };
  return rows.map((f, i) => {
    if (i === index) return changed;
    if (changed.enabled && f.enabled && overlaps(f, changed))
      return { ...f, enabled: false };
    return f;
  });
}
