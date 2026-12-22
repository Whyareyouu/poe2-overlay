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
export const GLOBAL_QUALITY_CAP = 50;
const key = z
  .string()
  .min(1)
  .refine((k) => !Object.hasOwn(Object.prototype, k));
const side = z.enum(["prefix", "suffix"]);
const affix = z.strictObject({
  modId: key,
  // Guaranteed affixes can share an ID with a natural roll.
  via: key.optional(),
  crafted: z.boolean().optional(),
  desecrated: z.boolean().optional(),
  fractured: z.boolean().optional(),
  unknownSource: z.boolean().optional(),
  values: z.array(z.int()).optional(),
});
const forgemark = z.strictObject({
  kind: z.enum(["replace", "upgrade", "bloodmark"]),
  side,
  minimum: z.int().nonnegative().default(0),
  consumableId: key,
  modId: key.optional(),
});
const revealTriple = z
  .array(key)
  .length(3)
  .refine((xs) => new Set(xs).size === 3);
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
      options: revealTriple.optional(),
      previousOptions: revealTriple.optional(),
      reroll: z.boolean().optional(),
    })
    .optional(),
  forgemarks: z.array(forgemark).optional(),
  corrupted: z.boolean().optional(),
  corruption: key.optional(),
  corruptionValues: z.array(z.int()).optional(),
  secondCorruption: key.optional(),
  secondCorruptionValues: z.array(z.int()).optional(),
  doubleCorrupted: z.boolean().optional(),
  mirrored: z.boolean().optional(),
  sanctified: z.boolean().optional(),
  unidentified: z.boolean().optional(),
  quality: z.int().nonnegative().default(0),
  catalyst: key.optional(),
  catalystQuality: z.int().nonnegative().optional(),
  sockets: z.int().nonnegative().default(0),
  skillSockets: z.int().nonnegative().max(5).optional(),
  augments: z.array(key).default([]),
  hasOtherAncientAugment: z.boolean().optional(),
  implicitValues: z.record(key, z.array(z.int())).optional(),
  rareTablets: z.boolean().optional(),
  chanceEligible: z.boolean().optional(),
});
export const targetMod = z.strictObject({ modId: key, via: key.optional() });
export type ItemState = z.infer<typeof itemState>;
export type Affix = z.infer<typeof affix>;
export type Forgemark = z.infer<typeof forgemark>;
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

export const ASTRID_RUNE =
  "Metadata/Items/SoulCores/RuneWarpingAdditionalCraftedMod";
export const SERLE_RUNE =
  "Metadata/Items/SoulCores/RuneWarpingAdditionalSuffix";
export const CADIGAN_RUNE =
  "Metadata/Items/SoulCores/RuneWarpingCreateJewelSocket";
export const SERLES_GRIT_RUNE =
  "Metadata/Items/SoulCores/RuneOlrothsLegacySerlesGrit";

export const influenceRunes: Record<string, string> = {
  "Metadata/Items/SoulCores/RuneWarpingTimeInfluence": "chronomancy",
  "Metadata/Items/SoulCores/RuneWarpingMarksmanInfluence": "marksman",
  "Metadata/Items/SoulCores/RuneWarpingDecayInfluence": "decay",
  "Metadata/Items/SoulCores/RuneWarpingBerserkerInfluence": "berserking",
  "Metadata/Items/SoulCores/RuneWarpingDestructionInfluence": "destruction",
  "Metadata/Items/SoulCores/RuneWarpingSoulInfluence": "soul",
};
export const influenceMechanicToRune = Object.fromEntries(
  Object.entries(influenceRunes).map(([rune, mech]) => [mech, rune]),
) as Record<string, string>;

export type AvailabilityInfo = {
  status: "league" | "standard_only" | "removed";
  patch?: string;
  reason?: string;
};

