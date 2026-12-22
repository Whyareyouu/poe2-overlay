import { z } from "zod";
import {
  type Rules,
  type Problem,
  type Side,
  type ItemState,
  type Forgemark,
  blocked,
  unknown,
  currency,
  limits,
  pool,
  effectiveNormalIds,
  crafted,
  consumableAvailability,
  combinationIssue,
  stateIssue,
  rareIssue,
  forcedFracture,
  validValues,
} from "./rules.mts";
import { auxiliaryActions, applyAuxiliary } from "./equipment.mts";

import {
  actionRequest,
  type Request,
  type Result,
  applied,
  ready,
} from "./transition.mts";

const orbs = new Map<string, { family: string; minimum: number }>();
for (const [family, levels] of Object.entries({
  UpgradeToMagic: [0, 44, 70],
  AddModToMagic: [0, 44, 70],
  UpgradeMagicToRare: [0, 35, 50],
  AddModToRare: [0, 35, 50],
  RerollRare: [0, 35, 50],
  RemoveMod: [0],
  UpgradeToRare: [0],
  FractureRare: [0],
  ModValues: [0],
  Corrupt: [0],
  IncursionDoubleCorrupt: [0],
  IncursionDoubleCorruptGem: [0],
  IncursionCorruptTablet: [0],
  UpgradeRandomly: [0],
  Duplicate: [0],
})) {
  levels.forEach((minimum, i) =>
    orbs.set(currency("Currency" + family + (i ? i + 1 : "")), {
      family,
      minimum,
    }),
  );
}

// Elemental & Void Flux conversion specs.
type FluxSpec = {
  targetGroup: string;
  sourceGroups: string[];
  toChaos?: boolean;
};
const fluxMap = new Map<string, FluxSpec>([
  [
    currency("CurrencyArcaneFluxFire"),
    {
      targetGroup: "FireResistance",
      sourceGroups: ["ColdResistance", "LightningResistance"],
    },
  ],
  [
    currency("CurrencyArcaneFluxCold"),
    {
      targetGroup: "ColdResistance",
      sourceGroups: ["FireResistance", "LightningResistance"],
    },
  ],
  [
    currency("CurrencyArcaneFluxLightning"),
    {
      targetGroup: "LightningResistance",
      sourceGroups: ["FireResistance", "ColdResistance"],
    },
  ],
  [
    currency("CurrencyArcaneFluxChaos"),
    {
      targetGroup: "ChaosResistance",
      sourceGroups: ["FireResistance", "ColdResistance", "LightningResistance"],
      toChaos: true,
    },
  ],
]);

// Conquerors of Wraeclast: 13 Forgemarks + 4 Bloodvials.
type ForgemarkSpec = {
  kind: "replace" | "upgrade" | "bloodmark";
  minimum: number;
  maxIlvl?: number;
  minIlvl?: number;
  matches: (r: Rules) => boolean;
};
const isWeaponOrQuiver = (r: Rules) =>
  r.martial || r.caster || r.cls === "Quiver";
const isArmourOrBelt = (r: Rules) => r.armour || r.cls === "Belt";
const isAmuletOrRing = (r: Rules) => r.cls === "Amulet" || r.cls === "Ring";

const forgemarkSpecs = new Map<string, ForgemarkSpec>([
  [
    currency("ConquerorsReforgeWeaponLow"),
    { kind: "replace", minimum: 0, matches: isWeaponOrQuiver },
  ],
  [
    currency("ConquerorsReforgeWeapon"),
    { kind: "replace", minimum: 35, matches: isWeaponOrQuiver },
  ],
  [
    currency("ConquerorsReforgeWeaponHigh"),
    { kind: "replace", minimum: 50, matches: isWeaponOrQuiver },
  ],
  [
    currency("ConquerorsReforgeWeaponModTier"),
    { kind: "upgrade", minimum: 0, maxIlvl: 35, matches: isWeaponOrQuiver },
  ],
  [
    currency("ConquerorsReforgeArmourLow"),
    { kind: "replace", minimum: 0, matches: isArmourOrBelt },
  ],
  [
    currency("ConquerorsReforgeArmour"),
    { kind: "replace", minimum: 35, matches: isArmourOrBelt },
  ],
  [
    currency("ConquerorsReforgeArmourHigh"),
    { kind: "replace", minimum: 50, matches: isArmourOrBelt },
  ],
  [
    currency("ConquerorsReforgeArmourModTier"),
    { kind: "upgrade", minimum: 0, maxIlvl: 35, matches: isArmourOrBelt },
  ],
  [
    currency("ConquerorsReforgeJewelleryLow"),
    { kind: "replace", minimum: 0, matches: isAmuletOrRing },
  ],
  [
    currency("ConquerorsReforgeJewellery"),
    { kind: "replace", minimum: 35, matches: isAmuletOrRing },
  ],
  [
    currency("ConquerorsReforgeJewelleryHigh"),
    { kind: "replace", minimum: 50, matches: isAmuletOrRing },
  ],
  [
    currency("ConquerorsReforgeJewelleryModTier"),
    { kind: "upgrade", minimum: 0, maxIlvl: 35, matches: isAmuletOrRing },
  ],
  [
    currency("ConquerorsReforgeJewel"),
    { kind: "replace", minimum: 0, matches: (r) => r.jewel },
  ],
  // 4 Bloodvials (Bloodmarks): suffix only, max 1 per item, ilvl >= 65.
  [
    currency("ConquerorsReforgeKarui"),
    {
      kind: "bloodmark",
      minimum: 65,
      minIlvl: 65,
      matches: (r) => r.martial || r.caster,
    },
  ],
  [
    currency("ConquerorsReforgeEzomyte"),
    { kind: "bloodmark", minimum: 65, minIlvl: 65, matches: (r) => r.armour },
  ],
  [
    currency("ConquerorsReforgeMaraketh"),
    { kind: "bloodmark", minimum: 65, minIlvl: 65, matches: isAmuletOrRing },
  ],
  [
    currency("ConquerorsReforgeVampireJewellery"),
    {
      kind: "bloodmark",
      minimum: 65,
      minIlvl: 65,
      matches: (r) => r.cls === "Amulet" || r.cls === "Belt",
    },
  ],
]);

