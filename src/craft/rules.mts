import { z } from "zod";
import {
  type Catalog,
  forBase,
  rarities,
  specialObservations,
} from "./catalog.mts";
import { plainText } from "../item-text.mts";
import type { Mod } from "./schema.mts";

export const rulesPatch = "1.0.0.5.3";
const key = z
  .string()
  .min(1)
  .refine((k) => !Object.hasOwn(Object.prototype, k));
const side = z.enum(["prefix", "suffix"]);
const affix = z.strictObject({
  modId: key,
  // Guaranteed affixes can share an ID with a natural roll.
  via: key.optional(),
  desecrated: z.boolean().optional(),
  fractured: z.boolean().optional(),
  values: z.array(z.int()).optional(),
});
export const itemState = z.strictObject({
  baseId: key,
  // A copied skill gem can show its skill level without any Item Level.
  ilvl: z.int().min(1).max(100).nullable(),
  gemLevel: z.int().positive().optional(),
  rarity: z.enum(rarities),
  affixes: z.array(affix).default([]),
  hidden: z
    .strictObject({
      side,
      minimum: z.int().nonnegative(),
      lich: key.optional(),
      options: z
        .array(key)
        .length(3)
        .refine((xs) => new Set(xs).size === 3)
        .optional(),
      reroll: z.boolean().optional(),
    })
    .optional(),
  corrupted: z.boolean().optional(),
  corruption: key.optional(),
  corruptionValues: z.array(z.int()).optional(),
  doubleCorrupted: z.boolean().optional(),
  mirrored: z.boolean().optional(),
  sanctified: z.boolean().optional(),
  unidentified: z.boolean().optional(),
  quality: z.int().nonnegative().default(0),
  catalyst: key.optional(),
  sockets: z.int().nonnegative().default(0),
  augments: z.array(key).default([]),
  implicitValues: z.record(key, z.array(z.int())).optional(),
  rareTablets: z.boolean().optional(),
  chanceEligible: z.boolean().optional(),
});
export const targetMod = z.strictObject({ modId: key, via: key.optional() });
export type ItemState = z.infer<typeof itemState>;
export type Affix = z.infer<typeof affix>;
export type Target = z.infer<typeof targetMod>;
export type Side = z.infer<typeof side>;
export type Problem = { status: "blocked" | "unknown"; reason: string };
export const blocked = (reason: string): Problem => ({
  status: "blocked",
  reason,
});
export const unknown = (reason: string): Problem => ({
  status: "unknown",
  reason,
});
export const currency = (key: string) => "Metadata/Items/Currency/" + key;
export type Rules = ReturnType<typeof rulesFor>;

function matches(tags: string[], weights: Mod["spawn_weights"]) {
  return weights.find((w) => tags.includes(w.tag))?.weight;
}
function normalized(s: string) {
  return plainText(s).replaceAll("—", "-").split("\n").sort().join("\n");
}

function classRules(cls: string, tags: string[]) {
  const armour = tags.includes("armour"),
    martial = tags.includes("weapon");
  const caster = ["Staff", "Wand", "Sceptre"].includes(cls);
  const jewellery = ["Ring", "Belt", "Amulet"].includes(cls);
  const equipment =
    armour || martial || caster || jewellery || cls === "Quiver";
  const jewel = cls === "Jewel",
    gem = cls === "Active Skill Gem",
    tablet = cls === "TowerAugmentation";
  const magicOnly = tags.includes("flask") || cls === "Relic";
  const hasAffixRules =
    equipment ||
    magicOnly ||
    tablet ||
    jewel ||
    ["Map", "ExpeditionLogbook", "UltimatumKey", "AssassinCoin"].includes(cls);
  return {
    armour,
    martial,
    caster,
    jewellery,
    equipment,
    jewel,
    gem,
    tablet,
    magicOnly,
    hasAffixRules,
  };
}