const AVAILABILITY_TABLE: Record<string, AvailabilityInfo> = {
  [currency("OmenOnAnnulRemoveTwoMods")]: {
    status: "standard_only",
    patch: "0.3.0",
    reason:
      "Выпадение Omen of Greater Annulment прекращено в 0.3.0 (недоступно в свежей лиге).",
  },
  [currency("OmenOnAlchemyMaximumPrefixes")]: {
    status: "standard_only",
    patch: "0.3.0",
    reason:
      "Выпадение Omen of Sinistral Alchemy прекращено в 0.3.0 (недоступно в свежей лиге).",
  },
  [currency("OmenOnAlchemyMaximumSuffixes")]: {
    status: "standard_only",
    patch: "0.3.0",
    reason:
      "Выпадение Omen of Dextral Alchemy прекращено в 0.3.0 (недоступно в свежей лиге).",
  },
  [currency("OmenOnRegalPrefix")]: {
    status: "standard_only",
    patch: "0.3.0",
    reason:
      "Выпадение Omen of Sinistral Coronation прекращено в 0.3.0 (недоступно в свежей лиге).",
  },
  [currency("OmenOnRegalSuffix")]: {
    status: "standard_only",
    patch: "0.3.0",
    reason:
      "Выпадение Omen of Dextral Coronation прекращено в 0.3.0 (недоступно в свежей лиге).",
  },
  [currency("OmenOnExaltAddExistingModType")]: {
    status: "standard_only",
    patch: "0.4.0",
    reason:
      "Выпадение Omen of Homogenising Exaltation отключено в 0.4.0 (только Standard).",
  },
  [currency("OmenOnRegalAddExistingModType")]: {
    status: "standard_only",
    patch: "0.4.0",
    reason:
      "Выпадение Omen of Homogenising Coronation отключено в 0.4.0 (только Standard).",
  },
  [currency("OmenOnVaalRemoveDoNothingOutcome")]: {
    status: "standard_only",
    patch: "0.5.0",
    reason:
      "Omen of Corruption доступен на бирже только в Standard с 0.5.0.",
  },
  [currency("OmenRecombination")]: {
    status: "removed",
    patch: "0.5.0",
    reason: "Omen of Recombination удалён из игры в 0.5.0.",
  },
  [currency("OmenOnChaosMapItemRarity")]: {
    status: "standard_only",
    patch: "1.0.0",
    reason:
      "Выпадение Omen of Chaotic Rarity прекращено в 1.0.0.",
  },
  [currency("OmenOnChaosMapPackSize")]: {
    status: "standard_only",
    patch: "1.0.0",
    reason:
      "Выпадение Omen of Chaotic Quantity прекращено в 1.0.0.",
  },
  [currency("OmenOnChaosMapMonsterRarity")]: {
    status: "standard_only",
    patch: "1.0.0",
    reason:
      "Выпадение Omen of Chaotic Monsters прекращено в 1.0.0.",
  },
  [currency("OmenOnChaosMapMonsterEffectiveness")]: {
    status: "standard_only",
    patch: "1.0.0",
    reason:
      "Выпадение Omen of Chaotic Effectiveness прекращено в 1.0.0.",
  },
  [currency("AbyssalBenchTicketWaystone")]: {
    status: "standard_only",
    patch: "0.4.0",
    reason:
      "Выпадение Preserved Vertebrae отключено в 0.4.0 (недоступно в свежей лиге).",
  },
  "Metadata/Items/Expedition/Expedition2LogbookSpecial": {
    status: "standard_only",
    patch: "0.5.5",
    reason: "Aldur's Saga не добывается вне лиги Aldur с 0.5.5.",
  },
  "Metadata/Items/SoulCores/RuneOlrothsLegacyKingsguard": {
    status: "removed",
    patch: "1.0.0",
    reason: "Legacy of Kingsguard отключена в 1.0.0.",
  },
};

export function consumableAvailability(id: string): AvailabilityInfo {
  return AVAILABILITY_TABLE[id] ?? { status: "league" };
}

export function isSocketBound(r: Rules, augmentId: string): boolean {
  const desc = String(
    r.c.data.base_items[augmentId]?.properties.description ?? "",
  );
  return /cannot be retrieved or replaced|socket-bound/i.test(desc);
}