// Sacrifice orbs (upgrade Corruption Enchantment on Rare item with existing corruption enchant).
const sacrificeOrbs = new Map<string, (r: Rules) => boolean>([
  [currency("CurrencyIncursionMutateCorruptionEnchantWeapon"), isWeaponOrQuiver],
  [currency("CurrencyIncursionMutateCorruptionEnchantArmour"), (r) => r.armour],
  [
    currency("CurrencyIncursionMutateCorruptionEnchantJewellery"),
    (r) => r.jewellery,
  ],
  [currency("CurrencyIncursionMutateCorruptionEnchantJewel"), (r) => r.jewel],
]);
const vaalSiphoner = currency("CurrencyIncursionVaalIncubator");
const BREACH_ESSENCE = currency("CurrencyCorruptedEssenceBreach");

// Omen IDs use the same keys as the catalog. Only a matching trigger can consume one.
const triggers: Record<string, string[]> = {
  UpgradeMagicToRare: ["RegalPrefix", "RegalSuffix"],
  UpgradeToRare: ["AlchemyMaximumPrefixes", "AlchemyMaximumSuffixes"],
  AddModToRare: [
    "ExaltAddTwoMods",
    "ExaltAddPrefixes",
    "ExaltAddSuffixes",
    "ExaltConsumeQuality",
  ],
  RemoveMod: [
    "AnnulRemoveTwoMods",
    "AnnulRemovePrefixes",
    "AnnulRemoveSuffixes",
    "AnnulRemoveAbyssMod",
  ],
  RerollRare: ["ChaosLowestLevelMod", "ChaosPrefix", "ChaosSuffix"],
  replace: ["PerfectEssencePrefix", "PerfectEssenceSuffix"],
  bone: [
    "AbyssAddPrefixes",
    "AbyssAddSuffixes",
    "AbyssGuarenteeLichTypeMod1",
    "AbyssGuarenteeLichTypeMod2",
    "AbyssGuarenteeLichTypeMod3",
  ],
  reveal: ["AbyssRerollOptions"],
  ModValues: ["DivineRerollImplicits", "DivineSanctify"],
  Corrupt: ["VaalRemoveDoNothingOutcome"],
  UpgradeRandomly: ["ChanceNotDestroy", "ChanceAncientOrb"],
};
const lichTags = ["ulaman_mod", "amanamu_mod", "kurgal_mod"];
function isAbyss(r: Rules, a: ItemState["affixes"][number]) {
  return a.desecrated || r.desecrated.has(a.modId);
}
function revealPool(r: Rules, item: ItemState) {
  const h = item.hidden!;
  const free = { ...item, hidden: undefined };
  const special = pool(r, free, r.desecrated, h.minimum, h.side);
  return {
    special,
    all: [
      ...special,
      ...pool(r, free, effectiveNormalIds(r, free), h.minimum, h.side),
    ],
  };
}
function reveal(r: Rules, item: ItemState, req: Request): Result {
  const h = item.hidden;
  if (!h) return blocked("Нет скрытого свойства для раскрытия.");
  if (req.id === "choose") {
    if (!h.options) return blocked("Сначала раскройте варианты.");
    const id = req.outcomes[0];
    if (!id) return ready("choose", h.options, true);
    if (
      !h.options.includes(id) ||
      req.outcomes.length !== 1 ||
      !revealPool(r, item).all.includes(id)
    )
      return blocked("Выберите одно из предложенных свойств.");
    return applied({
      ...item,
      hidden: undefined,
      affixes: [...item.affixes, { modId: id, desecrated: true }],
    });
  }
  if (req.id === "reroll" ? !h.reroll || !h.options : h.options)
    return blocked("Повторное раскрытие недоступно.");
  const { special, all } = revealPool(r, item);
  if (all.length < 3)
    return unknown("В каталоге недостаточно вариантов раскрытия.");
  const options = req.outcomes;
  if (!options.length) return ready(req.id, all, false, 3);
  if (
    options.length !== 3 ||
    new Set(options).size !== 3 ||
    options.some((id) => !all.includes(id))
  )
    return blocked("Нужны три разных допустимых варианта.");
  // Only require a faction-matching special mod when a Lich omen is explicitly active.
  if (
    h.lich &&
    special.length &&
    !options.some(
      (id) =>
        special.includes(id) &&
        r.mods[id].spawn_weights.some((w) => w.tag === h.lich && w.weight),
    )
  )
    return blocked("Отсутствует гарантированное свойство выбранного лича.");
  return applied({
    ...item,
    hidden: {
      ...h,
      ...(req.id === "reroll" && h.options
        ? { previousOptions: h.options }
        : {}),
      options,
      reroll: req.id === "reroll" ? false : req.omens.length > 0,
    },
  });
}