export function baseIssue(c: Catalog, baseId: string) {
  const base = c.data.base_items[baseId];
  const { classId: cls, pool } = c.applicability[baseId];
  const { gem, hasAffixRules } = classRules(cls, base.tags);
  if (
    base.release_state !== "released" ||
    cls === "HiddenItem" ||
    !base.name ||
    base.name.includes("[DNT]")
  )
    return unknown("Для этой базы не подтверждён обычный крафт.");
  if (!gem && (!(pool.mods.prefix || pool.mods.suffix) || !hasAffixRules))
    return unknown("Правила класса не подтверждены.");
}

// Compile once per base. Page-wide observations alone cannot override its tag exclusions.
export function rulesFor(c: Catalog, baseId: string) {
  const b = forBase(c, baseId);
  const { tags } = b.base,
    { mods } = c.data,
    cls = b.classId;
  const {
    armour,
    martial,
    caster,
    jewellery,
    equipment,
    jewel,
    gem,
    tablet,
    magicOnly,
  } = classRules(cls, tags);
  const normal = new Set(b.normal.map((x) => x.modId));
  const corrupted = new Set(
    Object.values(b.otherPools.corrupted ?? {}).flatMap(Object.keys),
  );
  const desecrated = new Set<string>(),
    augments = new Set<string>(),
    unresolved = new Set<string>();
  const guaranteed = new Map<string, { upgrade: boolean; mods: string[] }>();
  const other = new Set<string>();
  const augmentLines = new Map<string, string>();
  for (const row of specialObservations(c, baseId)) {
    const { mechanic, consumableId, modId } = row;
    if (mechanic === "socketable" && consumableId) {
      augments.add(consumableId);
      const line = row.observation.text;
      const previous = augmentLines.get(consumableId);
      augmentLines.set(
        consumableId,
        previous === undefined || previous === line ? line : "",
      );
    } else if (mechanic === "desecrated") {
      const ids = modId
        ? [modId]
        : (row.modCandidates ?? []).filter(
            (id) =>
              normalized(mods[id].text ?? "") ===
              normalized(row.observation.text),
          );
      if (ids.length === 1 && matches(tags, mods[ids[0]].spawn_weights))
        desecrated.add(ids[0]);
      else if (!modId) unresolved.add(mechanic);
    } else if (["essence", "perfect_essence", "liquid"].includes(mechanic)) {
      if (!consumableId || !modId) {
        unresolved.add(mechanic);
        continue;
      }
      const rule = guaranteed.get(consumableId) ?? {
        upgrade: mechanic === "essence",
        mods: [] as string[],
      };
      rule.mods.push(modId);
      guaranteed.set(consumableId, rule);
    } else if (modId && mechanic !== "corrupted") other.add(modId);
  }
  // An essence table can contain every defence/attribute variant for the class.
  // Fixed, essence-only rolls have no natural spawn weight.
  for (const [id, rule] of guaranteed) {
    if (rule.upgrade) {
      rule.mods = rule.mods.filter(
        (mid) =>
          normal.has(mid) || !mods[mid].spawn_weights.some((w) => w.weight),
      );
      if (!rule.mods.length) guaranteed.delete(id);
    }
  }
  const bone = armour
    ? "Armour"
    : jewellery
      ? "Jewellery"
      : jewel
        ? "Jewel"
        : cls === "Map"
          ? "Waystone"
          : equipment
            ? "Weapon"
            : undefined;
  const support =
    c.data.manifest.patch !== rulesPatch
      ? unknown("Правила не проверены для этой версии каталога.")
      : baseIssue(c, baseId);
  return {
    c,
    b,
    mods,
    cls,
    armour,
    martial,
    caster,
    jewellery,
    equipment,
    jewel,
    gem,
    tablet,
    magicOnly,
    normal,
    corrupted,
    desecrated,
    augments,
    augmentLines,
    guaranteed,
    unresolved,
    other,
    bone,
    support,
  };
}

export function rareIssue(r: Rules, item: ItemState) {
  if (r.magicOnly || r.gem) return blocked("У класса нет редкой версии.");
  if (r.tablet && item.rareTablets === false)
    return blocked("Не открыт доступ к редким табличкам на Атласе.");
  if (r.tablet && !item.rareTablets)
    return unknown("Нужно подтвердить доступ к редким табличкам на Атласе.");
}