export function isAncientAugment(r: Rules, augmentId: string): boolean {
  return !!r.c.data.augments[augmentId]?.limit?.includes("Ancient");
}

export function activeInfluenceTags(item: ItemState): string[] {
  return item.augments
    .map((id) => influenceRunes[id])
    .filter((tag): tag is string => !!tag);
}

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
  const influencePools = new Map<string, Set<string>>();
  const bloodmark = new Set<string>();
  const corruptionUpgrade = new Set<string>();
  const breachPools = {
    caster: new Set<string>(),
    minion: new Set<string>(),
    otherworldly: new Set<string>(),
  };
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
    } else if (Object.hasOwn(influenceMechanicToRune, mechanic)) {
      if (modId) {
        let set = influencePools.get(mechanic);
        if (!set) influencePools.set(mechanic, (set = new Set()));
        set.add(modId);
      } else {
        unresolved.add(mechanic);
      }
    } else if (mechanic === "bloodmark") {
      if (modId) bloodmark.add(modId);
      else unresolved.add(mechanic);
    } else if (mechanic === "corruption_upgrade") {
      if (modId) corruptionUpgrade.add(modId);
    } else if (mechanic === "breach_caster") {
      if (modId) breachPools.caster.add(modId);
    } else if (mechanic === "breach_minion") {
      if (modId) breachPools.minion.add(modId);
    } else if (mechanic === "breach_otherworldly") {
      if (modId) breachPools.otherworldly.add(modId);
    } else if (modId && mechanic !== "corrupted") other.add(modId);
  }
  const implicitStats = b.base.implicits.flatMap(
    (id) => mods[id]?.stats.map((s) => s.id) ?? [],
  );
  const dualQuality = implicitStats.includes(
    "item_can_have_catalyst_quality_in_addition_to_base_quality",
  );
  const canCatalyst = ["Ring", "Amulet"].includes(cls) || dualQuality;
  const hasGrantedSkills = (b.base.skills_granted?.length ?? 0) > 0;
  // Special bases like Grasping Mail carry an implicit that adds "ring" tags to
  // their rollable pool beyond RePoE's base-tag grouping.
  const extraNormal = new Set<string>();
  const implicitAddedTags = b.base.implicits.flatMap(
    (id) => mods[id]?.adds_tags ?? [],
  );
  if (
    implicitStats.includes("display_item_can_also_roll_ring_mods") &&
    implicitAddedTags.includes("ring")
  ) {
    const combinedTags = [...tags, ...implicitAddedTags];
    for (const [id, m] of Object.entries(mods)) {
      if (
        normal.has(id) ||
        m.domain !== "item" ||
        (m.generation_type !== "prefix" && m.generation_type !== "suffix")
      )
        continue;
      if (
        matches(["ring"], m.spawn_weights) &&
        matches(combinedTags, m.spawn_weights) &&
        matches(combinedTags, m.generation_weights) !== 0
      ) {
        extraNormal.add(id);
      }
    }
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
    extraNormal,
    corrupted,
    corruptionUpgrade,
    desecrated,
    influencePools,
    bloodmark,
    breachPools,
    dualQuality,
    canCatalyst,
    hasGrantedSkills,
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
  const hasCadigan = item.augments.includes(CADIGAN_RUNE);
  const sockets = r.gem
    ? 5
    : !socketable
      ? 0
      : hasCadigan
        ? 1
        : (r.cls === "Body Armour" || r.b.base.tags.includes("twohand")
            ? 2
            : 1) + bonus("local_item_max_sockets_+");
  const extraSuffix = Number(item.augments.includes(SERLE_RUNE));
  const extraCrafted =
    bonus("local_can_have_additional_crafted_mods") +
    Number(item.augments.includes(ASTRID_RUNE));
  const qualityOverride = stats.find(
    (s) => s.id === "local_maximum_quality_is_%",
  )?.min;
  const baseQuality = item.augments.includes(SERLES_GRIT_RUNE)
    ? 40
    : qualityOverride !== undefined
      ? qualityOverride
      : 20 + bonus("local_maximum_quality_+");
  const quality = Math.min(GLOBAL_QUALITY_CAP, baseQuality);
  const infuserQuality = Math.min(GLOBAL_QUALITY_CAP, quality + 10);
  return {
    prefix: n ? Math.max(0, n + bonus("local_maximum_prefixes_allowed_+")) : 0,
    suffix: n
      ? Math.max(0, n + bonus("local_maximum_suffixes_allowed_+") + extraSuffix)
      : 0,
    sockets,
    skillSockets: r.hasGrantedSkills ? 5 : 0,
    crafted: 1 + extraCrafted,
    quality,
    infuserQuality,
    absoluteQuality: GLOBAL_QUALITY_CAP,
  };
}