type OmenEffects = {
  has: (name: string) => boolean;
  side?: Side;
  lich: string[];
};
function omenEffects(
  r: Rules,
  family: string,
  omens: string[],
  leagueMode?: "league" | "standard",
): OmenEffects | Problem {
  const allowed = (Object.hasOwn(triggers, family) ? triggers[family] : []).map(
    (x) => currency("OmenOn" + x),
  );
  if (new Set(omens).size !== omens.length)
    return blocked("Предзнаменование указано дважды.");
  for (const omen of omens) {
    if (r.c.consumables[omen] !== "omen")
      return unknown("Неизвестное предзнаменование.");
    const avail = consumableAvailability(omen);
    if (avail.status === "removed")
      return blocked(avail.reason ?? "Предзнаменование удалено из игры.");
    if (avail.status === "standard_only" && leagueMode === "league")
      return blocked(
        avail.reason ?? "Предзнаменование недоступно в текущей лиге.",
      );
    if (!allowed.includes(omen))
      return Object.values(triggers)
        .flat()
        .some((x) => currency("OmenOn" + x) === omen)
        ? blocked("Предзнаменование не действует на эту операцию.")
        : unknown("Не проверено действие предзнаменования.");
  }
  const has = (name: string) => omens.includes(currency("OmenOn" + name));
  const prefix = omens.some(
    (x) => x.endsWith("Prefix") || x.endsWith("Prefixes"),
  );
  const suffix = omens.some(
    (x) => x.endsWith("Suffix") || x.endsWith("Suffixes"),
  );
  const side: Side | undefined = prefix
    ? "prefix"
    : suffix
      ? "suffix"
      : undefined;
  const lich = lichTags.filter((_, i) =>
    has("AbyssGuarenteeLichTypeMod" + (i + 1)),
  );
  if (
    (prefix && suffix) ||
    lich.length > 1 ||
    (family === "ModValues" && omens.length > 1)
  )
    return blocked("Несовместимые предзнаменования.");
  return { has, side, lich };
}

function divineOrb(
  r: Rules,
  item: ItemState,
  req: Request,
  { has }: OmenEffects,
): Result {
  const { affixes } = item;
  if (has("DivineSanctify")) {
    if (item.rarity !== "Rare")
      return blocked("Для освящения нужна редкая вещь.");
    return { status: "terminal", outcome: "sanctified" };
  }
  const implicit = has("DivineRerollImplicits");
  const ids = (
    implicit
      ? r.b.base.implicits
      : affixes.filter((a) => !a.fractured).map((a) => a.modId)
  ).filter((x) => r.mods[x].stats.some((s) => s.min !== s.max));
  if (!ids.length) return blocked("Нет изменяемых числовых значений.");
  const values = req.values;
  if (!values) return ready("values", ids, false, ids.length);
  if (
    ids.length !== Object.keys(values).length ||
    ids.some((x) => !values[x] || !validValues(r.mods[x], values[x]))
  )
    return blocked(
      "Нужны значения каждого изменяемого свойства в пределах тира.",
    );
  return applied(
    implicit
      ? { ...item, implicitValues: { ...item.implicitValues, ...values } }
      : {
          ...item,
          affixes: affixes.map((a) =>
            values[a.modId] ? { ...a, values: values[a.modId] } : a,
          ),
        },
  );
}

// Find the next higher tier in the same normal family and side.
function nextUpgradeTier(r: Rules, modId: string): string | undefined {
  const cur = r.b.normal.find((t) => t.modId === modId);
  if (!cur) return undefined;
  const familyTiers = r.b.normal
    .filter((t) => t.family === cur.family && t.side === cur.side)
    .sort((a, b) => a.level - b.level);
  const idx = familyTiers.findIndex((t) => t.modId === modId);
  if (idx < 0 || idx >= familyTiers.length - 1) return undefined;
  return familyTiers[idx + 1].modId;
}

function applyForgemark(
  r: Rules,
  item: ItemState,
  req: Request,
  spec: ForgemarkSpec,
): Result {
  const { id, outcomes } = req;
  if (item.rarity !== "Rare")
    return blocked("Метки кузни требуют редкий предмет.");
  if (!spec.matches(r))
    return blocked("Этот материал кузни не подходит классу предмета.");
  if (item.affixes.some((a) => a.fractured))
    return blocked(
      "На уже закреплённый предмет нельзя накладывать метки кузни.",
    );
  if (item.ilvl === null) return unknown("Укажите уровень предмета.");
  if (spec.maxIlvl !== undefined && item.ilvl > spec.maxIlvl)
    return blocked(
      `Upgrading Forgemark применима только к предметам с ilvl не выше ${spec.maxIlvl}.`,
    );
  if (spec.minIlvl !== undefined && item.ilvl < spec.minIlvl)
    return blocked(`Минимальный уровень предмета — ${spec.minIlvl}.`);
  if (item.ilvl < spec.minimum)
    return blocked(`Минимальный уровень предмета — ${spec.minimum}.`);
  const existingMarks = item.forgemarks ?? [];
  if (
    spec.kind === "bloodmark" &&
    existingMarks.some((m) => m.kind === "bloodmark")
  )
    return blocked("На предмет можно наложить только одну Bloodmark.");

  const eligible = item.affixes.filter((a) => {
    if (a.fractured) return false;
    const m = r.mods[a.modId];
    if (!m) return false;
    if (spec.kind === "bloodmark") return m.generation_type === "suffix";
    if (spec.kind === "upgrade") {
      if (isAbyss(r, a) || crafted(a)) return false;
      return !!nextUpgradeTier(r, a.modId);
    }
    return true;
  });
  const ids = eligible.map((a) => a.modId);
  if (!ids.length)
    return blocked(
      spec.kind === "upgrade"
        ? "Нет модификаторов со следующим доступным тиром для повышения."
        : spec.kind === "bloodmark"
          ? "Нет доступного суффикса для наложения Bloodmark."
          : "Нет доступных модификаторов для метки кузни.",
    );
  if (!outcomes.length) return ready("mark", ids, true);
  if (outcomes.length !== 1 || !ids.includes(outcomes[0]))
    return blocked("Выберите одно из доступных свойств предмета.");
  const targetId = outcomes[0];
  const m = r.mods[targetId];
  const markSide = m.generation_type as Side;
  const mark: Forgemark = {
    kind: spec.kind,
    side: markSide,
    minimum: spec.minimum,
    consumableId: id,
    ...(spec.kind === "upgrade" ? { modId: targetId } : {}),
  };
  return applied({
    ...item,
    affixes: item.affixes.filter((a) => a.modId !== targetId),
    forgemarks: [...existingMarks, mark],
  });
}