export function limits(r: Rules, item: ItemState) {
  const n =
    item.rarity === "Magic"
      ? 1
      : item.rarity === "Rare"
        ? r.jewel || r.tablet
          ? 2
          : 3
        : 0;
  const stats = [
    ...r.b.base.implicits,
    ...item.affixes.map((a) => a.modId),
  ].flatMap((id) => r.mods[id]?.stats ?? []);
  const bonus = (id: string) =>
    stats.reduce((v, s) => (s.id === id ? v + s.min : v), 0);
  const socketable = r.armour || r.martial || r.caster;
  const sockets = r.gem
    ? 5
    : !socketable
      ? 0
      : (r.cls === "Body Armour" || r.b.base.tags.includes("twohand") ? 2 : 1) +
        bonus("local_item_max_sockets_+");
  const extraSuffix = Number(
    item.augments.includes(
      "Metadata/Items/SoulCores/RuneWarpingAdditionalSuffix",
    ),
  );
  return {
    prefix: n ? Math.max(0, n + bonus("local_maximum_prefixes_allowed_+")) : 0,
    suffix: n
      ? Math.max(0, n + bonus("local_maximum_suffixes_allowed_+") + extraSuffix)
      : 0,
    sockets,
    quality: item.augments.includes(
      "Metadata/Items/SoulCores/RuneOlrothsLegacySerlesGrit",
    )
      ? 40
      : 20 + bonus("local_maximum_quality_+"),
  };
}

export function sourceIssue(r: Rules, item: ItemState, a: Target) {
  const m = r.mods[a.modId];
  if (!m) return unknown("Нет модификатора в каталоге — " + a.modId);
  if (a.via) {
    const rule = r.guaranteed.get(a.via);
    if (!rule?.mods.includes(a.modId))
      return r.b.pages.length === 1
        ? blocked("Расходник не даёт это свойство на выбранной базе.")
        : unknown("Не проверена таблица расходников этой базы.");
    return;
  }
  if (
    !r.normal.has(a.modId) &&
    !r.desecrated.has(a.modId) &&
    !r.corrupted.has(a.modId)
  ) {
    if (
      r.other.has(a.modId) ||
      (m.domain === "desecrated" &&
        (!r.b.pages.length || r.unresolved.has("desecrated")))
    )
      return unknown("Для особого источника недостаточно данных.");
    return blocked(
      "Модификатор недоступен на этой базе из указанного источника.",
    );
  }
  if (m.required_level > (item.ilvl ?? 0))
    return blocked("Нужен уровень предмета от " + m.required_level + ".");
}

export function validValues(mod: Mod, values: number[]) {
  return (
    values.length === mod.stats.length &&
    mod.stats.every(
      ({ min, max }, i) =>
        Number.isInteger(values[i]) && values[i] >= min && values[i] <= max,
    )
  );
}

export function crafted(a: Target) {
  return (
    a.via?.includes("/EndgameDistilledEmotion") ||
    a.via === currency("CurrencyCorruptedEssenceBreach")
  );
}
export function forcedFracture(r: Rules, a: Target) {
  return (
    !!a.via &&
    String(r.c.data.base_items[a.via]?.properties.description).includes(
      "[Fracture|Fractured]",
    )
  );
}

export function remainingSlots(
  r: Rules,
  item: ItemState,
  cap = limits(r, item),
) {
  const free = {
    prefix: cap.prefix,
    suffix: cap.suffix,
    sockets: item.sockets - item.augments.length,
  };
  for (const a of item.affixes) {
    const side = r.mods[a.modId].generation_type;
    if (side === "prefix" || side === "suffix") free[side]--;
  }
  if (item.hidden) free[item.hidden.side]--;
  return free;
}

