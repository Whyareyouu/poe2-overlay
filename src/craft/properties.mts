import {
  itemProperties,
  type TooltipItem,
  type TooltipMod,
} from "@poe2-toolkit/tooltip-core";
import { damageDps } from "../item.ts";
import { plainText, textKey, statNumber } from "../item-text.mts";
import { sumParts } from "../totals.ts";
import {
  type Rules,
  type ItemState,
  remainingSlots,
  stateIssue,
} from "./rules.mts";

export type Clarification = {
  field: string;
  reason: string;
  candidates?: string[];
};

function tooltipBase(r: Rules): TooltipItem {
  const { properties: p, requirements: req, drop_level } = r.b.base;
  // The snapshot has fixed base defences. Never derive them from an already scaled tooltip.
  const value = (key: string) => {
    const field = p[key];
    if (typeof field === "number") return field;
    if (
      field &&
      typeof field === "object" &&
      !Array.isArray(field) &&
      typeof field.min === "number" &&
      field.min === field.max
    )
      return field.min;
    return 0;
  };
  return {
    rarity: "normal",
    flavourText: null,
    dropLevel: req?.level ?? drop_level,
    req: {
      str: req?.strength ?? 0,
      dex: req?.dexterity ?? 0,
      int: req?.intelligence ?? 0,
    },
    armour: r.armour
      ? {
          armour: value("armour"),
          evasion: value("evasion"),
          energyShield: value("energy_shield"),
          block: value("block"),
          ward: value("ward"),
        }
      : null,
    weapon: value("attack_time")
      ? {
          damageMin: value("physical_damage_min"),
          damageMax: value("physical_damage_max"),
          critical: value("critical_strike_chance"),
          attackTime: value("attack_time"),
          reloadTime: value("reload_time"),
        }
      : null,
    spirit: r.cls === "Sceptre" ? 100 : value("spirit"),
    flask: value("charges_max")
      ? {
          kind:
            r.cls === "LifeFlask"
              ? "life"
              : r.cls === "ManaFlask"
                ? "mana"
                : "charm",
          recovery: value("life_per_use") || value("mana_per_use"),
          duration: value("duration"),
          chargesUsed: value("charges_per_use"),
          chargesMax: value("charges_max"),
          buff: null,
        }
      : null,
  };
}

export const effectKey = (text: string) =>
  textKey(plainText(text)).replaceAll("—", "-");

export function rawValue(stat: string, value: number) {
  return stat === "local_critical_strike_chance" || stat.endsWith("_permyriad")
    ? Math.round(value * 100)
    : value;
}

// RePoE stores stat IDs and rendered lines separately. The PoE2DB row for
// this base selects which of the augment's effects applies.
function augmentStats(r: Rules, id: string) {
  const line = r.augmentLines.get(id);
  if (!line) return;
  const effects = Object.values(r.c.data.augments[id].categories).filter(
    (x) => effectKey(x.stat_text?.join("\n") ?? "") === effectKey(line),
  );
  if (effects.length !== 1 || !effects[0].stats?.length) return;
  const { stats, stat_text } = effects[0];
  const numbers =
    plainText(stat_text!.join("\n")).match(statNumber)?.map(Number) ?? [];
  if (numbers.length !== stats.length) return;
  return stats.map(({ id: stat }, i) => ({
    stat,
    value: rawValue(stat, numbers[i]),
  }));
}

const parts = new Map<string, string[]>([
  ["base_maximum_life", ["life"]],
  ["base_maximum_mana", ["mana"]],
  ["base_movement_velocity_+%", ["movement"]],
  ["base_spirit", ["spirit"]],
  ["additional_all_attributes", ["strength", "dexterity", "intelligence"]],
  ["base_resist_all_elements_%", ["fire", "cold", "lightning"]],
]);
for (const name of ["strength", "dexterity", "intelligence"]) {
  parts.set("additional_" + name, [name]);
  for (const other of ["strength", "dexterity", "intelligence"])
    if (name !== other)
      parts.set("additional_" + name + "_and_" + other, [name, other]);
}
for (const name of ["fire", "cold", "lightning", "chaos"]) {
  parts.set("base_" + name + "_damage_resistance_%", [name]);
  for (const other of ["fire", "cold", "lightning", "chaos"])
    if (name !== other)
      parts.set(name + "_and_" + other + "_damage_resistance_%", [name, other]);
}
export function availableTotals(ids: Iterable<string>) {
  const keys = new Set(Array.from(ids).flatMap((id) => parts.get(id) ?? []));
  if (["strength", "dexterity", "intelligence"].some((key) => keys.has(key)))
    keys.add("attributes");
  if (["fire", "cold", "lightning"].some((key) => keys.has(key)))
    keys.add("elementalResistance");
  if (keys.has("elementalResistance") || keys.has("chaos"))
    keys.add("resistance");
  return keys;
}
function combined(stats: Record<string, number>): Record<string, number> {
  const sums = sumParts(
    Object.entries(stats).map(([id, min]) => ({ parts: parts.get(id), min })),
  );
  const total = (...keys: string[]) =>
    keys.reduce((s, k) => s + (sums.get(k) ?? 0), 0);
  const elements = total("fire", "cold", "lightning");
  return {
    ...Object.fromEntries(sums),
    attributes: total("strength", "dexterity", "intelligence"),
    elementalResistance: elements,
    resistance: elements + total("chaos"),
  };
}