function resolveReforgeMarks(r: Rules, item: ItemState, req: Request): Result {
  const marks = item.forgemarks;
  if (!marks?.length)
    return blocked("На предмете нет меток кузни для перековки.");
  if (item.affixes.some((a) => a.fractured))
    return blocked("Предмет уже содержит закреплённое свойство.");
  let next: ItemState = { ...item, forgemarks: undefined };
  const forgedIds = new Set<string>();
  const remaining = [...marks];
  let index = 0;
  while (remaining.length) {
    const fm = remaining.shift()!;
    // Keep remaining unrevealed marks occupying their slots while computing pools;
    // forged affixes receive fractured: true together once all marks resolve.
    const stateWithPending: ItemState = {
      ...next,
      forgemarks: remaining.length ? remaining : undefined,
    };
    if (fm.kind === "upgrade") {
      const upgraded = fm.modId ? nextUpgradeTier(r, fm.modId) : undefined;
      if (!upgraded)
        return blocked("Не найден следующий тир для Upgrading Forgemark.");
      forgedIds.add(upgraded);
      next = {
        ...next,
        affixes: [...next.affixes, { modId: upgraded }],
      };
      continue;
    }
    if (fm.kind === "bloodmark") {
      if (!r.bloodmark.size || r.unresolved.has("bloodmark"))
        return unknown(
          "Пул эксклюзивных модификаторов Bloodmark не полностью подтверждён для этой базы.",
        );
      const ids = pool(
        r,
        stateWithPending,
        r.bloodmark,
        fm.minimum,
        "suffix",
      );
      if (!ids.length)
        return blocked("Нет совместимых модификаторов Bloodmark.");
      if (index === req.outcomes.length) return ready("bloodmark", ids);
      const picked = req.outcomes[index++];
      if (!ids.includes(picked))
        return blocked("Недопустимый модификатор Bloodmark.");
      forgedIds.add(picked);
      next = {
        ...next,
        affixes: [...next.affixes, { modId: picked }],
      };
      continue;
    }
    const ids = pool(
      r,
      stateWithPending,
      effectiveNormalIds(r, stateWithPending),
      fm.minimum,
      fm.side,
    );
    if (!ids.length)
      return blocked("Нет совместимых модификаторов для раскрытия Forgemark.");
    if (index === req.outcomes.length) return ready("forgemark", ids);
    const picked = req.outcomes[index++];
    if (!ids.includes(picked))
      return blocked("Недопустимый модификатор для Forgemark.");
    forgedIds.add(picked);
    next = {
      ...next,
      affixes: [...next.affixes, { modId: picked }],
    };
  }
  next = {
    ...next,
    forgemarks: undefined,
    affixes: next.affixes.map((a) =>
      forgedIds.has(a.modId) ? { ...a, fractured: true } : a,
    ),
  };
  return index === req.outcomes.length
    ? applied(next)
    : blocked("Лишний исход.");
}

function fluxTargetMod(
  r: Rules,
  sourceModId: string,
  spec: FluxSpec,
): string | undefined {
  const srcMod = r.mods[sourceModId];
  if (!srcMod || srcMod.stats.length !== 1) return undefined;
  const targetTiers = r.b.normal
    .filter((t) => t.groups.includes(spec.targetGroup) && t.stats.length === 1)
    .sort((a, b) => a.stats[0].min - b.stats[0].min);
  if (!targetTiers.length) return undefined;
  if (!spec.toChaos) {
    const exact = targetTiers.find(
      (t) =>
        t.stats[0].min === srcMod.stats[0].min &&
        t.stats[0].max === srcMod.stats[0].max,
    );
    return exact?.modId;
  }
  // Void Flux: map elemental tier (1..8) from top down onto chaos tiers (1..6).
  // 41-45 -> 24-27 (ChaosResist6), 36-40 -> 20-23 (ChaosResist5), ..., 16-20 -> 4-7 (ChaosResist1).
  const srcGroup = spec.sourceGroups.find((g) => srcMod.groups.includes(g));
  if (!srcGroup) return undefined;
  const srcTiers = r.b.normal
    .filter((t) => t.groups.includes(srcGroup) && t.stats.length === 1)
    .sort((a, b) => a.stats[0].min - b.stats[0].min);
  const srcIdx = srcTiers.findIndex((t) => t.modId === sourceModId);
  if (srcIdx < 0) return undefined;
  const offsetFromTop = srcTiers.length - 1 - srcIdx;
  const chaosIdx = Math.max(0, targetTiers.length - 1 - offsetFromTop);
  return targetTiers[chaosIdx]?.modId;
}

function applyFlux(
  r: Rules,
  item: ItemState,
  req: Request,
  spec: FluxSpec,
): Result {
  if (item.rarity !== "Magic" && item.rarity !== "Rare")
    return blocked("Flux применим только к Magic или Rare предметам.");
  if (
    item.affixes.some((a) =>
      r.mods[a.modId]?.groups.includes(spec.targetGroup),
    )
  )
    return blocked("Целевое сопротивление уже присутствует на предмете.");
  const pairs: Array<{ source: ItemState["affixes"][number]; target: string }> =
    [];
  for (const a of item.affixes) {
    if (a.fractured) continue;
    const m = r.mods[a.modId];
    if (!m || !m.groups.some((g) => spec.sourceGroups.includes(g))) continue;
    const target = fluxTargetMod(r, a.modId, spec);
    if (target) pairs.push({ source: a, target });
  }
  if (!pairs.length)
    return blocked("Нет подходящего изменяемого сопротивления для перевода.");
  let chosen: (typeof pairs)[number];
  if (pairs.length === 1 && !req.outcomes.length) {
    chosen = pairs[0];
  } else {
    const ids = pairs.map((p) => p.source.modId);
    if (!req.outcomes.length) return ready("flux", ids);
    if (req.outcomes.length !== 1) return blocked("Лишний исход.");
    const hit = pairs.find((p) => p.source.modId === req.outcomes[0]);
    if (!hit) return blocked("Это сопротивление нельзя перевести.");
    chosen = hit;
  }
  const nextAffixes = item.affixes.map((a) =>
    a === chosen.source
      ? {
          modId: chosen.target,
          ...(a.desecrated ? { desecrated: true } : {}),
          ...(a.crafted ? { crafted: true } : {}),
        }
      : a,
  );
  return applied({ ...item, affixes: nextAffixes });
}