export function combinationIssue(r: Rules, item: ItemState) {
  const families = new Set<string>();
  let abyss = Number(!!item.hidden),
    craftedCount = 0;
  for (const a of item.affixes) {
    const m = r.mods[a.modId];
    if (
      !m ||
      !(m.generation_type === "prefix" || m.generation_type === "suffix")
    )
      return blocked("Ожидался префикс или суффикс.");
    for (const group of m.groups) {
      if (families.has(group))
        return blocked(
          "Конфликт семейства " +
            group +
            ". Оставьте одно свойство этого семейства. Закреплённый аффикс заменить нельзя.",
        );
      families.add(group);
    }
    if (m.domain === "desecrated" || a.desecrated) {
      if (a.fractured)
        return blocked("Десекрированное свойство нельзя закрепить.");
      if (++abyss > 1) return blocked("Повторная десекрация запрещена.");
    }
    if (crafted(a) && ++craftedCount > 1)
      return blocked("Допустимо одно Crafted-свойство.");
  }
  const cap = limits(r, item);
  const free = remainingSlots(r, item, cap);
  if (free.prefix < 0 || free.suffix < 0)
    return blocked(
      "Превышен лимит префиксов или суффиксов (" +
        cap.prefix +
        "/" +
        cap.suffix +
        "). Сократите число свойств на переполненной стороне.",
    );
}

export function stateIssue(r: Rules, item: ItemState): Problem | undefined {
  if (r.b.id !== item.baseId) return blocked("Правила другой базы.");
  if (r.support) return r.support;
  if (item.gemLevel && !r.gem)
    return blocked("Уровень камня неприменим к этой базе.");
  if (item.ilvl === null && !item.gemLevel)
    return unknown("Укажите уровень предмета.");
  if (item.unidentified) return unknown("Сначала опознайте предмет.");
  if (
    (item.rarity === "Rare" && r.magicOnly) ||
    (r.gem && item.rarity !== "Normal")
  )
    return blocked("Редкость не подходит классу.");
  if (item.rarity === "Unique")
    return unknown("Нужны правила конкретного уникального предмета.");
  if (
    (item.corruptionValues &&
      (!item.corruption ||
        !r.corrupted.has(item.corruption) ||
        !validValues(r.mods[item.corruption], item.corruptionValues))) ||
    (item.corruption &&
      (!item.corrupted || !r.corrupted.has(item.corruption))) ||
    (item.doubleCorrupted && !item.corrupted)
  )
    return blocked("Некорректное состояние коррапта.");
  if (
    item.augments.length > item.sockets ||
    item.augments.some((x) => !r.augments.has(x))
  )
    return blocked("Вставки не соответствуют гнёздам базы.");
  if (
    item.catalyst &&
    !(
      (r.jewel && r.c.consumables[item.catalyst] === "jewel_catalyst") ||
      (["Ring", "Amulet"].includes(r.cls) &&
        r.c.consumables[item.catalyst] === "catalyst")
    )
  )
    return blocked("Тип катализатора не подходит базе.");
  if (item.sockets > limits(r, item).sockets && !item.corrupted)
    return unknown("Неизвестный источник дополнительных гнёзд.");
  for (const [id, values] of Object.entries(item.implicitValues ?? {})) {
    if (!r.b.base.implicits.includes(id) || !validValues(r.mods[id], values))
      return blocked("Некорректное значение встроенного свойства.");
  }
  if (item.hidden && (item.rarity !== "Rare" || !r.b.mechanisms?.desecrated))
    return blocked("Скрытое свойство недоступно.");
  if (
    item.hidden?.options?.some(
      (id) =>
        !r.mods[id] ||
        r.mods[id].generation_type !== item.hidden!.side ||
        (!r.normal.has(id) && !r.desecrated.has(id)),
    )
  )
    return blocked("Варианты раскрытия не подходят базе.");
  for (const a of item.affixes) {
    const issue = sourceIssue(r, item, a);
    if (issue) return issue;
    if (a.desecrated && (a.via || !r.b.mechanisms?.desecrated))
      return blocked("Недопустимый источник десекрации.");
    if (a.values && !validValues(r.mods[a.modId], a.values))
      return blocked("Значения вне диапазона тира.");
    if (
      (a.via || a.desecrated || r.desecrated.has(a.modId)) &&
      item.rarity !== "Rare"
    )
      return blocked("Для особого свойства нужна редкая вещь.");
    if (forcedFracture(r, a) && !a.fractured)
      return blocked("Свойство должно быть закреплено.");
  }
  return combinationIssue(r, item);
}