export function calculateItem(r: Rules, item: ItemState) {
  const issue = stateIssue(r, item);
  if (issue)
    return { ...issue, issues: [{ field: "item", reason: issue.reason }] };
  const free = remainingSlots(r, item);
  const issues: Clarification[] = [];
  const mods: Record<string, TooltipMod> = {};
  const stats: Record<string, number> = {};
  function add(stat: string, value: number) {
    stats[stat] = (stats[stat] ?? 0) + value;
  }
  const catalyst =
    item.catalyst &&
    r.c.data.base_items[item.catalyst].tags
      .find((t) => t.endsWith("_catalyst") && t !== "jewel_catalyst")
      ?.replace(/_catalyst$/, "");
  const catQual = r.dualQuality ? (item.catalystQuality ?? 0) : item.quality;
  if (
    ((r.jewellery || r.jewel) && item.quality && !catalyst) ||
    (r.dualQuality && (item.catalystQuality ?? 0) > 0 && !catalyst)
  )
    issues.push({
      field: "catalyst",
      reason: "Уточните тип качества предмета.",
    });
  function roll(id: string, field: string, values?: number[]) {
    const m = r.mods[id];
    mods[id] = {
      name: m.name,
      level: m.required_level,
      generationType:
        m.generation_type === "prefix"
          ? "Prefix"
          : m.generation_type === "suffix"
            ? "Suffix"
            : m.generation_type,
      stats: [],
      rolls: m.stats.map(({ id: stat, min, max }) => ({ stat, min, max })),
    };
    if (!values && m.stats.some((s) => s.min !== s.max)) {
      issues.push({
        field,
        reason:
          "Укажите значения " +
          id +
          " по порядку характеристик " +
          m.stats.map((s) => s.min + "…" + s.max).join(", "),
      });
      return { id };
    }
    const enhance = catalyst && catQual > 0 && m.implicit_tags.includes(catalyst);
    const rolled = m.stats.map(({ id: stat, min }, i) => {
      const raw = values?.[i] ?? min;
      const value = enhance
        ? Math.trunc((raw * (100 + catQual)) / 100)
        : raw;
      add(stat, value);
      return value;
    });
    return { id, values: rolled };
  }
  const implicits = r.b.base.implicits.map((id) =>
    roll(id, "implicitValues." + id, item.implicitValues?.[id]),
  );
  const explicits = item.affixes.map((a, i) =>
    roll(a.modId, "affixes[" + i + "].values", a.values),
  );
  if (item.corruption)
    explicits.push(
      roll(item.corruption, "corruptionValues", item.corruptionValues),
    );
  if (item.secondCorruption)
    explicits.push(
      roll(
        item.secondCorruption,
        "secondCorruptionValues",
        item.secondCorruptionValues,
      ),
    );
  const augments = item.augments.map((id, i) => {
    const effect = augmentStats(r, id);
    if (!effect)
      issues.push({
        field: "augments[" + i + "]",
        reason: "Не подтверждены значения вставки " + id,
      });
    for (const { stat, value } of effect ?? []) add(stat, value);
    return {
      augment: {
        levelRequirement: r.c.data.augments[id].required_level ?? null,
        type: null,
        limit: null,
        stackSize: null,
        description: null,
        flavourText: null,
        socketBound: false,
        effects: [],
        bonded: [],
        effectStats: [{ slot: "", stats: effect ?? [] }],
      },
    };
  });
  if (issues.length) return { status: "unknown" as const, free, issues };
  const tooltip = itemProperties({
    item: tooltipBase(r),
    mods,
    implicits,
    explicits,
    augments,
    quality: item.quality,
  });
  // The snapshot does not contain level-dependent gem requirements.
  const properties = r.gem
    ? { ...tooltip, requirements: null, gemLevel: item.gemLevel }
    : tooltip;
  const dps = properties.attacksPerSecond
    ? damageDps(
        {
          attacksPerSecond: properties.attacksPerSecond.value,
          physicalDamage: properties.physical ? [properties.physical] : [],
          elementalDamage: properties.elemental,
        },
        properties.chaos ?? undefined,
      )
    : undefined;
  return {
    status: "calculated" as const,
    free,
    properties,
    dps,
    stats,
    totals: combined(stats),
    issues,
  };
}