// Orbs share a family across tiers. Essences either upgrade Magic to Rare or
// replace an affix. Everything else keeps its own ID.
export function actionFamily(r: Rules, id: string) {
  const guarantee = r.guaranteed.get(id);
  return (
    orbs.get(id)?.family ??
    (fluxMap.has(id)
      ? "flux"
      : forgemarkSpecs.has(id)
        ? "forgemark"
        : id === "reforge_marks"
          ? "reforge_marks"
          : guarantee
            ? guarantee.upgrade
              ? "upgrade"
              : "replace"
            : r.c.consumables[id] === "desecration"
              ? "bone"
              : id)
  );
}

function evaluate(r: Rules, item: ItemState, req: Request): Result {
  const issue = stateIssue(r, item);
  if (issue) return issue;
  const { id, omens, outcomes } = req;
  const orb = orbs.get(id),
    guarantee = r.guaranteed.get(id),
    flux = fluxMap.get(id),
    forgemark = forgemarkSpecs.get(id);
  const family = actionFamily(r, id);

  // Separate league availability check from rule existence.
  const idAvail = consumableAvailability(id);
  if (idAvail.status === "removed")
    return blocked(idAvail.reason ?? "Расходник удалён из игры.");
  if (idAvail.status === "standard_only" && req.leagueMode === "league")
    return blocked(idAvail.reason ?? "Расходник недоступен в текущей лиге.");

  if (item.mirrored || item.sanctified)
    return blocked("Изменения зеркальной или освящённой вещи запрещены.");

  const double = family === "IncursionDoubleCorrupt";
  const doubleGem = family === "IncursionDoubleCorruptGem";
  const isSacrifice = sacrificeOrbs.has(id);
  const isSiphoner = id === vaalSiphoner;
  const isCorruptedAugment =
    !!item.corrupted && r.c.consumables[id] === "augment";

  if (item.doubleCorrupted) {
    if (!isCorruptedAugment)
      return blocked("Дважды осквернённый предмет нельзя изменять.");
  } else if (item.corrupted) {
    if (
      !double &&
      !doubleGem &&
      !isSacrifice &&
      !isSiphoner &&
      !isCorruptedAugment
    )
      return blocked("После коррапта действие недоступно.");
  } else if (double || doubleGem || isSacrifice || isSiphoner) {
    return blocked("Нужна уже осквернённая вещь.");
  }

  if (
    !["reveal", "choose", "reroll", "reforge", "reforge_marks"].includes(id) &&
    !Object.hasOwn(r.c.consumables, id)
  )
    return unknown("Нет такого расходника в каталоге.");
  if (req.inputs.length && id !== "reforge")
    return blocked("Лишние исходные предметы.");
  if (
    (req.values && family !== "ModValues") ||
    (req.quality !== undefined &&
      !["quality_currency", "catalyst", "jewel_catalyst"].includes(
        r.c.consumables[id],
      ))
  )
    return blocked("Параметры не соответствуют действию.");
  if (
    outcomes.length &&
    (family === "ModValues" ||
      family === "Duplicate" ||
      (!orb &&
        !guarantee &&
        !flux &&
        !forgemark &&
        family !== "bone" &&
        family !== "reforge_marks" &&
        r.c.consumables[id] !== "augment" &&
        r.c.consumables[id] !== "quality_currency" &&
        !["reveal", "reroll", "choose"].includes(id)))
  )
    return blocked("Лишний исход.");

  const effects = omenEffects(r, family, omens, req.leagueMode);
  if ("status" in effects) return effects;
  const { has } = effects;

  if (["reveal", "reroll", "choose"].includes(id)) return reveal(r, item, req);
  if (item.hidden)
    return blocked("Сначала завершите раскрытие скрытого свойства.");

  if (id === "reforge_marks") return resolveReforgeMarks(r, item, req);
  if (forgemark) return applyForgemark(r, item, req, forgemark);
  if (item.forgemarks?.length)
    return blocked(
      "На предмете есть нераскрытые метки кузни — добавьте следующую метку или перекуйте на Reforging Bench.",
    );

  if (isSiphoner) {
    if (item.rarity !== "Rare" || !r.jewellery)
      return blocked("Vaal Siphoner применим только к осквернённым редким украшениям.");
    return unknown(
      "Vaal Siphoner требует набития порога убийств и отложенно изменяет модификаторы — проверьте результат вручную.",
    );
  }
  if (isSacrifice) {
    const matches = sacrificeOrbs.get(id)!;
    if (!matches(r) || item.rarity !== "Rare")
      return blocked("Сфера жертвоприношения не подходит классу или редкости предмета.");
    if (!item.corruption)
      return blocked("Для улучшения требуется уже имеющееся зачарование коррапта.");
    if (!item.affixes.some((a) => !a.fractured))
      return blocked("Нет снимаемого модификатора в качестве жертвы.");
    return unknown(
      "Улучшение зачарования коррапта с потерей случайного свойства требует ручной проверки результата.",
    );
  }

  if (flux) return applyFlux(r, item, req, flux);

  if (!orb && !guarantee && family !== "bone")
    return applyAuxiliary(r, item, req);

  const { rarity } = item;
  if (family === "Duplicate") {
    if (!r.equipment) return blocked("Зеркало требует экипируемую вещь.");
    return applied({ ...item, mirrored: true }, { preservesOriginal: true });
  }
  if (family === "UpgradeRandomly") {
    if (rarity !== "Normal" || r.gem)
      return blocked("Для Orb of Chance нужна обычная база.");
    if (item.chanceEligible === undefined)
      return unknown(
        "Нужно подтвердить наличие доступной уникальной версии этой базы.",
      );
    if (!item.chanceEligible)
      return blocked("Нет доступной уникальной версии.");
    const options = has("ChanceAncientOrb")
      ? ["unique-class"]
      : ["unique", has("ChanceNotDestroy") ? "unchanged" : "destroyed"];
    if (!outcomes.length) return ready("chance", options);
    if (outcomes.length !== 1 || !options.includes(outcomes[0]))
      return blocked("Недопустимый исход Orb of Chance.");
    return outcomes[0] === "unchanged"
      ? applied(item)
      : { status: "terminal", outcome: outcomes[0] };
  }
  if (doubleGem) {
    if (!r.gem)
      return blocked("Crystallised Corruption применим только к осквернённому камню умения.");
    const options = ["modified", "destroyed"];
    if (!outcomes.length) return ready("corrupt", options);
    if (outcomes.length !== 1 || !options.includes(outcomes[0]))
      return blocked("Недопустимый исход осквернения камня.");
    return { status: "terminal", outcome: outcomes[0] };
  }
  if (family === "Corrupt" || double || family === "IncursionCorruptTablet") {
    if (
      (double && !(r.equipment || r.jewel)) ||
      r.tablet !== (family === "IncursionCorruptTablet")
    )
      return blocked("Расходник не подходит классу.");
    const options = [...r.corrupted].filter(
      (x) =>
        r.mods[x].required_level <= (item.ilvl ?? 0) &&
        (!double || x !== item.corruption),
    );
    if (!has("VaalRemoveDoNothingOutcome") && !double)
      options.push("unchanged");
    if (double) options.push("destroyed");
    // Other outcomes require re-import, never infer an unchanged item from missing data.
    options.push("modified");
    if (!outcomes.length) return ready("corrupt", options);
    const [result] = outcomes;
    if (outcomes.length !== 1 || !options.includes(result))
      return blocked("Недопустимый исход коррапта.");
    if (result === "destroyed" || result === "modified")
      return { status: "terminal", outcome: result };
    if (double && item.corruption) {
      // Preserve the first corruption enchantment when double-corrupting!
      return applied({
        ...item,
        corrupted: true,
        doubleCorrupted: true,
        secondCorruption: result === "unchanged" ? undefined : result,
        secondCorruptionValues: undefined,
      });
    }
    return applied({
      ...item,
      corrupted: true,
      doubleCorrupted: double,
      corruption: result === "unchanged" ? item.corruption : result,
      corruptionValues:
        result === "unchanged" ? item.corruptionValues : undefined,
    });
  }
  if (r.gem) return blocked("У камня нет обычных аффиксов.");
  if (family === "ModValues") return divineOrb(r, item, req, effects);
  return changeAffixes(
    r,
    item,
    req,
    effects,
    family,
    orb?.minimum ?? (id.endsWith("High") ? 40 : 0),
  );
}