const effectivePoolCache = new WeakMap<Rules, Map<string, Set<string>>>();
const cachedPoolTags = new WeakMap<Set<string>, string>();

export function effectiveNormalIds(r: Rules, item: ItemState): Set<string> {
  const activeInf = activeInfluenceTags(item);
  if (!activeInf.length && !r.extraNormal.size) return r.normal;
  const tagKey = (r.extraNormal.size ? "extra|" : "") + [...activeInf].sort().join(",");
  let byTag = effectivePoolCache.get(r);
  if (!byTag) effectivePoolCache.set(r, (byTag = new Map()));
  const hit = byTag.get(tagKey);
  if (hit) return hit;
  const all = new Set(r.normal);
  for (const id of r.extraNormal) all.add(id);
  for (const tag of activeInf) {
    const infPool = r.influencePools.get(tag);
    if (infPool) for (const id of infPool) all.add(id);
  }
  byTag.set(tagKey, all);
  cachedPoolTags.set(all, "eff:" + tagKey);
  return all;
}

export function influenceTagForMod(r: Rules, modId: string): string | undefined {
  for (const [tag, set] of r.influencePools) {
    if (set.has(modId)) return tag;
  }
  return undefined;
}

export function sourceIssue(
  r: Rules,
  item: ItemState,
  a: Target & { fractured?: boolean; crafted?: boolean },
) {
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
  const infTag = influenceTagForMod(r, a.modId);
  if (infTag) {
    if (!activeInfluenceTags(item).includes(infTag)) {
      const runeId = influenceMechanicToRune[infTag];
      const runeName = r.c.data.base_items[runeId]?.name ?? runeId;
      return blocked(
        `Модификатор влияния ${infTag} требует установленной руны ${runeName}.`,
      );
    }
    if (m.required_level > (item.ilvl ?? 0))
      return blocked("Нужен уровень предмета от " + m.required_level + ".");
    return;
  }
  if (r.bloodmark.has(a.modId)) {
    if (m.required_level > (item.ilvl ?? 0))
      return blocked("Нужен уровень предмета от " + m.required_level + ".");
    return;
  }
  if (
    !r.normal.has(a.modId) &&
    !r.extraNormal.has(a.modId) &&
    !r.desecrated.has(a.modId) &&
    !r.corrupted.has(a.modId) &&
    !r.corruptionUpgrade.has(a.modId)
  ) {
    if (
      r.breachPools.caster.has(a.modId) ||
      r.breachPools.minion.has(a.modId) ||
      r.breachPools.otherworldly.has(a.modId)
    )
      return unknown(
        "Свойство относится к отдельному пулу Breach (Genesis Tree / Altered Collarbone), а не к обычному Exalt.",
      );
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

const CRAFTED_VIA_PATTERN =
  /\/(?:EndgameDistilledEmotion|DistilledEmotion|CurrencyVerisiumAlloy|CurrencyLesserEssence|CurrencyEssence|CurrencyGreaterEssence|CurrencyPerfectEssence|CurrencyCorruptedEssence)/;

export function crafted(a: Target & { crafted?: boolean }) {
  if (a.crafted) return true;
  return !!a.via && CRAFTED_VIA_PATTERN.test(a.via);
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
  for (const fm of item.forgemarks ?? []) free[fm.side]--;
  return free;
}

export function combinationIssue(r: Rules, item: ItemState) {
  const families = new Set<string>();
  const cap = limits(r, item);
  let abyss = Number(!!item.hidden),
    craftedCount = 0;
  let hasFractured = false;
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
    if (a.fractured) hasFractured = true;
    if (m.domain === "desecrated" || a.desecrated) {
      if (a.fractured)
        return blocked("Десекрированное свойство нельзя закрепить.");
      if (++abyss > 1) return blocked("Повторная десекрация запрещена.");
    }
    if (crafted(a) && ++craftedCount > cap.crafted)
      return blocked(
        cap.crafted === 1
          ? "Допустимо одно Crafted-свойство (без руны Astrid's Creativity)."
          : `Превышен лимит Crafted-свойств (${cap.crafted}).`,
      );
  }
  const marks = item.forgemarks ?? [];
  if (marks.length) {
    if (hasFractured)
      return blocked(
        "На закреплённый предмет нельзя накладывать метки кузни (Forgemark/Bloodmark).",
      );
    let bloodmarks = 0;
    for (const fm of marks) {
      if (fm.kind === "bloodmark" && ++bloodmarks > 1)
        return blocked("На предмет можно наложить только одну Bloodmark.");
      if (fm.kind === "upgrade" && fm.modId) {
        const m = r.mods[fm.modId];
        if (!m) return blocked("Неизвестный модификатор в Upgrading Forgemark.");
        for (const group of m.groups) {
          if (families.has(group))
            return blocked(
              "Конфликт семейства " + group + " с Upgrading Forgemark.",
            );
          families.add(group);
        }
      }
    }
  }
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
  const cap = limits(r, item);
  if (item.quality > cap.absoluteQuality)
    return blocked(
      `Качество предмета не может превышать глобальный предел ${cap.absoluteQuality}%.`,
    );
  if (item.catalystQuality !== undefined) {
    if (!r.dualQuality)
      return blocked("Раздельное качество катализатора доступно только для особых баз вроде Grasping Mail.");
    if (item.catalystQuality > cap.absoluteQuality)
      return blocked(
        `Качество катализатора не может превышать ${cap.absoluteQuality}%.`,
      );
  }
  if (item.skillSockets !== undefined && !r.hasGrantedSkills)
    return blocked("Гнёзда поддержки встроенного умения применимы только к предметам с умениями.");
  const isCorruptMod = (id: string) =>
    r.corrupted.has(id) || r.corruptionUpgrade.has(id);
  if (
    (item.corruptionValues &&
      (!item.corruption ||
        !isCorruptMod(item.corruption) ||
        !validValues(r.mods[item.corruption], item.corruptionValues))) ||
    (item.corruption &&
      (!item.corrupted || !isCorruptMod(item.corruption))) ||
    (item.secondCorruptionValues &&
      (!item.secondCorruption ||
        !isCorruptMod(item.secondCorruption) ||
        !validValues(r.mods[item.secondCorruption], item.secondCorruptionValues))) ||
    (item.secondCorruption &&
      (!item.doubleCorrupted || !isCorruptMod(item.secondCorruption))) ||
    (item.doubleCorrupted && !item.corrupted)
  )
    return blocked("Некорректное состояние коррапта.");
  if (
    item.augments.length > item.sockets ||
    item.augments.some((x) => !r.augments.has(x))
  )
    return blocked("Вставки не соответствуют гнёздам базы.");
  // Check augment uniqueness and Ancient Augment character-wide limit.
  const seenLimited = new Set<string>();
  const seenLimitGroups = new Set<string>();
  for (const augId of item.augments) {
    const lim = r.c.data.augments[augId]?.limit;
    if (lim === "1") {
      if (seenLimited.has(augId))
        return blocked("Превышен лимит одинаковых вставок на предмете.");
      seenLimited.add(augId);
    } else if (lim) {
      if (seenLimitGroups.has(lim))
        return blocked(`Превышен лимит вставок группы «${lim}».`);
      seenLimitGroups.add(lim);
    }
    if (isAncientAugment(r, augId) && item.hasOtherAncientAugment)
      return blocked(
        "На другом предмете персонажа уже установлен Ancient Augment (лимит — 1 на персонажа).",
      );
  }
  if (
    item.catalyst &&
    !(
      (r.jewel && r.c.consumables[item.catalyst] === "jewel_catalyst") ||
      (r.canCatalyst && r.c.consumables[item.catalyst] === "catalyst")
    )
  )
    return blocked("Тип катализатора не подходит базе.");
  if (item.sockets > cap.sockets && !item.corrupted)
    return unknown("Неизвестный источник дополнительных гнёзд.");
  for (const [id, values] of Object.entries(item.implicitValues ?? {})) {
    if (!r.b.base.implicits.includes(id) || !validValues(r.mods[id], values))
      return blocked("Некорректное значение встроенного свойства.");
  }
  if (item.hidden && (item.rarity !== "Rare" || !r.b.mechanisms?.desecrated))
    return blocked("Скрытое свойство недоступно.");
  const hiddenValid = (id: string) =>
    !!r.mods[id] &&
    r.mods[id].generation_type === item.hidden!.side &&
    (r.normal.has(id) ||
      r.extraNormal.has(id) ||
      r.desecrated.has(id) ||
      activeInfluenceTags(item).some((t) => r.influencePools.get(t)?.has(id)));
  if (
    item.hidden?.options?.some((id) => !hiddenValid(id)) ||
    item.hidden?.previousOptions?.some((id) => !hiddenValid(id))
  )
    return blocked("Варианты раскрытия не подходят базе.");
  if (item.forgemarks?.length) {
    if (item.rarity !== "Rare")
      return blocked("Метки кузни требуют редкий предмет.");
    for (const fm of item.forgemarks) {
      if (fm.kind === "upgrade" && (item.ilvl ?? 0) > 35)
        return blocked(
          "Upgrading Forgemark применима только к предметам с ilvl не выше 35.",
        );
      if (fm.kind === "bloodmark") {
        if (fm.side !== "suffix")
          return blocked("Bloodmark может занимать только слот суффикса.");
        if ((item.ilvl ?? 0) < 65)
          return blocked("Bloodmark требует уровень предмета не ниже 65.");
      }
    }
  }
  for (const a of item.affixes) {
    const issue = sourceIssue(r, item, a);
    if (issue) return issue;
    if (a.desecrated && (a.via || !r.b.mechanisms?.desecrated))
      return blocked("Недопустимый источник десекрации.");
    if (a.values && !validValues(r.mods[a.modId], a.values))
      return blocked("Значения вне диапазона тира.");
    if (
      (a.via || a.crafted || a.desecrated || r.desecrated.has(a.modId)) &&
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
  const families = new Set([
    ...item.affixes.flatMap((a) => r.mods[a.modId]?.groups ?? []),
    ...(item.forgemarks ?? [])
      .filter((fm) => fm.kind === "upgrade" && fm.modId)
      .flatMap((fm) => r.mods[fm.modId!]?.groups ?? []),
  ]);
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
  poolTag: string | number,
  minimum: number,
  side?: Side,
  lich?: string,
) {
  return JSON.stringify([
    poolTag,
    item.rarity,
    item.ilvl,
    item.hidden?.side,
    item.forgemarks?.map((fm) => [fm.kind, fm.side, fm.modId]),
    item.augments,
    item.affixes.map((a) => [
      a.modId,
      a.via,
      a.crafted,
      a.desecrated,
      a.fractured,
    ]),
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
  const poolTag =
    ids === r.normal
      ? 0
      : ids === r.desecrated
        ? 1
        : ids === r.corrupted
          ? 2
          : ids instanceof Set
            ? cachedPoolTags.get(ids)
            : undefined;
  let cache: Map<string, string[]> | undefined, key: string | undefined;
  if (poolTag !== undefined) {
    cache = poolCache.get(r);
    if (!cache) poolCache.set(r, (cache = new Map()));
    key = poolKey(item, poolTag, minimum, side, lich);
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
    ...(r.extraNormal.size
      ? r.b.base.implicits.flatMap((id) => r.mods[id]?.adds_tags ?? [])
      : []),
    ...activeInfluenceTags(item),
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