const slotStats = new Set([
  "local_maximum_prefixes_allowed_+",
  "local_maximum_suffixes_allowed_+",
]);
// Equivalent to combinationIssue on the item with one more natural affix, with
// the shared part computed once. Affixes that change slot limits use the full check.
function additionCheck(r: Rules, item: ItemState) {
  const base = combinationIssue(r, item);
  const families = new Set(
    item.affixes.flatMap((a) => r.mods[a.modId]?.groups ?? []),
  );
  const abyss =
    Number(!!item.hidden) +
    item.affixes.filter(
      (a) => r.mods[a.modId]?.domain === "desecrated" || a.desecrated,
    ).length;
  const free = base ? undefined : remainingSlots(r, item);
  return (id: string) => {
    if (!free) return false;
    const m = r.mods[id];
    if (m.stats.some((s) => slotStats.has(s.id)))
      return !combinationIssue(r, {
        ...item,
        affixes: [...item.affixes, { modId: id }],
      });
    return (
      (m.generation_type === "prefix" || m.generation_type === "suffix") &&
      free[m.generation_type] > 0 &&
      new Set(m.groups).size === m.groups.length &&
      !m.groups.some((g) => families.has(g)) &&
      (m.domain !== "desecrated" || abyss === 0)
    );
  };
}

// Identical requests repeat while an outcome sequence is replayed step by step.
const poolCache = new WeakMap<Rules, Map<string, string[]>>();
function poolKey(
  item: ItemState,
  ids: Set<string>,
  r: Rules,
  minimum: number,
  side?: Side,
  lich?: string,
) {
  return JSON.stringify([
    ids === r.normal ? 0 : ids === r.desecrated ? 1 : ids === r.corrupted ? 2 : -1,
    item.rarity,
    item.ilvl,
    item.hidden?.side,
    item.augments,
    item.affixes.map((a) => [a.modId, a.via, a.desecrated, a.fractured]),
    minimum,
    side,
    lich,
  ]);
}

// A minimum level must not eliminate an entire modifier type.
export function pool(
  r: Rules,
  item: ItemState,
  ids: Iterable<string>,
  minimum = 0,
  side?: Side,
  lich?: string,
): string[] {
  const shared =
    ids === r.normal || ids === r.desecrated || ids === r.corrupted;
  let cache: Map<string, string[]> | undefined, key: string | undefined;
  if (shared) {
    cache = poolCache.get(r);
    if (!cache) poolCache.set(r, (cache = new Map()));
    key = poolKey(item, ids as Set<string>, r, minimum, side, lich);
    const hit = cache.get(key);
    if (hit) return [...hit];
  }
  const result = computePool(r, item, ids, minimum, side, lich);
  if (cache && key) {
    if (cache.size > 5000) cache.clear();
    cache.set(key, result);
    return [...result];
  }
  return result;
}

function computePool(
  r: Rules,
  item: ItemState,
  ids: Iterable<string>,
  minimum: number,
  side?: Side,
  lich?: string,
) {
  const tags = [
    ...r.b.base.tags,
    ...item.affixes.flatMap((a) => r.mods[a.modId].adds_tags),
  ];
  const fits = additionCheck(r, item);
  const eligible = [...ids].filter((id) => {
    const m = r.mods[id];
    return (
      m.required_level <= (item.ilvl ?? 0) &&
      (!side || m.generation_type === side) &&
      (!lich || m.spawn_weights.some((w) => w.tag === lich && w.weight)) &&
      !!matches(tags, m.spawn_weights) &&
      matches(tags, m.generation_weights) !== 0 &&
      fits(id)
    );
  });
  const above = new Set(
    eligible
      .filter((id) => r.mods[id].required_level >= minimum)
      .map((id) => r.mods[id].type),
  );
  return eligible.filter(
    (id) => r.mods[id].required_level >= minimum || !above.has(r.mods[id].type),
  );
}