function changeAffixes(
  r: Rules,
  item: ItemState,
  req: Request,
  effects: OmenEffects,
  family: string,
  minimum: number,
): Result {
  const { id, outcomes } = req;
  const { side, lich, has } = effects;
  const { rarity, affixes } = item;
  const rare = rarity === "Rare",
    magic = rarity === "Magic";
  const guarantee = r.guaranteed.get(id);
  if (item.ilvl === null || item.ilvl < minimum)
    return blocked("Минимальный уровень предмета — " + minimum + ".");
  if (
    (family === "UpgradeToMagic" && rarity !== "Normal") ||
    (["AddModToMagic", "UpgradeMagicToRare", "upgrade"].includes(family) &&
      !magic) ||
    (family === "UpgradeToRare" && rare) ||
    (family === "RemoveMod" && !magic && !rare) ||
    (["AddModToRare", "RerollRare", "FractureRare", "bone", "replace"].includes(
      family,
    ) &&
      !rare)
  )
    return blocked("Не подходит текущая редкость предмета.");
  const upgrade = ["UpgradeMagicToRare", "UpgradeToRare", "upgrade"].includes(
    family,
  );
  if (upgrade) {
    const reason = rareIssue(r, item);
    if (reason) return reason;
  }
  let next = { ...item };
  if (upgrade) next.rarity = "Rare";
  if (family === "UpgradeToMagic") next.rarity = "Magic";
  let index = 0;
  const finish = (): Result =>
    index === outcomes.length ? applied(next) : blocked("Лишний исход.");
  if (family === "FractureRare") {
    const ids = affixes.filter((a) => !isAbyss(r, a)).map((a) => a.modId);
    if (affixes.some((a) => a.fractured) || ids.length < 4)
      return blocked(
        "Нужны четыре закрепляемых свойства и ни одного закреплённого.",
      );
    if (!outcomes.length) return ready("fracture", ids);
    const modId = outcomes[index++];
    if (!ids.includes(modId)) return blocked("Свойство нельзя закрепить.");
    next.affixes = affixes.map((a) =>
      a.modId === modId ? { ...a, fractured: true } : a,
    );
    return finish();
  }
  if (has("ExaltConsumeQuality")) {
    const catQ = r.dualQuality ? (item.catalystQuality ?? 0) : item.quality;
    if (!item.catalyst || !catQ)
      return blocked("Нет качества от катализатора.");
    if (r.dualQuality) {
      next.catalystQuality = 0;
    } else {
      next.quality = 0;
    }
    next.catalyst = undefined;
  }

  // Pre-check Crafted limit BEFORE replacement! In PoE 2, Perfect/Corrupted Essences,
  // Alloys and Liquids cannot override an already-filled Crafted slot.
  if (guarantee) {
    const cap = limits(r, next);
    const existingCrafted = next.affixes.filter((a) => crafted(a)).length;
    if (existingCrafted >= cap.crafted)
      return blocked(
        `Лимит Crafted-свойств уже занят (${existingCrafted}/${cap.crafted}). Освободите Crafted-слот или добавьте Astrid's Creativity.`,
      );
    // Essence of the Breach after an already-existing fracture is described in 1.0 guides
    // with medium confidence: check Crafted cap, prefix space & removable victim first,
    // then return unknown instead of silently allowing or globally removing forced-fracture bans.
    if (
      id === BREACH_ESSENCE &&
      next.affixes.some((a) => a.fractured)
    ) {
      if (next.affixes.some((a) => a.modId === "EssenceBreach"))
        return blocked("Свойство Essence of the Breach уже присутствует.");
      const victims = next.affixes.filter(
        (a) =>
          !a.fractured &&
          (!side || r.mods[a.modId].generation_type === side),
      );
      const canFitPrefix = victims.some((v) => {
        const after = {
          ...next,
          affixes: next.affixes.filter((a) => a !== v),
        };
        return !combinationIssue(r, {
          ...after,
          affixes: [
            ...after.affixes,
            { modId: "EssenceBreach", via: id, crafted: true, fractured: true },
          ],
        });
      });
      if (!canFitPrefix)
        return blocked("Нет свободного префикса или подходящей жертвы для Essence of the Breach.");
      return unknown(
        "Применимость Essence of the Breach после уже состоявшейся фрактуры описана в гайдах 1.0 со средней уверенностью — подтвердите комбинацию в клиенте (лимит Crafted и префикс свободны).",
      );
    }
  }

  const guaranteed = (state: ItemState) =>
    guarantee!.mods.filter((modId) => {
      const a = { modId, via: id, crafted: true };
      if (forcedFracture(r, a) && state.affixes.some((x) => x.fractured))
        return false;
      return !combinationIssue(r, { ...state, affixes: [...state.affixes, a] });
    });
  const hiddenSides = (state: ItemState) =>
    (["prefix", "suffix"] as const).filter(
      (s) =>
        (!side || s === side) &&
        (pool(r, state, r.desecrated, minimum, s, lich[0]).length ||
          (!lich.length &&
            pool(r, state, effectiveNormalIds(r, state), minimum, s).length)),
    );
  let remove = ["RemoveMod", "RerollRare", "replace"].includes(family);
  if (family === "bone") {
    if (!r.b.mechanisms?.desecrated)
      return r.b.pages.length
        ? blocked("Десекрация недоступна на этой базе.")
        : unknown("Нет таблицы десекрации.");
    if (
      !r.bone ||
      !["", "Low", "High"].some(
        (s) => currency("AbyssalBenchTicket" + r.bone + s) === id,
      )
    )
      return id.endsWith("Breach")
        ? unknown("Особый пул Breach не проверен.")
        : blocked("Нужна другая кость.");
    if (id.endsWith("Low") && item.ilvl > 64)
      return blocked("Максимальный уровень предмета — 64.");
    if (affixes.some((a) => isAbyss(r, a)))
      return blocked("Уже есть десекрированное свойство.");
    if (lich.length && !["Weapon", "Jewellery"].includes(r.bone))
      return blocked("Гарантия лича доступна для оружия и украшений.");
    if (affixes.some((a) => r.mods[a.modId].groups.includes("EssenceAbyss")))
      return unknown("Не проверено повышение тира меткой Бездны.");
    const cap = limits(r, item);
    remove = affixes.length === cap.prefix + cap.suffix;
  }
  if (remove) {
    const count = has("AnnulRemoveTwoMods") ? 2 : 1;
    for (let i = 0; i < count; i++) {
      const after = (modId: string) => ({
        ...next,
        affixes: next.affixes.filter((a) => a.modId !== modId),
      });
      let candidates = next.affixes.filter(
        (a) =>
          !a.fractured &&
          (!side ||
            family === "bone" ||
            r.mods[a.modId].generation_type === side) &&
          (!has("AnnulRemoveAbyssMod") || isAbyss(r, a)),
      );
      if (has("ChaosLowestLevelMod")) {
        const lowest = Math.min(
          ...candidates.map((a) => r.mods[a.modId].required_level),
        );
        candidates = candidates.filter(
          (a) => r.mods[a.modId].required_level === lowest,
        );
      }
      const ids = candidates
        .map((a) => a.modId)
        .filter((x) =>
          family === "replace"
            ? guaranteed(after(x)).length
            : family === "bone"
              ? hiddenSides(after(x)).length
              : family === "RerollRare"
                ? pool(
                    r,
                    after(x),
                    effectiveNormalIds(r, after(x)),
                    minimum,
                  ).length
                : true,
        );
      if (ids.length < count - i)
        return blocked("Нет подходящих свойств для удаления или замены.");
      if (index === outcomes.length) return ready("remove", ids);
      const modId = outcomes[index++];
      if (!ids.includes(modId)) return blocked("Это свойство нельзя удалить.");
      next = after(modId);
    }
    if (family === "RemoveMod") return finish();
  }
  if (family === "bone") {
    const sides = hiddenSides(next);
    if (!sides.length)
      return blocked("Нет места или подходящего свойства для десекрации.");
    if (index === outcomes.length) return ready("hide", sides);
    const picked = outcomes[index++];
    const selected = sides.find((x) => x === picked);
    if (!selected) return blocked("Недоступная сторона десекрации.");
    next.hidden = { side: selected, minimum, lich: lich[0] };
    return finish();
  }
  if (guarantee) {
    const ids = guaranteed(next);
    if (!ids.length)
      return blocked("Конфликт семейства, закрепления или лимита мест.");
    if (ids.length > 1 && index === outcomes.length)
      return ready("guarantee", ids);
    const modId = ids.length === 1 ? ids[0] : outcomes[index++];
    if (!ids.includes(modId)) return blocked("Расходник не даёт это свойство.");
    const a = { modId, via: id, crafted: true };
    next.affixes = [
      ...next.affixes,
      {
        ...a,
        ...(forcedFracture(r, a) ? { fractured: true } : {}),
      },
    ];
    return finish();
  }
  return addRolls(r, next, family, minimum, effects, outcomes.slice(index));
}

function addRolls(
  r: Rules,
  next: ItemState,
  family: string,
  minimum: number,
  { has, side }: OmenEffects,
  outcomes: string[],
): Result {
  let index = 0;
  if (family === "UpgradeToRare")
    next.affixes = next.affixes.filter((a) => a.fractured);
  const count =
    family === "UpgradeToRare"
      ? 4 - next.affixes.length
      : has("ExaltAddTwoMods")
        ? 2
        : 1;
  for (let i = 0; i < count; i++) {
    let addSide = family === "RerollRare" ? undefined : side;
    const cap = limits(r, next);
    const free = side
      ? cap[side] -
        next.affixes.filter((a) => r.mods[a.modId].generation_type === side)
          .length
      : cap.prefix + cap.suffix - next.affixes.length;
    if (family === "UpgradeToRare" && side && free <= 0)
      addSide = side === "prefix" ? "suffix" : "prefix";
    if (family !== "UpgradeToRare" && free < count - i)
      return blocked("Недостаточно свободных мест для добавления.");
    const ids = pool(
      r,
      next,
      effectiveNormalIds(r, next),
      minimum,
      addSide,
    );
    if (!ids.length) return blocked("Нет совместимых модификаторов.");
    if (index === outcomes.length) return ready("add", ids);
    const modId = outcomes[index++];
    if (!ids.includes(modId))
      return blocked("Модификатор недоступен на этом шаге.");
    next.affixes = [...next.affixes, { modId }];
  }
  return index === outcomes.length ? applied(next) : blocked("Лишний исход.");
}

export function actionValidated(
  r: Rules,
  item: ItemState,
  req: Request,
) {
  const result = evaluate(r, item, req);
  if (result.status === "applied") {
    const problem = stateIssue(r, result.item);
    if (problem) return problem;
  }
  if (result.status !== "applied" && result.status !== "terminal")
    return result;
  const consumed = [...(r.c.consumables[req.id] ? [req.id] : []), ...req.omens];
  if (req.id === "reforge")
    return {
      ...result,
      consumed,
      consumedBases: [item, ...req.inputs].map((x) => x.baseId),
    };
  return { ...result, consumed };
}

export function action(
  r: Rules,
  item: ItemState,
  input: z.input<typeof actionRequest>,
) {
  const req = actionRequest.parse(input);
  return actionValidated(r, item, req);
}

// Single omens, pairs, and compatible triples (e.g. direction + Greater + Catalysing Exaltation)
// that the rules accept for this action on this item. Excludes discontinued/Standard-only omens by default.
export function omenOptions(
  r: Rules,
  item: ItemState,
  id: string,
  options: { includeLegacy?: boolean } = {},
) {
  const includeLegacy = options.includeLegacy ?? false;
  const leagueMode = includeLegacy ? "standard" : "league";
  const family = actionFamily(r, id);
  const ids = (Object.hasOwn(triggers, family) ? triggers[family] : [])
    .map((x) => currency("OmenOn" + x))
    .filter(
      (x) =>
        r.c.consumables[x] === "omen" &&
        (includeLegacy || consumableAvailability(x).status === "league"),
    );
  const sets: string[][] = ids.map((x) => [x]);
  for (let i = 0; i < ids.length; i++) {
    for (let j = i + 1; j < ids.length; j++) {
      sets.push([ids[i], ids[j]]);
      for (let k = j + 1; k < ids.length; k++) {
        sets.push([ids[i], ids[j], ids[k]]);
      }
    }
  }
  return sets.filter((omens) =>
    ["ready", "applied", "terminal"].includes(
      actionValidated(r, item, {
        id,
        omens,
        outcomes: [],
        inputs: [],
        leagueMode,
      }).status,
    ),
  );
}

export function availableActions(
  r: Rules,
  item: ItemState,
  options: { includeLegacy?: boolean } = {},
) {
  const includeLegacy = options.includeLegacy ?? false;
  const leagueMode = includeLegacy ? "standard" : "league";
  const ids = [
    ...orbs.keys(),
    ...fluxMap.keys(),
    ...forgemarkSpecs.keys(),
    ...r.guaranteed.keys(),
    ...auxiliaryActions(r),
    "reveal",
    "choose",
    "reroll",
    "reforge_marks",
  ];
  if (r.bone)
    for (const suffix of ["", "Low", "High"])
      ids.push(currency("AbyssalBenchTicket" + r.bone + suffix));
  return ids
    .filter((id) => {
      if (!includeLegacy && consumableAvailability(id).status !== "league")
        return false;
      const result = actionValidated(r, item, {
        id,
        omens: [],
        outcomes: [],
        inputs: [],
        leagueMode,
      });
      return (
        (result.status === "ready" && result.step !== "inputs") ||
        result.status === "applied" ||
        result.status === "terminal"
      );
    })
    .map((id) => ({ id, name: r.c.data.base_items[id]?.name ?? id }));
}
