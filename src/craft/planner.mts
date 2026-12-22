import { z } from "zod";
import {
  action,
  actionFamily,
  availableActions,
  omenOptions,
} from "./actions.mts";
import {
  contributingModsForTotal,
  evaluateGoal,
  goalProgress,
  type Objective,
} from "./objective.mts";
import {
  canCompileMdp,
  computeVictimBreakdown,
  solveCraftMdp,
  type StepTimelineEntry,
  type VictimOutcome,
} from "./mdp.mts";
import {
  ODDS_ENGINE_VERSION,
  actionOdds,
  budgetAttemptOdds,
  enumerateAction,
  expectedRepeatCost,
  fillRolls,
  isGoalBricked,
  modelledFamilies,
  random,
  sampleAction,
  unfinishedBounds,
  wilsonInterval,
  type ConfidenceInterval,
  type OddsSource,
  type RiskMetrics,
  type UnfinishedBounds,
} from "./odds.mts";
import {
  actionCost,
  baseReplacementCost,
  priceSheetSchema,
  type CostBreakdown,
  type PriceSheet,
} from "./pricing.mts";
import { calculateItem } from "./properties.mts";
import {
  activeInfluenceTags,
  currency,
  influenceMechanicToRune,
  influenceTagForMod,
  isSocketBound,
  limits as slotLimits,
  remainingSlots,
  type ItemState,
  type Rules,
  type Side,
} from "./rules.mts";
import { plainText } from "../item-text.mts";

const CATALYSING_OMEN = currency("OmenOnExaltConsumeQuality");

export const craftLimitsSchema = z.strictObject({
  // Consumable IDs excluded by the player.
  excludedConsumables: z.array(z.string()).default([]),
  // Optional stock limits per consumable ID (undefined = unlimited).
  consumableCaps: z.record(z.string(), z.int().nonnegative()).default({}),
  // Allow recommending a base replacement restart branch.
  allowRestart: z.boolean().default(true),
  // Allow legacy / Standard-only consumables (discontinued omens, Vertebrae). False by default for active league.
  includeLegacyConsumables: z.boolean().default(false),
  // Allow conservative interval weight estimation for partial-weight PoE2DB pools (Bow, Ring, Amulet, Wand, etc.).
  allowIntervalWeights: z.boolean().default(true),
  // Deferred budget mode: undefined means no monetary limit (default).
  budget: z.number().positive().optional(),
  // Search and simulation bounds.
  maxDepth: z.int().min(1).max(16).default(6),
  maxNodes: z.int().min(50).max(50000).default(1500),
  timeoutMs: z.int().min(50).max(30000).default(2500),
  samples: z.int().min(40).max(20000).default(240),
  verifySamples: z.int().min(40).max(20000).default(400),
  seed: z.int().default(17),
});

export type CraftLimits = z.infer<typeof craftLimitsSchema>;

export type PlannedStep = {
  kind: "action" | "stop" | "restart";
  actionId?: string;
  name: string;
  omens: string[];
  omenNames: string[];
  outcomes?: string[];
  consumables: string[];
  expectedEffect: string;
  stepCost: CostBreakdown;
  stepChance: number;
  stepProgress: number;
  risk: RiskMetrics;
  source: OddsSource;
  victims?: VictimOutcome[];
  isAuxiliary?: boolean;
};

export type PlanBranch = {
  condition: string;
  probability: number;
  nextAction: string;
  actionId?: string;
  omens?: string[];
  expectedEffect: string;
  riskNote?: string;
};

export type PlanCostSummary = {
  stepCost: number;
  attemptCost: number;
  completedAttemptCost?: number;
  expectedTotalCost: number | null;
  expectedToStop: number;
  complete: boolean;
  missingItems: string[];
  baseIncluded: boolean;
  missSalvageIncluded?: boolean;
  budget?: {
    budget: number;
    attempts: number;
    budgetSuccess: number;
    exhaustionChance: number;
    successfulMeanCost: number | null;
    successfulP50Cost: number | null;
  };
};

export type CraftPlan = {
  id: string;
  name: string;
  description: string;
  version: string;
  catalogPatch: string;
  nextStep: PlannedStep;
  branches: PlanBranch[];
  stopCondition: string;
  deviationAdvice: string;
  attemptSuccess: number;
  horizonSuccess?: number;
  conditionalSuccess?: number;
  ci: ConfidenceInterval;
  unfinishedBounds?: UnfinishedBounds;
  weightBounds?: { low: number; high: number };
  missingWeightMods?: string[];
  stepsPreview?: StepTimelineEntry[];
  solverKind?: "mdp" | "exact_step" | "simulation" | "auxiliary" | "reveal";
  runs: number;
  completed: number;
  unfinished: number;
  unknownRuns?: number;
  successes: number;
  source: OddsSource;
  risk: RiskMetrics;
  exactFirstStepBrick?: number;
  wantedRate: number;
  unwantedRate: number;
  expectedSteps: number;
  cost: PlanCostSummary;
  restartsAllowed: boolean;
  accuracyLabel:
    | "точный расчёт"
    | "интервальная оценка"
    | "оценка симуляцией"
    | "лучший из найденных"
    | "ручной выбор";
  limitations: string[];
};

export type DesecrationGuidance = {
  boneId: string;
  boneName: string;
  targetSide?: Side;
  directionOmen?: { id: string; name: string; needed: boolean; reason: string };
  lichOmen?: { id: string; name: string; faction: string };
  echoesNote: string;
  removalCost: { label: string; cost: CostBreakdown } | null;
  warning?: string;
};

export type UnmodelledActionNote = {
  id: string;
  name: string;
  reason: string;
};

export type RevealChoiceVerdict = {
  modId: string;
  label: string;
  status: "met" | "pending" | "blocked" | "unknown";
  reason: string;
  hits: number;
  need: number;
  wanted: number;
  unwanted: number;
  preservesProtected: boolean;
  removalCost: { label: string; cost: CostBreakdown } | null;
  blockedWeight: number;
};

export type RevealDecision = {
  side: Side;
  canReroll: boolean;
  hasSufficientOption: boolean;
  recommendReroll: boolean;
  rerollNote?: string;
  choices: RevealChoiceVerdict[];
};

export type PlanResult = {
  status: "met" | "planned" | "partial" | "blocked" | "unknown";
  reason: string;
  plans: CraftPlan[];
  craftTips?: string[];
  revealDecision?: RevealDecision;
  desecrationGuide?: DesecrationGuidance;
  unmodelledActions: UnmodelledActionNote[];
  searchStats: {
    exploredStates: number;
    elapsedMs: number;
    timedOut: boolean;
    limitReached: boolean;
    cancelled: boolean;
    seed: number;
    verifySeed: number;
    engineVersion: string;
    catalogPatch: string;
  };
  missingData?: string[];
};

// Canonical state key preserving everything that changes legality, cost,
// probabilities, thresholds, or utility (never collapses affix families to counts).
export function canonicalStateKey(
  item: ItemState,
  includeValues: boolean,
  stock?: Record<string, number>,
): string {
  const affixes = [...item.affixes]
    .sort((a, b) => a.modId.localeCompare(b.modId))
    .map((a) => [
      a.modId,
      a.via ?? "",
      a.crafted ? 1 : 0,
      a.fractured ? 1 : 0,
      a.desecrated ? 1 : 0,
      includeValues ? (a.values ?? null) : null,
    ]);
  const stockPart =
    stock && Object.keys(stock).length
      ? Object.entries(stock).sort(([a], [b]) => a.localeCompare(b))
      : undefined;
  return JSON.stringify([
    item.baseId,
    item.ilvl,
    item.rarity,
    item.quality,
    item.catalyst ?? "",
    item.catalystQuality ?? 0,
    item.sockets,
    item.skillSockets ?? 0,
    item.augments,
    item.corrupted ? 1 : 0,
    item.doubleCorrupted ? 1 : 0,
    item.mirrored ? 1 : 0,
    item.sanctified ? 1 : 0,
    item.hidden ?? null,
    item.forgemarks ?? null,
    includeValues ? (item.implicitValues ?? null) : null,
    affixes,
    stockPart,
  ]);
}

function goalHasValueThresholds(goal: Objective) {
  return goal.some((g) =>
    g.choices.some(
      (c) =>
        c.kind === "total" ||
        (c.kind === "mod" && c.minimum.some((v) => v !== null)),
    ),
  );
}

type TargetSummary = {
  targetMods: Set<string>;
  targetSides: Set<Side>;
  targetMinLevel: number;
  hasTotals: boolean;
  hasValueMins: boolean;
  needsFracture: boolean;
  openSlotNeeds: { prefix: number; suffix: number };
  wantedResGroups: Set<string>;
};

const RES_TOTAL_TO_GROUP: Record<string, string> = {
  fire: "FireResistance",
  cold: "ColdResistance",
  lightning: "LightningResistance",
  chaos: "ChaosResistance",
};

function summarizeGoalGroups(
  r: Rules,
  goal: Objective,
  skipMet?: boolean[],
  ilvl = 100,
): TargetSummary {
  const targetMods = new Set<string>();
  const targetSides = new Set<Side>();
  const wantedResGroups = new Set<string>();
  let hasTotals = false;
  let hasValueMins = false;
  let needsFracture = false;
  let targetMinLevel = Infinity;
  const openSlotNeeds = { prefix: 0, suffix: 0 };

  let reqIndex = 0;
  for (const g of goal) {
    if (g.priority !== "required") continue;
    const isMet = skipMet?.[reqIndex] ?? false;
    reqIndex++;
    if (isMet) continue;
    for (const c of g.choices) {
      if (c.kind === "open_slot") {
        openSlotNeeds[c.side] = Math.max(openSlotNeeds[c.side], c.min);
        continue;
      }
      if (c.kind === "total") {
        hasTotals = true;
        if (RES_TOTAL_TO_GROUP[c.field])
          wantedResGroups.add(RES_TOTAL_TO_GROUP[c.field]);
        const contrib = contributingModsForTotal(r, c.field, ilvl);
        for (const id of contrib.modIds) targetMods.add(id);
        for (const s of contrib.sides) targetSides.add(s);
        if (contrib.minLevel > 0 && contrib.minLevel < targetMinLevel)
          targetMinLevel = contrib.minLevel;
        continue;
      }
      if (c.fractured) needsFracture = true;
      if (c.minimum.some((v) => v !== null)) hasValueMins = true;
      const tier = r.b.normal.find((t) => t.modId === c.modId);
      const ids =
        c.better && tier?.tierByLevel
          ? r.b.normal
              .filter(
                (t) =>
                  t.family === tier.family &&
                  t.side === tier.side &&
                  t.tierByLevel &&
                  t.tierByLevel <= tier.tierByLevel!,
              )
              .map((t) => t.modId)
          : [c.modId];
      for (const id of ids) {
        targetMods.add(id);
        const m = r.mods[id];
        if (m) {
          if (m.required_level < targetMinLevel)
            targetMinLevel = m.required_level;
          if (m.generation_type === "prefix" || m.generation_type === "suffix")
            targetSides.add(m.generation_type);
          for (const grp of m.groups) {
            if (Object.values(RES_TOTAL_TO_GROUP).includes(grp))
              wantedResGroups.add(grp);
          }
        }
      }
    }
  }
  return {
    targetMods,
    targetSides,
    targetMinLevel: Number.isFinite(targetMinLevel) ? targetMinLevel : 0,
    hasTotals,
    hasValueMins,
    needsFracture,
    openSlotNeeds,
    wantedResGroups,
  };
}

// Prove whether purely rerolling non-fractured explicit rolls via Divine Orb
// can satisfy EVERY mandatory group simultaneously (never use `.some()`!).
export function canReachGoalByDivine(
  r: Rules,
  item: ItemState,
  goal: Objective,
): boolean {
  const hasRerollable = item.affixes.some(
    (a) => !a.fractured && r.mods[a.modId]?.stats.some((s) => s.min !== s.max),
  );
  if (!hasRerollable) return false;
  const cur = goalProgress(r, item, goal);
  if (!cur || cur.met) return false;
  const maxRolled: ItemState = {
    ...item,
    affixes: item.affixes.map((a) =>
      a.fractured
        ? a
        : {
            ...a,
            values: r.mods[a.modId].stats.map((s) => s.max),
          },
    ),
  };
  const best = goalProgress(r, maxRolled, goal);
  return !!best?.met;
}

function isAllowed(
  consumables: string[],
  excluded: Set<string>,
  stock: Record<string, number>,
) {
  const needed = new Map<string, number>();
  for (const id of consumables) {
    if (excluded.has(id)) return false;
    needed.set(id, (needed.get(id) ?? 0) + 1);
  }
  for (const [id, qty] of needed) {
    if (Object.hasOwn(stock, id) && stock[id] < qty) return false;
  }
  return true;
}

function consumeStock(
  stock: Record<string, number>,
  consumables: string[],
): Record<string, number> {
  if (!Object.keys(stock).length) return stock;
  const next = { ...stock };
  for (const id of consumables) {
    if (Object.hasOwn(next, id)) next[id] = Math.max(0, next[id] - 1);
  }
  return next;
}

function actionLabel(r: Rules, id: string, omens: string[]) {
  const base =
    id === "choose"
      ? "Выбор десекрации"
      : id === "reroll"
        ? "Переброс десекрации (Echoes)"
        : (r.c.data.base_items[id]?.name ?? id);
  if (!omens.length) return base;
  return (
    base +
    " + " +
    omens.map((o) => r.c.data.base_items[o]?.name ?? o).join(" + ")
  );
}

function describeEffect(r: Rules, id: string, omens: string[]) {
  const fam = actionFamily(r, id);
  const omenDesc = omens.length
    ? " с " + omens.map((o) => r.c.data.base_items[o]?.name ?? o).join(", ")
    : "";
  switch (fam) {
    case "UpgradeToMagic":
      return `Подготовительный шаг: повысить редкость до Magic и добавить первый аффикс${omenDesc}.`;
    case "AddModToMagic":
      return `Добавить второе свойство магической вещи${omenDesc}.`;
    case "UpgradeMagicToRare":
      return `Повысить редкость с Magic до Rare и добавить свойство${omenDesc}.`;
    case "UpgradeToRare":
      return `Повысить редкость до Rare с четырьмя случайными свойствами${omenDesc}.`;
    case "AddModToRare":
      return `Добавить случайное свойство редкой вещи без удаления текущих${omenDesc}.`;
    case "RerollRare":
      return `Заменить одно случайное свойство редкой вещи новым${omenDesc}.`;
    case "RemoveMod":
      return `Освободить слот удалением случайного свойства${omenDesc}.`;
    case "FractureRare":
      return `Закрепить одно из текущих свойств, защитив его от дальнейших замен${omenDesc}.`;
    case "ModValues":
      return `Перебросить числовые значения незакреплённых свойств в пределах тиров${omenDesc}.`;
    case "upgrade":
      return `Повысить редкость до Rare с гарантированным Crafted-свойством сущности${omenDesc}.`;
    case "replace":
      return `Заменить случайное свойство гарантированным Crafted-модификатором${omenDesc}.`;
    case "flux":
      return `Перевести подходящее стихийное сопротивление в нужный элемент без уничтожения других модов.`;
    default:
      return `Применить ${r.c.data.base_items[id]?.name ?? id}${omenDesc}.`;
  }
}

// Detect strictly redundant omens (identical outcome pool & probability distribution to omitting the omen).
export function isRedundantOmen(
  r: Rules,
  item: ItemState,
  id: string,
  omens: string[],
): boolean {
  if (!omens.length) return false;
  const fam = actionFamily(r, id);
  const free = remainingSlots(r, item);
  const removable = item.affixes.filter((a) => !a.fractured);
  const remAffixesP = removable.filter(
    (a) => r.mods[a.modId]?.generation_type === "prefix",
  );
  const remAffixesS = removable.filter(
    (a) => r.mods[a.modId]?.generation_type === "suffix",
  );
  const remPrefixes = remAffixesP.length;
  const remSuffixes = remAffixesS.length;

  for (const omen of omens) {
    if (fam === "AddModToRare" || fam === "UpgradeMagicToRare") {
      if (
        (omen.endsWith("AddPrefixes") || omen.endsWith("RegalPrefix")) &&
        free.suffix === 0
      )
        return true;
      if (
        (omen.endsWith("AddSuffixes") || omen.endsWith("RegalSuffix")) &&
        free.prefix === 0
      )
        return true;
    }
    if (fam === "RemoveMod" || fam === "RerollRare" || fam === "replace") {
      if (
        (omen.endsWith("Prefix") || omen.endsWith("Prefixes")) &&
        remSuffixes === 0 &&
        remPrefixes > 0
      )
        return true;
      if (
        (omen.endsWith("Suffix") || omen.endsWith("Suffixes")) &&
        remPrefixes === 0 &&
        remSuffixes > 0
      )
        return true;
    }
    if (fam === "bone") {
      if (
        omen.endsWith("AddPrefixes") &&
        free.prefix > 0 &&
        free.suffix === 0
      )
        return true;
      if (
        omen.endsWith("AddSuffixes") &&
        free.suffix > 0 &&
        free.prefix === 0
      )
        return true;
    }
  }

  // Omen of Light (`OmenOnAnnulRemoveAbyssMod`) is redundant when the sole removable mod is already desecrated.
  if (
    fam === "RemoveMod" &&
    omens.includes(currency("OmenOnAnnulRemoveAbyssMod")) &&
    removable.length <= 1 &&
    removable.every((a) => a.desecrated || r.desecrated.has(a.modId))
  ) {
    return true;
  }

  // Omen of Whittling (`OmenOnChaosLowestLevelMod`) redundancy checks:
  // 1) <= 1 candidate on the targeted side, 2) all candidates share the exact same required_level,
  // 3) paired with Sinistral/Dextral Erasure when undirected Whittling already isolates the exact same victim(s).
  const whittleOmen = currency("OmenOnChaosLowestLevelMod");
  if (fam === "RerollRare" && omens.includes(whittleOmen)) {
    const hasChaosP = omens.includes(currency("OmenOnChaosPrefix"));
    const hasChaosS = omens.includes(currency("OmenOnChaosSuffix"));
    const sideRem = hasChaosP
      ? remAffixesP
      : hasChaosS
        ? remAffixesS
        : removable;
    if (sideRem.length <= 1) return true;
    const sideLvls = sideRem.map((a) => r.mods[a.modId]?.required_level ?? 0);
    const sideMin = Math.min(...sideLvls);
    const sideMax = Math.max(...sideLvls);
    if (sideMin === sideMax) return true;

    if ((hasChaosP || hasChaosS) && removable.length >= 2) {
      const globalMin = Math.min(
        ...removable.map((a) => r.mods[a.modId]?.required_level ?? 0),
      );
      const globalLowest = removable.filter(
        (a) => (r.mods[a.modId]?.required_level ?? 0) === globalMin,
      );
      const sideLowest = sideRem.filter(
        (a) => (r.mods[a.modId]?.required_level ?? 0) === sideMin,
      );
      if (
        globalLowest.length === sideLowest.length &&
        globalLowest.every((a) => sideLowest.includes(a))
      ) {
        return true;
      }
    }
  }

  return false;
}

function stripRedundantOmens(
  r: Rules,
  item: ItemState,
  id: string,
  omens: string[],
): string[] {
  if (!omens.length || !isRedundantOmen(r, item, id, omens)) return omens;
  if (omens.length === 2) {
    if (!isRedundantOmen(r, item, id, [omens[0]])) return [omens[0]];
    if (!isRedundantOmen(r, item, id, [omens[1]])) return [omens[1]];
  }
  return [];
}

type CandidateAction = {
  id: string;
  omens: string[];
  consumables: string[];
};

function candidateActionsFor(
  r: Rules,
  item: ItemState,
  excluded: Set<string>,
  stock: Record<string, number>,
  targets: TargetSummary,
  includeLegacy: boolean,
): { modelled: CandidateAction[]; unmodelled: UnmodelledActionNote[] } {
  const modelled: CandidateAction[] = [];
  const unmodelled: UnmodelledActionNote[] = [];
  const leagueMode = includeLegacy ? "standard" : "league";

  for (const { id, name } of availableActions(r, item, { includeLegacy })) {
    const fam = actionFamily(r, id);
    if (!modelledFamilies.has(fam)) {
      unmodelled.push({
        id,
        name,
        reason:
          "Вероятности исходов для этого действия не подтверждены в каталоге патча.",
      });
      continue;
    }
    // For essences/alloys/liquids, only consider those contributing to the goal (including totals via contributingModsForTotal).
    const guarantee = r.guaranteed.get(id);
    if (guarantee) {
      const relevant =
        guarantee.mods.some((modId) => targets.targetMods.has(modId)) ||
        (targets.hasTotals && targets.targetMods.size === 0);
      if (!relevant) continue;
    }
    const omenSets =
      fam === "ModValues"
        ? [[]]
        : [[], ...omenOptions(r, item, id, { includeLegacy })];
    for (const omens of omenSets) {
      const consumables = [id, ...omens];
      if (!isAllowed(consumables, excluded, stock)) continue;
      if (omens.includes(CATALYSING_OMEN)) {
        unmodelled.push({
          id: consumables.join("+"),
          name: actionLabel(r, id, omens),
          reason:
            "Влияние Omen of Catalysing Exaltation на веса не подтверждено — показаны только направление и расход качества без числа вероятности.",
        });
        continue;
      }
      if (isRedundantOmen(r, item, id, omens)) continue;
      const check = action(r, item, { id, omens, leagueMode });
      if (
        check.status === "ready" ||
        check.status === "applied" ||
        check.status === "terminal"
      ) {
        modelled.push({ id, omens, consumables });
      }
    }
  }
  return { modelled, unmodelled };
}

type FollowUpStyle =
  | "exalt_fill"
  | "chaos_cycle"
  | "annul_recover"
  | "essence_push"
  | "safe_stop";

// Check whether an action risks dropping any currently-met `protect: true` group.
function risksProtectedGroup(
  r: Rules,
  item: ItemState,
  goal: Objective,
  act: CandidateAction,
  includeLegacy: boolean,
): boolean {
  const prog = goalProgress(r, item, goal);
  if (!prog?.protectedMetGroups.some(Boolean)) return false;
  const fam = actionFamily(r, act.id);
  // Purely additive steps (Transmute, Augment, Regal, Exalt) never remove existing affixes,
  // unless an open_slot group is protected!
  const hasProtectedOpenSlot = goal.some(
    (g) =>
      g.priority === "required" &&
      g.protect &&
      g.choices.some((c) => c.kind === "open_slot"),
  );
  if (
    !hasProtectedOpenSlot &&
    [
      "UpgradeToMagic",
      "AddModToMagic",
      "UpgradeMagicToRare",
      "AddModToRare",
    ].includes(fam)
  ) {
    return false;
  }
  const odds = actionOdds(
    r,
    item,
    goal,
    {
      id: act.id,
      omens: act.omens,
      leagueMode: includeLegacy ? "standard" : "league",
    },
    { budget: 400, samples: 80, seed: 1 },
  );
  if ("reason" in odds) return true;
  return (odds.risk.loseProtected ?? 0) > 0;
}

// Choose the next legal action for a given intermediate state under a policy style.
function choosePolicyAction(
  r: Rules,
  item: ItemState,
  goal: Objective,
  style: FollowUpStyle,
  excluded: Set<string>,
  stock: Record<string, number>,
  sheet: PriceSheet,
  includeLegacy: boolean,
  remainingBudget?: number,
): CandidateAction | null {
  if (
    item.corrupted ||
    item.mirrored ||
    item.sanctified ||
    item.doubleCorrupted ||
    item.hidden ||
    item.forgemarks?.length
  )
    return null;

  const progress = goalProgress(r, item, goal);
  if (!progress || progress.met) return null;

  // Dynamically compute targets ONLY from currently UNMET required groups!
  const unmet = summarizeGoalGroups(r, goal, progress.metGroups, item.ilvl ?? 100);
  const leagueMode = includeLegacy ? "standard" : "league";
  const hasProtected = progress.protectedMetGroups.some(Boolean);

  const cap = slotLimits(r, item);
  const free = remainingSlots(r, item, cap);
  const freePrefix = Math.max(0, free.prefix);
  const freeSuffix = Math.max(0, free.suffix);
  const freeTotal = freePrefix + freeSuffix;

  // Respect open-slot requirements so we don't fill a slot that must remain open.
  const canFillPrefix = freePrefix > unmet.openSlotNeeds.prefix;
  const canFillSuffix = freeSuffix > unmet.openSlotNeeds.suffix;

  const wantOnlyPrefix =
    unmet.targetSides.size === 1 && unmet.targetSides.has("prefix");
  const wantOnlySuffix =
    unmet.targetSides.size === 1 && unmet.targetSides.has("suffix");

  const tryPick = (
    id: string,
    omens: string[] = [],
  ): CandidateAction | null => {
    const filteredOmens = stripRedundantOmens(r, item, id, omens);
    const consumables = [id, ...filteredOmens];
    if (!isAllowed(consumables, excluded, stock)) return null;
    if (remainingBudget !== undefined) {
      const c = actionCost(r, sheet, consumables);
      if (c.complete && c.knownCost > remainingBudget + 1e-9) return null;
    }
    const res = action(r, item, { id, omens: filteredOmens, leagueMode });
    if (
      res.status !== "ready" &&
      res.status !== "applied" &&
      res.status !== "terminal"
    )
      return null;
    const cand: CandidateAction = { id, omens: filteredOmens, consumables };
    if (hasProtected && risksProtectedGroup(r, item, goal, cand, includeLegacy))
      return null;
    return cand;
  };

  // 0. If goal explicitly needs an existing unfractured target mod to be fractured:
  if (
    unmet.needsFracture &&
    item.rarity === "Rare" &&
    !item.affixes.some((a) => a.fractured)
  ) {
    const targetOnItem = item.affixes.some((a) => unmet.targetMods.has(a.modId));
    const fracturable = item.affixes.filter(
      (a) => !a.desecrated && !r.desecrated.has(a.modId),
    ).length;
    if (targetOnItem && fracturable >= 4) {
      const fr = tryPick(currency("CurrencyFractureRare"));
      if (fr) return fr;
    }
    if (targetOnItem && fracturable < 4 && freeTotal > 0) {
      const fill = tryPick(currency("CurrencyAddModToRare"));
      if (fill) return fill;
    }
  }

  // 1. If a bad/unneeded desecrated mod is blocking slots/groups, remove it via Omen of Light + Annul
  // (or cheaper isolated directional Annul if it's the sole removable affix on its side).
  const badDesecrated = item.affixes.find(
    (a) =>
      (a.desecrated || r.desecrated.has(a.modId)) &&
      !unmet.targetMods.has(a.modId) &&
      !progress.metGroups.some(Boolean),
  );
  if (badDesecrated && style === "annul_recover") {
    const desSide = r.mods[badDesecrated.modId]?.generation_type;
    const removableOnSide = item.affixes.filter(
      (a) => !a.fractured && r.mods[a.modId]?.generation_type === desSide,
    );
    const light = tryPick(currency("CurrencyRemoveMod"), [
      currency("OmenOnAnnulRemoveAbyssMod"),
    ]);
    const dirOmen =
      desSide === "prefix"
        ? currency("OmenOnAnnulRemovePrefixes")
        : currency("OmenOnAnnulRemoveSuffixes");
    const dirAnnul =
      removableOnSide.length === 1
        ? tryPick(currency("CurrencyRemoveMod"), [dirOmen])
        : null;
    if (dirAnnul && light) {
      const cDir = actionCost(r, sheet, dirAnnul.consumables);
      const cLight = actionCost(r, sheet, light.consumables);
      return cDir.complete && cLight.complete && cDir.knownCost < cLight.knownCost
        ? dirAnnul
        : light;
    }
    if (light) return light;
    if (dirAnnul) return dirAnnul;
  }

  // 2. Deterministic/safe Flux resistance conversion ONLY when it actually increases goal hits!
  if (
    (item.rarity === "Magic" || item.rarity === "Rare") &&
    unmet.wantedResGroups.size > 0
  ) {
    const fluxByGroup: Record<string, string> = {
      FireResistance: currency("CurrencyArcaneFluxFire"),
      ColdResistance: currency("CurrencyArcaneFluxCold"),
      LightningResistance: currency("CurrencyArcaneFluxLightning"),
      ChaosResistance: currency("CurrencyArcaneFluxChaos"),
    };
    for (const grp of unmet.wantedResGroups) {
      const fluxId = fluxByGroup[grp];
      if (!fluxId) continue;
      const pick = tryPick(fluxId);
      if (!pick) continue;
      const simRes = action(r, item, { id: fluxId, omens: [], leagueMode });
      let improves = false;
      if (simRes.status === "applied") {
        const pAfter = goalProgress(r, fillRolls(r, simRes.item).item, goal);
        improves = !!pAfter && (pAfter.met || pAfter.hits > progress.hits);
      } else if (simRes.status === "ready") {
        improves = simRes.options.some((opt) => {
          const appliedOpt = action(r, item, {
            id: fluxId,
            outcomes: [opt],
            leagueMode,
          });
          if (appliedOpt.status !== "applied") return false;
          const pAfter = goalProgress(
            r,
            fillRolls(r, appliedOpt.item).item,
            goal,
          );
          return !!pAfter && (pAfter.met || pAfter.hits > progress.hits);
        });
      }
      if (improves && actionCost(r, sheet, pick.consumables).complete)
        return pick;
    }
  }

  // 3. Only try Divine Orb when ALL required groups are proven reachable by max rolls!
  if (
    (unmet.hasValueMins || unmet.hasTotals) &&
    style !== "safe_stop" &&
    canReachGoalByDivine(r, item, goal)
  ) {
    const div = tryPick(currency("CurrencyModValues"));
    if (div) return div;
  }

  // 4. Open-slot requirement unmet (e.g. need open suffix while suffixes are full) -> directional Annul.
  if (item.rarity === "Rare") {
    if (
      unmet.openSlotNeeds.prefix > freePrefix &&
      style !== "safe_stop"
    ) {
      const a = tryPick(currency("CurrencyRemoveMod"), [
        currency("OmenOnAnnulRemovePrefixes"),
      ]);
      if (a) return a;
    }
    if (
      unmet.openSlotNeeds.suffix > freeSuffix &&
      style !== "safe_stop"
    ) {
      const a = tryPick(currency("CurrencyRemoveMod"), [
        currency("OmenOnAnnulRemoveSuffixes"),
      ]);
      if (a) return a;
    }
  }

  // Estimate relative hit-weight concentration of `unmet.targetMods` at a given minimum modifier level floor.
  const floorHitRatio = (minFloor: number, sideHint?: Side): number => {
    const ilvl = item.ilvl ?? 100;
    if (ilvl < minFloor) return 0;
    const heldGroups = new Set<string>();
    for (const a of item.affixes) {
      r.mods[a.modId]?.groups.forEach((g) => heldGroups.add(g));
    }
    let hitW = 0;
    let totW = 0;
    for (const row of r.b.normal) {
      if (sideHint && row.side !== sideHint) continue;
      if (!sideHint && unmet.targetSides.size === 1 && !unmet.targetSides.has(row.side as Side))
        continue;
      const m = r.mods[row.modId];
      if (!m || m.required_level < minFloor || m.required_level > ilvl) continue;
      if (m.groups.some((g) => heldGroups.has(g))) continue;
      const w = typeof row.weight?.value === "number" && row.weight.value > 0 ? row.weight.value : 500;
      totW += w;
      if (unmet.targetMods.has(row.modId)) hitW += w;
    }
    return totW > 0 ? hitW / totW : 0;
  };

  // Generic cost-per-hit-share tier selector (Base / Greater / Perfect).
  const pickBestTier = (
    tiers: ReadonlyArray<readonly [string, number]>,
    omens: string[] = [],
    sideHint?: Side,
  ): CandidateAction | null => {
    const baseRatio = Math.max(1e-6, floorHitRatio(0, sideHint));
    let bestPriced: { cand: CandidateAction; score: number } | undefined;
    let fallbackUnpriced: CandidateAction | null = null;
    for (const [id, floor] of tiers) {
      if ((item.ilvl ?? 0) < floor) continue;
      const ratio = floor === 0 ? baseRatio : floorHitRatio(floor, sideHint);
      if (floor > 0 && ratio <= 0) continue;
      const cand = tryPick(id, omens);
      if (!cand) continue;
      if (!fallbackUnpriced) fallbackUnpriced = cand;
      const c = actionCost(r, sheet, cand.consumables);
      if (!c.complete) continue;
      const score = Math.max(0.05, c.knownCost) / Math.max(1e-6, ratio);
      if (!bestPriced || score < bestPriced.score) {
        bestPriced = { cand, score };
      }
    }
    return bestPriced?.cand ?? fallbackUnpriced;
  };

  // 5. Normal -> Magic or Rare preparation (comparing Perfect/Greater/Base Transmute vs Alchemy).
  if (item.rarity === "Normal") {
    const transmuteTiers = [
      [currency("CurrencyUpgradeToMagic"), 0],
      [currency("CurrencyUpgradeToMagic2"), 44],
      [currency("CurrencyUpgradeToMagic3"), 70],
    ] as const;
    if (style === "chaos_cycle") {
      return (
        tryPick(currency("CurrencyUpgradeToRare")) ??
        pickBestTier(transmuteTiers)
      );
    }
    return (
      pickBestTier(transmuteTiers) ??
      tryPick(currency("CurrencyUpgradeToRare"))
    );
  }

  // 6. Magic -> Augment (Base/Greater/Perfect) if space, else upgrade with relevant Essence or Regal (Base/Greater/Perfect).
  if (item.rarity === "Magic") {
    if (freeTotal > 0) {
      const openMagicSide: Side | undefined =
        freePrefix > 0 && freeSuffix === 0
          ? "prefix"
          : freeSuffix > 0 && freePrefix === 0
            ? "suffix"
            : undefined;
      const aug = pickBestTier(
        [
          [currency("CurrencyAddModToMagic"), 0],
          [currency("CurrencyAddModToMagic2"), 44],
          [currency("CurrencyAddModToMagic3"), 70],
        ] as const,
        [],
        openMagicSide,
      );
      if (aug) return aug;
    }
    for (const [id, rule] of r.guaranteed) {
      if (
        rule.upgrade &&
        (rule.mods.some((m) => unmet.targetMods.has(m)) ||
          (unmet.hasTotals && unmet.targetMods.size === 0))
      ) {
        const picked = tryPick(id);
        if (picked && actionCost(r, sheet, picked.consumables).complete)
          return picked;
      }
    }
    const regalTiers = [
      [currency("CurrencyUpgradeMagicToRare"), 0],
      [currency("CurrencyUpgradeMagicToRare2"), 35],
      [currency("CurrencyUpgradeMagicToRare3"), 50],
    ] as const;
    if (wantOnlyPrefix && includeLegacy) {
      const regP = pickBestTier(
        regalTiers,
        [currency("OmenOnRegalPrefix")],
        "prefix",
      );
      if (regP) return regP;
    }
    if (wantOnlySuffix && includeLegacy) {
      const regS = pickBestTier(
        regalTiers,
        [currency("OmenOnRegalSuffix")],
        "suffix",
      );
      if (regS) return regS;
    }
    return pickBestTier(regalTiers);
  }

  // Pick best Exalt tier & check whether Omen of Greater Exaltation (+2 mods in 1 click) beats 2 single Exalts!
  const pickExalt = (
    omens: string[] = [],
    sideHint?: Side,
    allowTwoMods = false,
  ): CandidateAction | null => {
    const exaltTiers = [
      [currency("CurrencyAddModToRare"), 0],
      [currency("CurrencyAddModToRare2"), 35],
      [currency("CurrencyAddModToRare3"), 50],
    ] as const;
    const greaterExalt = currency("OmenOnExaltAddTwoMods");
    const baseRatio = Math.max(1e-6, floorHitRatio(0, sideHint));
    let bestPriced: { cand: CandidateAction; score: number } | undefined;
    let fallback: CandidateAction | null = null;

    for (const [id, floor] of exaltTiers) {
      if ((item.ilvl ?? 0) < floor) continue;
      const ratio = floor === 0 ? baseRatio : floorHitRatio(floor, sideHint);
      if (floor > 0 && ratio <= 0) continue;

      const single = tryPick(id, omens);
      if (single) {
        if (!fallback) fallback = single;
        const c1 = actionCost(r, sheet, single.consumables);
        if (c1.complete) {
          const s1 = Math.max(0.05, c1.knownCost) / Math.max(1e-6, ratio);
          if (!bestPriced || s1 < bestPriced.score) {
            bestPriced = { cand: single, score: s1 };
          }
        }
      }

      if (allowTwoMods) {
        const double = tryPick(id, [greaterExalt, ...omens]);
        if (double) {
          const c2 = actionCost(r, sheet, double.consumables);
          if (c2.complete) {
            // 2 rolls without replacement from the narrowed pool (~2.02x single-draw hit expectation)
            const s2 = Math.max(0.05, c2.knownCost) / Math.max(1e-6, ratio * 2.02);
            if (!bestPriced || s2 < bestPriced.score) {
              bestPriced = { cand: double, score: s2 };
            }
          }
        }
      }
    }
    return bestPriced?.cand ?? fallback;
  };

  const freeAvailP = Math.max(0, freePrefix - unmet.openSlotNeeds.prefix);
  const freeAvailS = Math.max(0, freeSuffix - unmet.openSlotNeeds.suffix);

  // 7. Rare item logic.
  if (style === "safe_stop") {
    if (wantOnlyPrefix && canFillPrefix) {
      return (
        pickExalt([currency("OmenOnExaltAddPrefixes")], "prefix", freeAvailP >= 2) ??
        (freeSuffix === 0 ? pickExalt([], "prefix", freeAvailP >= 2) : null)
      );
    }
    if (wantOnlySuffix && canFillSuffix) {
      return (
        pickExalt([currency("OmenOnExaltAddSuffixes")], "suffix", freeAvailS >= 2) ??
        (freePrefix === 0 ? pickExalt([], "suffix", freeAvailS >= 2) : null)
      );
    }
    if (!wantOnlyPrefix && !wantOnlySuffix) {
      if (canFillPrefix && canFillSuffix)
        return pickExalt([], undefined, freeAvailP + freeAvailS >= 2);
      if (canFillPrefix)
        return pickExalt([currency("OmenOnExaltAddPrefixes")], "prefix", freeAvailP >= 2);
      if (canFillSuffix)
        return pickExalt([currency("OmenOnExaltAddSuffixes")], "suffix", freeAvailS >= 2);
    }
    return null;
  }

  if (style === "essence_push") {
    let bestEss: { pick: CandidateAction; cost: number } | undefined;
    // Check if one side holds valuable affixes while the other side has removable junk -> protect via Crystallisation!
    const remPCount = item.affixes.filter(
      (a) => !a.fractured && r.mods[a.modId]?.generation_type === "prefix",
    ).length;
    const remSCount = item.affixes.filter(
      (a) => !a.fractured && r.mods[a.modId]?.generation_type === "suffix",
    ).length;
    const essOmenTries: string[][] = [[]];
    if (wantOnlyPrefix && remPCount > 0 && remSCount > 0) {
      essOmenTries.unshift([currency("OmenOnPerfectEssencePrefix")]);
    } else if (wantOnlySuffix && remSCount > 0 && remPCount > 0) {
      essOmenTries.unshift([currency("OmenOnPerfectEssenceSuffix")]);
    }
    for (const [id, rule] of r.guaranteed) {
      if (rule.upgrade) continue;
      if (
        !rule.mods.some((m) => unmet.targetMods.has(m)) &&
        !(unmet.hasTotals && unmet.targetMods.size === 0)
      )
        continue;
      for (const om of essOmenTries) {
        const pick = tryPick(id, om);
        if (pick) {
          const c = actionCost(r, sheet, pick.consumables);
          if (!c.complete) continue;
          if (!bestEss || c.knownCost < bestEss.cost)
            bestEss = { pick, cost: c.knownCost };
        }
      }
    }
    if (bestEss) return bestEss.pick;
  }

  // If slots are open on the desired side (without violating open_slot needs), Exalt first!
  if (
    (wantOnlyPrefix && canFillPrefix) ||
    (wantOnlySuffix && canFillSuffix) ||
    (!wantOnlyPrefix && !wantOnlySuffix && (canFillPrefix || canFillSuffix))
  ) {
    if (wantOnlyPrefix && canFillPrefix) {
      return (
        pickExalt([currency("OmenOnExaltAddPrefixes")], "prefix", freeAvailP >= 2) ??
        (freeSuffix === 0 ? pickExalt([], "prefix", freeAvailP >= 2) : null)
      );
    }
    if (wantOnlySuffix && canFillSuffix) {
      return (
        pickExalt([currency("OmenOnExaltAddSuffixes")], "suffix", freeAvailS >= 2) ??
        (freePrefix === 0 ? pickExalt([], "suffix", freeAvailS >= 2) : null)
      );
    }
    if (canFillPrefix && canFillSuffix)
      return pickExalt([], undefined, freeAvailP + freeAvailS >= 2);
    if (canFillPrefix)
      return pickExalt([currency("OmenOnExaltAddPrefixes")], "prefix", freeAvailP >= 2);
    if (canFillSuffix)
      return pickExalt([currency("OmenOnExaltAddSuffixes")], "suffix", freeAvailS >= 2);
  }

  // Slots full on desired side: choose recovery strategy.
  if (style === "annul_recover") {
    if (wantOnlyPrefix) {
      const a = tryPick(currency("CurrencyRemoveMod"), [
        currency("OmenOnAnnulRemovePrefixes"),
      ]);
      if (a) return a;
    }
    if (wantOnlySuffix) {
      const a = tryPick(currency("CurrencyRemoveMod"), [
        currency("OmenOnAnnulRemoveSuffixes"),
      ]);
      if (a) return a;
    }
    return tryPick(currency("CurrencyRemoveMod"));
  }

  if (style === "chaos_cycle" || style === "exalt_fill") {
    const chaosTiers = [
      [currency("CurrencyRerollRare"), 0],
      [currency("CurrencyRerollRare2"), 35],
      [currency("CurrencyRerollRare3"), 50],
    ] as const;
    const allTargets = summarizeGoalGroups(r, goal, undefined, item.ilvl ?? 100);
    const removable = item.affixes.filter((a) => !a.fractured);
    if (removable.length >= 2) {
      const minLvl = Math.min(
        ...removable.map((a) => r.mods[a.modId]?.required_level ?? 999),
      );
      const lowest = removable.filter(
        (a) => (r.mods[a.modId]?.required_level ?? 999) === minLvl,
      );
      if (
        lowest.length > 0 &&
        lowest.every((a) => !allTargets.targetMods.has(a.modId))
      ) {
        const whit = pickBestTier(
          chaosTiers,
          [currency("OmenOnChaosLowestLevelMod")],
          wantOnlyPrefix ? "prefix" : wantOnlySuffix ? "suffix" : undefined,
        );
        if (whit && actionCost(r, sheet, whit.consumables).complete)
          return whit;
      }
      // Also check side-restricted Whittling + Erasure when the desired side alone has a safe lowest-level junk victim.
      const sideTarget: Side | undefined = wantOnlyPrefix
        ? "prefix"
        : wantOnlySuffix
          ? "suffix"
          : undefined;
      if (sideTarget) {
        const sideRem = removable.filter(
          (a) => r.mods[a.modId]?.generation_type === sideTarget,
        );
        if (sideRem.length >= 2) {
          const sMin = Math.min(
            ...sideRem.map((a) => r.mods[a.modId]?.required_level ?? 999),
          );
          const sLowest = sideRem.filter(
            (a) => (r.mods[a.modId]?.required_level ?? 999) === sMin,
          );
          if (sLowest.every((a) => !allTargets.targetMods.has(a.modId))) {
            const erOmen =
              sideTarget === "prefix"
                ? currency("OmenOnChaosPrefix")
                : currency("OmenOnChaosSuffix");
            const whitDir = pickBestTier(
              chaosTiers,
              [currency("OmenOnChaosLowestLevelMod"), erOmen],
              sideTarget,
            );
            if (whitDir && actionCost(r, sheet, whitDir.consumables).complete)
              return whitDir;
          }
        }
      }
    }
    if (wantOnlyPrefix) {
      const c = pickBestTier(
        chaosTiers,
        [currency("OmenOnChaosPrefix")],
        "prefix",
      );
      if (c) return c;
    }
    if (wantOnlySuffix) {
      const c = pickBestTier(
        chaosTiers,
        [currency("OmenOnChaosSuffix")],
        "suffix",
      );
      if (c) return c;
    }
    return pickBestTier(chaosTiers);
  }

  return null;
}

type BranchBucket = {
  key: string;
  label: string;
  weight: number;
  states: ItemState[];
  sampleNext?: CandidateAction;
  riskNote?: string;
};

function classifyFirstStepOutcome(
  r: Rules,
  startItem: ItemState,
  filled: ItemState,
  goal: Objective,
  firstAction: CandidateAction,
  startProg: NonNullable<ReturnType<typeof goalProgress>>,
  prog: NonNullable<ReturnType<typeof goalProgress>>,
  bricked: boolean,
  lostThisStep: boolean,
): { key: string; label: string; riskNote?: string } {
  if (prog.met)
    return { key: "met", label: "Цель достигнута сразу" };
  if (bricked)
    return {
      key: "bricked",
      label: "Цель навсегда заблокирована (конфликт закрепления или состояния)",
      riskNote:
        "Исправить второй сферой или отменой нельзя — смените заготовку или цель.",
    };
  if (lostThisStep)
    return {
      key: "lost",
      label: "Потеряно уже выполненное условие",
      riskNote: "Возможно пересечение с потерей других условий.",
    };

  const fam = actionFamily(r, firstAction.id);
  if (fam === "FractureRare") {
    const newlyFractured = filled.affixes.find(
      (a) =>
        a.fractured &&
        !startItem.affixes.some((s) => s.modId === a.modId && s.fractured),
    );
    if (newlyFractured) {
      const unmet = summarizeGoalGroups(r, goal, startProg.metGroups);
      const isWanted = goal.some(
        (g) =>
          g.priority === "wanted" &&
          g.choices.some(
            (c) => c.kind === "mod" && c.modId === newlyFractured.modId,
          ),
      );
      if (unmet.targetMods.has(newlyFractured.modId)) {
        return {
          key: "frac_target",
          label: "Закреплено целевое свойство (защищено от замен)",
        };
      }
      if (isWanted) {
        return {
          key: "frac_useful",
          label: "Закреплено полезное свойство B (основная цель осталась уязвимой)",
        };
      }
      return {
        key: "frac_other",
        label: "Закреплён другой мод, но цель ещё достижима на оставшихся местах",
      };
    }
  }

  const unmet = summarizeGoalGroups(r, goal, prog.metGroups);
  const free = remainingSlots(r, filled);
  const wantP = unmet.targetSides.has("prefix");
  const wantS = unmet.targetSides.has("suffix");
  const targetOpen =
    (wantP && free.prefix > 0) ||
    (wantS && free.suffix > 0) ||
    (!wantP && !wantS && free.prefix + free.suffix > 0);
  const otherOpen =
    (wantP && !wantS && free.suffix > 0) ||
    (wantS && !wantP && free.prefix > 0);

  if (prog.hits > startProg.hits) {
    return targetOpen
      ? {
          key: "prog_open",
          label: "Выпало полезное свойство (прогресс · целевая сторона открыта)",
        }
      : {
          key: "prog_full",
          label: "Выпало полезное свойство (прогресс · целевая сторона заполнена)",
        };
  }
  if (targetOpen) {
    return {
      key: "miss_open",
      label: "Промах · на нужной стороне ещё есть место",
    };
  }
  if (otherOpen) {
    return {
      key: "miss_other_open",
      label: "Промах · нужная сторона занята, открыта противоположная",
    };
  }
  return {
    key: "miss_full",
    label: "Промах · нужные слоты заполнены",
  };
}

function buildVerifiedBranches(
  r: Rules,
  buckets: Map<string, BranchBucket>,
  totalWeight: number,
  limits: CraftLimits,
  baseInfo: ReturnType<typeof baseReplacementCost>,
): PlanBranch[] {
  const leagueMode = limits.includeLegacyConsumables ? "standard" : "league";
  const branches: PlanBranch[] = [];
  const sorted = [...buckets.values()].sort((a, b) => b.weight - a.weight);
  for (const b of sorted) {
    const probability = totalWeight > 0 ? b.weight / totalWeight : 0;
    if (probability <= 1e-9) continue;
    if (b.key === "met") {
      branches.push({
        condition: b.label,
        probability,
        nextAction: "Остановиться",
        expectedEffect: "Обязательные условия выполнены без дальнейших шагов.",
      });
      continue;
    }
    if (b.key === "bricked") {
      branches.push({
        condition: b.label,
        probability,
        nextAction: limits.allowRestart
          ? "Остановиться / продать или заменить базу"
          : "Остановиться и пересмотреть цель",
        expectedEffect: limits.allowRestart
          ? baseInfo.complete
            ? `Завершить ветвь: замена базы стоит ${baseInfo.knownCost} Ex.`
            : "Завершить ветвь и оценить продажу / новую заготовку."
          : "Из этого состояния цель недостижима.",
        riskNote: b.riskNote,
      });
      continue;
    }
    if (b.key === "lost") {
      branches.push({
        condition: b.label,
        probability,
        nextAction: limits.allowRestart
          ? "Восстановить свойство или заменить базу"
          : "Восстановить потерянное условие",
        expectedEffect:
          "Импортируйте получившуюся вещь для пересчёта пути восстановления.",
        riskNote: b.riskNote,
      });
      continue;
    }

    // Legality invariant: ONLY recommend a concrete next action if it is legal
    // for EVERY observed state in this outcome bucket!
    let verifiedNext: CandidateAction | undefined;
    if (b.sampleNext && b.states.length > 0) {
      const legalForAll = b.states.every((st) => {
        const res = action(r, st, {
          id: b.sampleNext!.id,
          omens: b.sampleNext!.omens,
          leagueMode,
        });
        return (
          res.status === "ready" ||
          res.status === "applied" ||
          res.status === "terminal"
        );
      });
      if (legalForAll) verifiedNext = b.sampleNext;
    }

    branches.push({
      condition: b.label,
      probability,
      nextAction: verifiedNext
        ? actionLabel(r, verifiedNext.id, verifiedNext.omens)
        : limits.allowRestart
          ? "Пересчитать по фактическому результату / заменить базу"
          : "Пересчитать по фактическому результату",
      actionId: verifiedNext?.id,
      omens: verifiedNext?.omens,
      expectedEffect: verifiedNext
        ? describeEffect(r, verifiedNext.id, verifiedNext.omens)
        : "Допустимый следующий шаг зависит от конкретного выпавшего мода — обновите предмет.",
      riskNote: b.riskNote,
    });
  }
  return branches;
}

type SimulationOutcome = {
  runs: number;
  completed: number;
  unfinished: number;
  unknownRuns: number;
  successes: number;
  attemptSuccess: number;
  horizonSuccess: number;
  conditionalSuccess: number;
  ci: ConfidenceInterval;
  unfinishedBounds?: UnfinishedBounds;
  attemptCost: number;
  completedAttemptCost: number;
  expectedSteps: number;
  risk: RiskMetrics;
  wantedRate: number;
  unwantedRate: number;
  completePricing: boolean;
  missingItems: string[];
  unknownReasons: string[];
  successfulCosts: number[];
  exploredStates: number;
  limitReached: boolean;
  branches: PlanBranch[];
};

// Simulate a policy starting with `firstAction` followed by `style` recovery/continuation.
// Uses exact first-step decomposition when the opening step has a small exact outcome tree (<= 12 leaves),
// guaranteeing exact brick/loss probabilities (e.g. 25% on Fracture) with zero sampling loss!
function simulatePolicy(
  r: Rules,
  startItem: ItemState,
  goal: Objective,
  firstAction: CandidateAction,
  style: FollowUpStyle,
  sheet: PriceSheet,
  limits: CraftLimits,
  runs: number,
  seed: number,
  baseInfo: ReturnType<typeof baseReplacementCost>,
  nodeBudget: number,
  shouldCancel?: () => boolean,
): SimulationOutcome {
  const rng = random(seed);
  const excluded = new Set(limits.excludedConsumables);
  const startProg = goalProgress(r, startItem, goal)!;
  const sensitive = goalHasValueThresholds(goal);
  const leagueMode = limits.includeLegacyConsumables ? "standard" : "league";
  const firstStepCost = actionCost(r, sheet, firstAction.consumables);
  const missingSet = new Set<string>(firstStepCost.missingItems);
  const unknownReasons = new Set<string>();
  const seenStates = new Set<string>();
  let limitReached = false;

  const buckets = new Map<string, BranchBucket>();
  const stepCtx = {
    allowIntervalWeights: limits.allowIntervalWeights,
    missingWeightMods: new Set<string>(),
  };
  const recordBucket = (
    info: { key: string; label: string; riskNote?: string },
    weight: number,
    st?: ItemState,
    next?: CandidateAction,
  ) => {
    let b = buckets.get(info.key);
    if (!b) {
      b = {
        key: info.key,
        label: info.label,
        weight: 0,
        states: [],
        riskNote: info.riskNote,
      };
      buckets.set(info.key, b);
    }
    b.weight += weight;
    if (st && b.states.length < 16) b.states.push(st);
    if (next && !b.sampleNext) b.sampleNext = next;
  };

  // Run one continuation trajectory starting AFTER step 0 already produced `step1Item`.
  const runContinuation = (
    step1Item: ItemState,
    step1Stock: Record<string, number>,
    step1Cost: number,
    step1Lost: boolean,
    step1LostProt: boolean,
  ) => {
    let cur = step1Item;
    let stock = { ...step1Stock };
    let cost = step1Cost;
    let steps = 1;
    let lostAny = step1Lost;
    let lostProtAny = step1LostProt;
    let bricked = false;
    let met = false;
    let done = false;
    let unknownEnd = false;
    let wanted = 0;
    let unwanted = 0;
    const visitCount = new Map<string, number>();

    while (steps < limits.maxDepth) {
      if (seenStates.size >= nodeBudget) {
        limitReached = true;
        break;
      }
      const remBudget =
        limits.budget !== undefined
          ? Math.max(0, limits.budget - cost)
          : undefined;
      const chosen = choosePolicyAction(
        r,
        cur,
        goal,
        style,
        excluded,
        stock,
        sheet,
        limits.includeLegacyConsumables,
        remBudget,
      );
      if (!chosen) {
        done = true;
        break;
      }
      if (!isAllowed(chosen.consumables, excluded, stock)) {
        done = true;
        break;
      }
      const leaf = sampleAction(
        r,
        cur,
        {
          id: chosen.id,
          omens: chosen.omens,
          outcomes: [],
          inputs: [],
          leagueMode,
        },
        rng,
        stepCtx,
      );
      // P0-5: Never charge cost or mark a normal loss when sampleAction hits an unknown/gap!
      if ("reason" in leaf) {
        unknownEnd = true;
        unknownReasons.add(leaf.reason);
        break;
      }
      const stepCost = actionCost(r, sheet, chosen.consumables);
      for (const m of stepCost.missingItems) missingSet.add(m);
      cost += stepCost.knownCost;
      stock = consumeStock(stock, chosen.consumables);
      steps++;

      if (!leaf.item) {
        bricked = true;
        if (startProg.metGroups.some(Boolean)) lostAny = true;
        if (startProg.protectedMetGroups.some(Boolean)) lostProtAny = true;
        done = true;
        break;
      }
      const filled = fillRolls(r, leaf.item, sensitive ? rng : undefined).item;
      const prog = goalProgress(r, filled, goal);
      if (!prog) {
        unknownEnd = true;
        unknownReasons.add("Не удалось вычислить характеристики состояния.");
        break;
      }
      const key = canonicalStateKey(filled, sensitive, stock);
      seenStates.add(key);
      const repeats = (visitCount.get(key) ?? 0) + 1;
      visitCount.set(key, repeats);

      if (startProg.metGroups.some((was, idx) => was && !prog.metGroups[idx]))
        lostAny = true;
      if (
        startProg.protectedMetGroups.some(
          (was, idx) => was && !prog.metGroups[idx],
        )
      )
        lostProtAny = true;

      cur = filled;
      if (prog.met) {
        met = true;
        wanted = prog.wanted;
        unwanted = prog.unwanted;
        done = true;
        break;
      }
      // P0-1: Check unified reachability predicate after every step!
      if (isGoalBricked(r, filled, goal)) {
        bricked = true;
        done = true;
        break;
      }
      if (repeats >= 3) {
        done = true;
        break;
      }
    }
    return {
      done,
      unknownEnd,
      met,
      bricked,
      lostAny,
      lostProtAny,
      cost,
      steps,
      wanted,
      unwanted,
    };
  };

  // Check if opening step has a small exact leaf tree (<= 12 leaves, e.g. Fracture=4, Annul<=6, Flux<=3, Essence<=6).
  const firstLeaves = enumerateAction(
    r,
    startItem,
    {
      id: firstAction.id,
      omens: firstAction.omens,
      outcomes: [],
      inputs: [],
      leagueMode,
    },
    128,
    shouldCancel,
    stepCtx,
  );
  const useExactFirst =
    Array.isArray(firstLeaves) &&
    firstLeaves.length > 0 &&
    firstLeaves.length <= 12;

  if (useExactFirst) {
    let wCompleted = 0;
    let wUnfinished = 0;
    let wUnknown = 0;
    let wSuccess = 0;
    let wTotalCost = 0;
    let wCompletedCost = 0;
    let wTotalSteps = 0;
    let wLose = 0;
    let wLoseProt = 0;
    let wBrick = 0;
    let wRiskTotal = 0;
    let wWanted = 0;
    let wUnwanted = 0;
    const successfulCosts: number[] = [];
    const step1Stock = consumeStock(
      { ...limits.consumableCaps },
      firstAction.consumables,
    );

    for (const leaf of firstLeaves) {
      if (shouldCancel?.()) break;
      const p = leaf.p;
      if (!leaf.item) {
        const lost = startProg.metGroups.some(Boolean);
        const lostProt = startProg.protectedMetGroups.some(Boolean);
        wCompleted += p;
        wTotalCost += p * firstStepCost.knownCost;
        wCompletedCost += p * firstStepCost.knownCost;
        wTotalSteps += p;
        if (lost) wLose += p;
        if (lostProt) wLoseProt += p;
        wBrick += p;
        wRiskTotal += p;
        recordBucket(
          {
            key: "bricked",
            label: "Предмет уничтожен или заблокирован на первом шаге",
          },
          p,
        );
        continue;
      }

      const subRuns = Math.max(8, Math.round(runs * p));
      let leafDone = 0;
      let leafUnf = 0;
      let leafUnk = 0;
      let leafSucc = 0;
      let leafCost = 0;
      let leafCompCost = 0;
      let leafSteps = 0;
      let leafLose = 0;
      let leafLoseProt = 0;
      let leafBrick = 0;
      let leafRiskAny = 0;
      let leafWanted = 0;
      let leafUnwanted = 0;

      // Fast path: if leaf rolls aren't open or goal isn't value-sensitive, check step 1 once!
      const plain = fillRolls(r, leaf.item);
      const step1Fixed = !sensitive || !plain.open;
      if (step1Fixed) {
        const prog1 = goalProgress(r, plain.item, goal);
        if (!prog1) {
          wUnknown += p;
          unknownReasons.add("Не удалось вычислить характеристики состояния.");
          continue;
        }
        const lost1 = startProg.metGroups.some(
          (was, idx) => was && !prog1.metGroups[idx],
        );
        const lostProt1 = startProg.protectedMetGroups.some(
          (was, idx) => was && !prog1.metGroups[idx],
        );
        const brick1 = !prog1.met && isGoalBricked(r, plain.item, goal);
        const nextHint =
          !prog1.met && !brick1
            ? (choosePolicyAction(
                r,
                plain.item,
                goal,
                style,
                excluded,
                step1Stock,
                sheet,
                limits.includeLegacyConsumables,
              ) ?? undefined)
            : undefined;
        recordBucket(
          classifyFirstStepOutcome(
            r,
            startItem,
            plain.item,
            goal,
            firstAction,
            startProg,
            prog1,
            brick1,
            lost1,
          ),
          p,
          plain.item,
          nextHint,
        );
        if (prog1.met || brick1) {
          wCompleted += p;
          wTotalCost += p * firstStepCost.knownCost;
          wCompletedCost += p * firstStepCost.knownCost;
          wTotalSteps += p;
          if (prog1.met) {
            wSuccess += p;
            wWanted += p * prog1.wanted;
            wUnwanted += p * prog1.unwanted;
            successfulCosts.push(firstStepCost.knownCost);
          }
          if (lost1) wLose += p;
          if (lostProt1) wLoseProt += p;
          if (brick1) wBrick += p;
          if (lost1 || brick1) wRiskTotal += p;
          continue;
        }
      }

      for (let k = 0; k < subRuns; k++) {
        if (shouldCancel?.()) break;
        const filled = step1Fixed
          ? plain.item
          : fillRolls(r, leaf.item, rng).item;
        const prog1 = goalProgress(r, filled, goal);
        if (!prog1) {
          leafUnk++;
          unknownReasons.add("Не удалось вычислить характеристики состояния.");
          continue;
        }
        const lost1 = startProg.metGroups.some(
          (was, idx) => was && !prog1.metGroups[idx],
        );
        const lostProt1 = startProg.protectedMetGroups.some(
          (was, idx) => was && !prog1.metGroups[idx],
        );
        const brick1 = !prog1.met && isGoalBricked(r, filled, goal);
        if (!step1Fixed) {
          const nextHint =
            !prog1.met && !brick1
              ? (choosePolicyAction(
                  r,
                  filled,
                  goal,
                  style,
                  excluded,
                  step1Stock,
                  sheet,
                  limits.includeLegacyConsumables,
                ) ?? undefined)
              : undefined;
          recordBucket(
            classifyFirstStepOutcome(
              r,
              startItem,
              filled,
              goal,
              firstAction,
              startProg,
              prog1,
              brick1,
              lost1,
            ),
            p / subRuns,
            filled,
            nextHint,
          );
        }
        if (prog1.met || brick1) {
          leafDone++;
          leafCost += firstStepCost.knownCost;
          leafCompCost += firstStepCost.knownCost;
          leafSteps += 1;
          if (prog1.met) {
            leafSucc++;
            leafWanted += prog1.wanted;
            leafUnwanted += prog1.unwanted;
            successfulCosts.push(firstStepCost.knownCost);
          }
          if (lost1) leafLose++;
          if (lostProt1) leafLoseProt++;
          if (brick1) leafBrick++;
          if (lost1 || brick1) leafRiskAny++;
          continue;
        }
        const tr = runContinuation(
          filled,
          step1Stock,
          firstStepCost.knownCost,
          lost1,
          lostProt1,
        );
        if (tr.unknownEnd) {
          leafUnk++;
        } else if (tr.done) {
          leafDone++;
          leafCompCost += tr.cost;
          if (tr.met) {
            leafSucc++;
            leafWanted += tr.wanted;
            leafUnwanted += tr.unwanted;
            successfulCosts.push(tr.cost);
          }
        } else {
          leafUnf++;
        }
        leafCost += tr.cost;
        leafSteps += tr.steps;
        if (tr.lostAny) leafLose++;
        if (tr.lostProtAny) leafLoseProt++;
        if (tr.bricked) leafBrick++;
        if (tr.lostAny || tr.bricked) leafRiskAny++;
      }

      const leafTotal = leafDone + leafUnf + leafUnk;
      if (leafTotal > 0) {
        wCompleted += p * (leafDone / leafTotal);
        wUnfinished += p * (leafUnf / leafTotal);
        wUnknown += p * (leafUnk / leafTotal);
        wSuccess += p * (leafSucc / leafTotal);
        wTotalCost += p * (leafCost / leafTotal);
        if (leafDone > 0) wCompletedCost += p * (leafDone / leafTotal) * (leafCompCost / leafDone);
        wTotalSteps += p * (leafSteps / leafTotal);
        wLose += p * (leafLose / leafTotal);
        wLoseProt += p * (leafLoseProt / leafTotal);
        wBrick += p * (leafBrick / leafTotal);
        wRiskTotal += p * (leafRiskAny / leafTotal);
        wWanted += p * (leafWanted / leafTotal);
        wUnwanted += p * (leafUnwanted / leafTotal);
      }
    }

    const totalW = wCompleted + wUnfinished + wUnknown;
    const completed = Math.round(wCompleted * runs);
    const unfinished = Math.round(wUnfinished * runs);
    const unknownRuns = Math.round(wUnknown * runs);
    const successes = Math.round(wSuccess * runs);
    const started = Math.max(1, completed + unfinished + unknownRuns);
    const conditionalSuccess =
      wCompleted > 0 ? Math.min(1, Math.max(0, wSuccess / wCompleted)) : 0;
    const horizonSuccess =
      totalW > 0 ? Math.min(1, Math.max(0, wSuccess / totalW)) : 0;
    // Survivorship-bias fix: primary attemptSuccess is horizonSuccess over ALL started runs!
    const attemptSuccess = horizonSuccess;
    const uCount = unfinished + unknownRuns;
    return {
      runs: started,
      completed,
      unfinished,
      unknownRuns,
      successes,
      attemptSuccess,
      horizonSuccess,
      conditionalSuccess,
      ci: wilsonInterval(successes, started),
      unfinishedBounds:
        uCount > 0 && totalW > 0
          ? {
              low: Math.max(0, Math.min(1, wSuccess / totalW)),
              high: Math.max(
                0,
                Math.min(1, (wSuccess + wUnfinished + wUnknown) / totalW),
              ),
            }
          : undefined,
      attemptCost: totalW > 0 ? wTotalCost / totalW : 0,
      completedAttemptCost: wCompleted > 0 ? wCompletedCost / wCompleted : 0,
      expectedSteps: totalW > 0 ? wTotalSteps / totalW : 0,
      risk: {
        loseCondition: totalW > 0 ? Math.min(1, Math.max(0, wLose / totalW)) : 0,
        loseProtected: totalW > 0 ? Math.min(1, Math.max(0, wLoseProt / totalW)) : 0,
        brick: totalW > 0 ? Math.min(1, Math.max(0, wBrick / totalW)) : 0,
        total: totalW > 0 ? Math.min(1, Math.max(0, wRiskTotal / totalW)) : 0,
      },
      wantedRate: wSuccess > 0 ? wWanted / wSuccess : 0,
      unwantedRate: wSuccess > 0 ? wUnwanted / wSuccess : 0,
      completePricing: missingSet.size === 0,
      missingItems: [...missingSet],
      unknownReasons: [...unknownReasons],
      successfulCosts,
      exploredStates: seenStates.size,
      limitReached,
      branches: buildVerifiedBranches(r, buckets, totalW, limits, baseInfo),
    };
  }

  // General Monte Carlo trajectory simulation (when step 0 has > 12 outcomes).
  let completed = 0;
  let unfinished = 0;
  let unknownRuns = 0;
  let successes = 0;
  let totalCost = 0;
  let completedCost = 0;
  let totalSteps = 0;
  let loseCount = 0;
  let loseProtCount = 0;
  let brickCount = 0;
  let riskAnyCount = 0;
  let wantedTotal = 0;
  let unwantedTotal = 0;
  const successfulCosts: number[] = [];
  const step1Stock = consumeStock(
    { ...limits.consumableCaps },
    firstAction.consumables,
  );

  for (let i = 0; i < runs; i++) {
    if (shouldCancel?.()) break;
    if (seenStates.size >= nodeBudget) {
      limitReached = true;
      break;
    }
    const leaf0 = sampleAction(
      r,
      startItem,
      {
        id: firstAction.id,
        omens: firstAction.omens,
        outcomes: [],
        inputs: [],
        leagueMode,
      },
      rng,
      stepCtx,
    );
    if ("reason" in leaf0) {
      unknownRuns++;
      unknownReasons.add(leaf0.reason);
      continue;
    }
    if (!leaf0.item) {
      completed++;
      totalCost += firstStepCost.knownCost;
      completedCost += firstStepCost.knownCost;
      totalSteps += 1;
      brickCount++;
      riskAnyCount++;
      if (startProg.metGroups.some(Boolean)) loseCount++;
      if (startProg.protectedMetGroups.some(Boolean)) loseProtCount++;
      recordBucket(
        {
          key: "bricked",
          label: "Предмет уничтожен или заблокирован на первом шаге",
        },
        1,
      );
      continue;
    }
    const filled0 = fillRolls(r, leaf0.item, sensitive ? rng : undefined).item;
    const prog0 = goalProgress(r, filled0, goal);
    if (!prog0) {
      unknownRuns++;
      unknownReasons.add("Не удалось вычислить характеристики состояния.");
      continue;
    }
    seenStates.add(canonicalStateKey(filled0, sensitive, step1Stock));
    const lost0 = startProg.metGroups.some(
      (was, idx) => was && !prog0.metGroups[idx],
    );
    const lostProt0 = startProg.protectedMetGroups.some(
      (was, idx) => was && !prog0.metGroups[idx],
    );
    const brick0 = !prog0.met && isGoalBricked(r, filled0, goal);
    const nextHint =
      !prog0.met && !brick0
        ? (choosePolicyAction(
            r,
            filled0,
            goal,
            style,
            excluded,
            step1Stock,
            sheet,
            limits.includeLegacyConsumables,
          ) ?? undefined)
        : undefined;
    recordBucket(
      classifyFirstStepOutcome(
        r,
        startItem,
        filled0,
        goal,
        firstAction,
        startProg,
        prog0,
        brick0,
        lost0,
      ),
      1,
      filled0,
      nextHint,
    );

    if (prog0.met || brick0) {
      completed++;
      totalCost += firstStepCost.knownCost;
      completedCost += firstStepCost.knownCost;
      totalSteps += 1;
      if (prog0.met) {
        successes++;
        wantedTotal += prog0.wanted;
        unwantedTotal += prog0.unwanted;
        successfulCosts.push(firstStepCost.knownCost);
      }
      if (lost0) loseCount++;
      if (lostProt0) loseProtCount++;
      if (brick0) brickCount++;
      if (lost0 || brick0) riskAnyCount++;
      continue;
    }

    const tr = runContinuation(
      filled0,
      step1Stock,
      firstStepCost.knownCost,
      lost0,
      lostProt0,
    );
    if (tr.unknownEnd) {
      unknownRuns++;
    } else if (tr.done) {
      completed++;
      completedCost += tr.cost;
      if (tr.met) {
        successes++;
        wantedTotal += tr.wanted;
        unwantedTotal += tr.unwanted;
        successfulCosts.push(tr.cost);
      }
    } else {
      unfinished++;
    }
    totalCost += tr.cost;
    totalSteps += tr.steps;
    if (tr.lostAny) loseCount++;
    if (tr.lostProtAny) loseProtCount++;
    if (tr.bricked) brickCount++;
    if (tr.lostAny || tr.bricked) riskAnyCount++;
  }

  const started = completed + unfinished + unknownRuns;
  const conditionalSuccess = completed > 0 ? successes / completed : 0;
  const horizonSuccess = started > 0 ? successes / started : 0;
  // Survivorship-bias fix: primary attemptSuccess is horizonSuccess over ALL started runs!
  const attemptSuccess = horizonSuccess;
  return {
    runs: started,
    completed,
    unfinished,
    unknownRuns,
    successes,
    attemptSuccess,
    horizonSuccess,
    conditionalSuccess,
    ci: wilsonInterval(successes, started),
    unfinishedBounds: unfinishedBounds(
      successes,
      unfinished + unknownRuns,
      started,
    ),
    attemptCost: started > 0 ? totalCost / started : 0,
    completedAttemptCost: completed > 0 ? completedCost / completed : 0,
    expectedSteps: started > 0 ? totalSteps / started : 0,
    risk: {
      loseCondition: started > 0 ? loseCount / started : 0,
      loseProtected: started > 0 ? loseProtCount / started : 0,
      brick: started > 0 ? brickCount / started : 0,
      total: started > 0 ? riskAnyCount / started : 0,
    },
    wantedRate: successes > 0 ? wantedTotal / successes : 0,
    unwantedRate: successes > 0 ? unwantedTotal / successes : 0,
    completePricing: missingSet.size === 0,
    missingItems: [...missingSet],
    unknownReasons: [...unknownReasons],
    successfulCosts,
    exploredStates: seenStates.size,
    limitReached,
    branches: buildVerifiedBranches(r, buckets, started, limits, baseInfo),
  };
}

// ---- Desecration Reveal Decision Evaluator (3 shown options, no guessed reveal weights!) ----

function cheapestDesecratedRemoval(
  r: Rules,
  itemAfterChoose: ItemState,
  chosenModId: string,
  sheet: PriceSheet,
): { label: string; cost: CostBreakdown } | null {
  const m = r.mods[chosenModId];
  const side = m?.generation_type;
  const removableAll = itemAfterChoose.affixes.filter((a) => !a.fractured);
  const removableSide = removableAll.filter(
    (a) => r.mods[a.modId]?.generation_type === side,
  );
  const candidates: Array<{ label: string; consumables: string[] }> = [];
  if (removableAll.length === 1 && removableAll[0].modId === chosenModId) {
    candidates.push({
      label: "Orb of Annulment (единственный снимаемый мод)",
      consumables: [currency("CurrencyRemoveMod")],
    });
  }
  if (removableSide.length === 1 && removableSide[0].modId === chosenModId) {
    const dirOmen =
      side === "prefix"
        ? currency("OmenOnAnnulRemovePrefixes")
        : currency("OmenOnAnnulRemoveSuffixes");
    candidates.push({
      label: `${r.c.data.base_items[dirOmen]?.name ?? dirOmen} + Orb of Annulment`,
      consumables: [currency("CurrencyRemoveMod"), dirOmen],
    });
  }
  candidates.push({
    label: "Omen of Light + Orb of Annulment",
    consumables: [
      currency("CurrencyRemoveMod"),
      currency("OmenOnAnnulRemoveAbyssMod"),
    ],
  });
  let best: { label: string; cost: CostBreakdown } | undefined;
  for (const c of candidates) {
    const cost = actionCost(r, sheet, c.consumables);
    if (
      !best ||
      (cost.complete && !best.cost.complete) ||
      (cost.complete === best.cost.complete &&
        cost.knownCost < best.cost.knownCost)
    ) {
      best = { label: c.label, cost };
    }
  }
  return best ?? null;
}

// Compute total normal spawn weight of the same family that a blocking choice would exclude from future Exalts.
function blockedNormalWeight(r: Rules, modId: string): number {
  const m = r.mods[modId];
  if (!m) return 0;
  const groups = new Set(m.groups);
  let sum = 0;
  for (const row of r.b.normal) {
    if (
      row.side === m.generation_type &&
      row.groups.some((g) => groups.has(g)) &&
      typeof row.weight?.value === "number"
    ) {
      sum += row.weight.value;
    }
  }
  return sum;
}

export function evaluateRevealChoices(
  r: Rules,
  item: ItemState,
  goal: Objective,
  sheet: PriceSheet,
  limits: CraftLimits,
): { decision: RevealDecision; plans: CraftPlan[] } | null {
  const h = item.hidden;
  if (!h?.options?.length) return null;

  const startProg = goalProgress(r, item, goal);
  const sensitive = goalHasValueThresholds(goal);
  const verdicts: RevealChoiceVerdict[] = [];
  const plans: CraftPlan[] = [];

  for (const modId of h.options) {
    const m = r.mods[modId];
    const label = plainText(m?.text || m?.name || modId);
    const chosen = action(r, item, { id: "choose", outcomes: [modId] });
    if (chosen.status !== "applied") {
      verdicts.push({
        modId,
        label,
        status: "blocked",
        reason: "reason" in chosen ? chosen.reason : "Недопустимый вариант.",
        hits: 0,
        need: startProg?.need ?? 1,
        wanted: 0,
        unwanted: 0,
        preservesProtected: false,
        removalCost: null,
        blockedWeight: 0,
      });
      continue;
    }
    const afterItem = chosen.item;
    // Fill max/min roll to check goal reachability (note: chosen roll is revealed on select).
    const filled = fillRolls(r, afterItem).item;
    const maxFilled: ItemState = {
      ...afterItem,
      affixes: afterItem.affixes.map((a) =>
        a.values
          ? a
          : { ...a, values: r.mods[a.modId].stats.map((s) => s.max) },
      ),
    };
    const evalRes = evaluateGoal(
      r,
      sensitive ? maxFilled : filled,
      goal,
    );
    const prog = goalProgress(r, sensitive ? maxFilled : filled, goal);
    const preservesProtected =
      !startProg ||
      !prog ||
      !startProg.protectedMetGroups.some((was, i) => was && !prog.metGroups[i]);
    const removalCost = cheapestDesecratedRemoval(r, afterItem, modId, sheet);
    const blkWeight = blockedNormalWeight(r, modId);
    const verdictStatus =
      evalRes.status === "met"
        ? "met"
        : evalRes.status === "blocked"
          ? "blocked"
          : evalRes.status === "unknown"
            ? "unknown"
            : "pending";
    verdicts.push({
      modId,
      label,
      status: verdictStatus,
      reason: evalRes.reason,
      hits: prog?.hits ?? 0,
      need: prog?.need ?? 1,
      wanted: prog?.wanted ?? 0,
      unwanted: prog?.unwanted ?? 0,
      preservesProtected,
      removalCost,
      blockedWeight: blkWeight,
    });
  }

  // Sort choices: non-blocked & preserves protected -> met -> higher progress -> wanted-unwanted -> lower removal cost / higher blocking weight.
  const ranked = [...verdicts].sort((a, b) => {
    const okA = a.status !== "blocked" && a.preservesProtected ? 1 : 0;
    const okB = b.status !== "blocked" && b.preservesProtected ? 1 : 0;
    if (okB !== okA) return okB - okA;
    const metA = a.status === "met" ? 1 : 0;
    const metB = b.status === "met" ? 1 : 0;
    if (metB !== metA) return metB - metA;
    if (b.hits !== a.hits) return b.hits - a.hits;
    const prefDiff = b.wanted - b.unwanted - (a.wanted - a.unwanted);
    if (prefDiff !== 0) return prefDiff;
    const costA = a.removalCost?.cost.complete
      ? a.removalCost.cost.knownCost
      : Infinity;
    const costB = b.removalCost?.cost.complete
      ? b.removalCost.cost.knownCost
      : Infinity;
    if (costA !== costB) return costA - costB;
    return b.blockedWeight - a.blockedWeight;
  });

  const hasSufficientOption = ranked.some(
    (v) => v.status === "met" && v.preservesProtected,
  );
  const canReroll = !!h.reroll;
  const recommendReroll = canReroll && !hasSufficientOption;
  const rerollNote = canReroll
    ? hasSufficientOption
      ? "В текущей тройке уже есть вариант, выполняющий цель — переброс через Omen of Abyssal Echoes не требуется."
      : "Доступен один переброс через Omen of Abyssal Echoes. Точное распределение следующей тройки и возврат к первому набору в клиенте не гарантируются — сравните с ценой снятия и нового цикла."
    : undefined;

  const comparisonBranches: PlanBranch[] = ranked.map((v) => ({
    condition:
      (v.status === "met"
        ? "✓ Выполняет цель: "
        : v.status === "blocked"
          ? "✗ Блокирует цель: "
          : "Вариант: ") + v.label,
    probability: 1,
    nextAction:
      v.status === "met"
        ? "Выбрать и остановиться"
        : v.status === "blocked"
          ? "Не выбирать"
          : v.removalCost
            ? `Выбрать (снятие: ${v.removalCost.label})`
            : "Выбрать и пересчитать",
    expectedEffect:
      v.status === "met"
        ? "Все обязательные условия выполняются сразу после выбора."
        : v.status === "blocked"
          ? v.reason
          : `${v.reason}${v.removalCost?.cost.complete ? ` Цена безопасного снятия: ${v.removalCost.cost.knownCost} Ex.` : ""}${v.blockedWeight > 0 ? ` Временная блокировка семейства (вес ${v.blockedWeight}).` : ""}`,
    riskNote: !v.preservesProtected
      ? "Нарушает защищённое условие."
      : undefined,
  }));

  for (const v of ranked) {
    if (v.status === "blocked" || !v.preservesProtected) continue;
    const isMet = v.status === "met";
    const stepCost: CostBreakdown = {
      knownCost: 0,
      missingItems: [],
      complete: true,
      items: [],
    };
    const remCost = v.removalCost?.cost;
    const limitations: string[] = [];
    if (!isMet) {
      limitations.push(
        "Сравнение по текущим трём вариантам выполнено без вымышленных весов будущих раскрытий.",
      );
      if (v.removalCost && !remCost?.complete) {
        limitations.push(
          "Неполные цены для снятия десекрации: " +
            (remCost?.missingItems.join(", ") ?? ""),
        );
      }
    }
    plans.push({
      id: `choose::${v.modId}`,
      name: `Выбрать: ${v.label}`,
      description: isMet
        ? "Вариант из показанной тройки сразу выполняет цель (без дополнительных затрат)."
        : `Выбор из показанной тройки (${v.hits}/${v.need} обязательных условий).`,
      version: ODDS_ENGINE_VERSION,
      catalogPatch: r.c.data.manifest.patch,
      nextStep: {
        kind: "action",
        actionId: "choose",
        name: `Выбрать: ${v.label}`,
        omens: [],
        omenNames: [],
        outcomes: [v.modId],
        consumables: [],
        expectedEffect: isMet
          ? "Завершить выбор раскрытой десекрации и остановиться."
          : `Выбрать ${v.label} и перейти к следующему шагу${v.removalCost ? ` (при сбросе: ${v.removalCost.label})` : ""}.`,
        stepCost,
        stepChance: isMet ? 1 : 0,
        stepProgress: v.need > 0 ? v.hits / v.need : 0,
        risk: { loseCondition: 0, loseProtected: 0, brick: 0, total: 0 },
        source: isMet ? "guaranteed" : "gap",
      },
      branches: comparisonBranches,
      stopCondition: isMet
        ? "Остановиться сразу после выбора."
        : "После выбора продолжить доработку или снять десекрацию через Omen of Light + Orb of Annulment.",
      deviationAdvice:
        rerollNote ??
        "После выбора свойства обновите предмет для расчёта следующего шага.",
      attemptSuccess: isMet ? 1 : 0,
      horizonSuccess: isMet ? 1 : 0,
      ci: isMet ? { low: 1, high: 1, center: 1 } : { low: 0, high: 1, center: 0 },
      runs: 1,
      completed: isMet ? 1 : 0,
      unfinished: isMet ? 0 : 1,
      unknownRuns: 0,
      successes: isMet ? 1 : 0,
      source: isMet ? "guaranteed" : "gap",
      risk: { loseCondition: 0, loseProtected: 0, brick: 0, total: 0 },
      wantedRate: v.wanted,
      unwantedRate: v.unwanted,
      expectedSteps: 1,
      cost: {
        stepCost: 0,
        attemptCost: 0,
        expectedTotalCost: isMet ? 0 : null,
        expectedToStop: 0,
        complete: true,
        missingItems: [],
        baseIncluded: false,
      },
      restartsAllowed: limits.allowRestart,
      accuracyLabel: isMet ? "точный расчёт" : "ручной выбор",
      limitations,
    });
  }

  // If Abyssal Echoes is active and NO current option satisfies the goal, add a manual reroll option.
  if (canReroll && !hasSufficientOption) {
    const bestRemoval = ranked.find((v) => v.removalCost)?.removalCost;
    plans.push({
      id: "reroll::echoes",
      name: "Перебросить варианты (Omen of Abyssal Echoes)",
      description:
        "Ни один из трёх вариантов не закрывает цель. Можно использовать активированный переброс Echoes до выбора.",
      version: ODDS_ENGINE_VERSION,
      catalogPatch: r.c.data.manifest.patch,
      nextStep: {
        kind: "action",
        actionId: "reroll",
        name: "Перебросить варианты (Abyssal Echoes)",
        omens: [],
        omenNames: [],
        consumables: [],
        expectedEffect:
          "Получить новую тройку предложений на той же стороне (Echoes уже потрачен при раскрытии).",
        stepCost: { knownCost: 0, missingItems: [], complete: true, items: [] },
        stepChance: 0,
        stepProgress: 0,
        risk: { loseCondition: 0, loseProtected: 0, brick: 0, total: 0 },
        source: "gap",
      },
      branches: comparisonBranches,
      stopCondition:
        "После переброса сравните новую тройку; если снова промах — выберите наименее вредный мод и снимите десекрацию.",
      deviationAdvice:
        (rerollNote ?? "") +
        (bestRemoval?.cost.complete
          ? ` Цена снятия после промаха (${bestRemoval.label}): ${bestRemoval.cost.knownCost} Ex.`
          : ""),
      attemptSuccess: 0,
      horizonSuccess: 0,
      ci: { low: 0, high: 1, center: 0 },
      runs: 0,
      completed: 0,
      unfinished: 0,
      unknownRuns: 0,
      successes: 0,
      source: "gap",
      risk: { loseCondition: 0, loseProtected: 0, brick: 0, total: 0 },
      wantedRate: 0,
      unwantedRate: 0,
      expectedSteps: 2,
      cost: {
        stepCost: 0,
        attemptCost: 0,
        expectedTotalCost: null,
        expectedToStop: 0,
        complete: true,
        missingItems: [],
        baseIncluded: false,
      },
      restartsAllowed: limits.allowRestart,
      accuracyLabel: "ручной выбор",
      limitations: [
        "Распределение следующей тройки раскрытия не подтверждено. Возможность возврата к первому набору требует проверки в клиенте.",
      ],
    });
  }

  return {
    decision: {
      side: h.side,
      canReroll,
      hasSufficientOption,
      recommendReroll,
      rerollNote,
      choices: ranked,
    },
    plans,
  };
}

// ---- Exact small-graph MDP / AND-OR solver (for exhaustive verification) ----

export type SmallGraphAction = {
  id: string;
  label: string;
  cost: number;
  outcomes: Array<{
    nextState: string;
    probability: number;
    lost?: boolean;
    brick?: boolean;
  }>;
};

export type SmallGraphProblem = {
  start: string;
  goalStates: Set<string>;
  actionsFor: (state: string) => SmallGraphAction[];
  maxDepth: number;
};

export type ExactGraphSolution = {
  bestAction: string | null;
  success: number;
  expectedCost: number;
  risk: number;
  exploredStates: number;
};

export function solveExactGraph(
  problem: SmallGraphProblem,
  objective: "max_chance" | "min_cost" | "min_risk" = "max_chance",
): ExactGraphSolution {
  const memo = new Map<string, ExactGraphSolution>();
  let explored = 0;

  function solve(state: string, depth: number): ExactGraphSolution {
    if (problem.goalStates.has(state)) {
      return {
        bestAction: "stop",
        success: 1,
        expectedCost: 0,
        risk: 0,
        exploredStates: 0,
      };
    }
    const key = `${state}@${depth}`;
    const hit = memo.get(key);
    if (hit) return hit;
    explored++;

    let best: ExactGraphSolution = {
      bestAction: null,
      success: 0,
      expectedCost: 0,
      risk: 0,
      exploredStates: explored,
    };

    if (depth >= problem.maxDepth) {
      memo.set(key, best);
      return best;
    }

    for (const act of problem.actionsFor(state)) {
      let success = 0;
      let expectedCost = act.cost;
      let risk = 0;
      for (const out of act.outcomes) {
        const sub = solve(out.nextState, depth + 1);
        success += out.probability * sub.success;
        expectedCost += out.probability * sub.expectedCost;
        const stepRisk = out.lost || out.brick ? 1 : sub.risk;
        risk += out.probability * stepRisk;
      }
      const cand: ExactGraphSolution = {
        bestAction: act.id,
        success,
        expectedCost,
        risk,
        exploredStates: explored,
      };
      if (isBetterExact(cand, best, objective)) best = cand;
    }

    memo.set(key, best);
    return best;
  }

  const res = solve(problem.start, 0);
  return { ...res, exploredStates: explored };
}

function isBetterExact(
  a: ExactGraphSolution,
  b: ExactGraphSolution,
  mode: "max_chance" | "min_cost" | "min_risk",
) {
  if (b.bestAction === null && a.success > 0) return true;
  if (a.success === 0 && b.success > 0) return false;
  if (mode === "max_chance") {
    if (Math.abs(a.success - b.success) > 1e-12) return a.success > b.success;
    return a.expectedCost < b.expectedCost;
  }
  if (mode === "min_cost") {
    const ratioA = a.success > 0 ? a.expectedCost / a.success : Infinity;
    const ratioB = b.success > 0 ? b.expectedCost / b.success : Infinity;
    if (Math.abs(ratioA - ratioB) > 1e-12) return ratioA < ratioB;
    return a.success > b.success;
  }
  if (Math.abs(a.risk - b.risk) > 1e-12) return a.risk < b.risk;
  return a.success > b.success;
}

// ---- Main Craft Planner ----

export function planCraft(
  r: Rules,
  item: ItemState,
  goal: Objective,
  rawSheet?: Partial<PriceSheet>,
  rawLimits?: Partial<CraftLimits>,
  hooks: {
    shouldCancel?: () => boolean;
    onProgress?: (stage: string, done: number, total: number) => void;
  } = {},
): PlanResult {
  const startedAt = Date.now();
  const sheet = priceSheetSchema.parse(rawSheet ?? {});
  const limits = craftLimitsSchema.parse(rawLimits ?? {});
  const verifySeed = limits.seed + 99991;
  const leagueMode = limits.includeLegacyConsumables ? "standard" : "league";
  const statsBase = () => ({
    elapsedMs: Date.now() - startedAt,
    seed: limits.seed,
    verifySeed,
    engineVersion: ODDS_ENGINE_VERSION,
    catalogPatch: r.c.data.manifest.patch,
  });

  // 1. Validate item state (never treat unknown / unidentified / missing rolls as empty!).
  if (item.unidentified) {
    return {
      status: "unknown",
      reason:
        "Предмет не опознан. Опознайте вещь и импортируйте её фактические свойства.",
      plans: [],
      unmodelledActions: [],
      missingData: ["unidentified"],
      searchStats: {
        ...statsBase(),
        exploredStates: 0,
        timedOut: false,
        limitReached: false,
        cancelled: false,
      },
    };
  }
  const calc = calculateItem(r, item);
  if (calc.status !== "calculated") {
    return {
      status: calc.status,
      reason: calc.issues.map((i) => i.reason).join(" "),
      plans: [],
      unmodelledActions: [],
      missingData: calc.issues.map((i) => i.field),
      searchStats: {
        ...statsBase(),
        exploredStates: 0,
        timedOut: false,
        limitReached: false,
        cancelled: false,
      },
    };
  }

  // 2. Validate goal compatibility.
  const assessment = evaluateGoal(r, item, goal, calc);
  if (assessment.status === "empty") {
    return {
      status: "unknown",
      reason: assessment.reason,
      plans: [],
      unmodelledActions: [],
      missingData: ["goal"],
      searchStats: {
        ...statsBase(),
        exploredStates: 0,
        timedOut: false,
        limitReached: false,
        cancelled: false,
      },
    };
  }
  if (assessment.status === "blocked" || assessment.status === "unknown") {
    return {
      status: assessment.status,
      reason:
        assessment.status === "blocked"
          ? assessment.reason +
            " Можно начать заново на другой базе с сохранением цели и истории."
          : assessment.reason,
      plans: [],
      unmodelledActions: [],
      searchStats: {
        ...statsBase(),
        exploredStates: 0,
        timedOut: false,
        limitReached: false,
        cancelled: false,
      },
    };
  }

  // 3. Goal already met -> zero-cost Stop recommendation!
  if (assessment.status === "met") {
    const stopStep: PlannedStep = {
      kind: "stop",
      name: "Остановиться",
      omens: [],
      omenNames: [],
      consumables: [],
      expectedEffect: "Цель уже достигнута — дополнительные траты не нужны.",
      stepCost: { knownCost: 0, missingItems: [], complete: true, items: [] },
      stepChance: 1,
      stepProgress: 1,
      risk: { loseCondition: 0, loseProtected: 0, brick: 0, total: 0 },
      source: "guaranteed",
    };
    const metPlan: CraftPlan = {
      id: "stop-met",
      name: "Остановиться (цель достигнута)",
      description:
        "Все обязательные условия уже выполнены. Рекомендуется остановиться без дальнейших расходов.",
      version: ODDS_ENGINE_VERSION,
      catalogPatch: r.c.data.manifest.patch,
      nextStep: stopStep,
      branches: [
        {
          condition: "Все обязательные условия выполнены",
          probability: 1,
          nextAction: "Остановиться",
          expectedEffect: "Сохранить предмет без затрат.",
        },
      ],
      stopCondition: "Цель достигнута.",
      deviationAdvice:
        "Если вы решите улучшить вещь дальше, импортируйте новое состояние.",
      attemptSuccess: 1,
      horizonSuccess: 1,
      ci: { low: 1, high: 1, center: 1 },
      runs: 1,
      completed: 1,
      unfinished: 0,
      unknownRuns: 0,
      successes: 1,
      source: "guaranteed",
      risk: { loseCondition: 0, loseProtected: 0, brick: 0, total: 0 },
      wantedRate: assessment.wanted,
      unwantedRate: assessment.unwanted,
      expectedSteps: 0,
      cost: {
        stepCost: 0,
        attemptCost: 0,
        completedAttemptCost: 0,
        expectedTotalCost: 0,
        expectedToStop: 0,
        complete: true,
        missingItems: [],
        baseIncluded: false,
      },
      restartsAllowed: false,
      accuracyLabel: "точный расчёт",
      limitations: [],
    };
    return {
      status: "met",
      reason:
        "Цель достигнута. Предлагается остановиться без дополнительных затрат.",
      plans: [metPlan],
      unmodelledActions: [],
      searchStats: {
        ...statsBase(),
        exploredStates: 1,
        timedOut: false,
        limitReached: false,
        cancelled: false,
      },
    };
  }

  // 3b. P1-1: If desecration options are already revealed, evaluate & compare the 3 known choices directly!
  if (item.hidden?.options?.length === 3) {
    const revealEval = evaluateRevealChoices(r, item, goal, sheet, limits);
    if (revealEval) {
      const unmodelled: UnmodelledActionNote[] = item.hidden.reroll
        ? [
            {
              id: "reroll",
              name: "Переброс раскрытия (Omen of Abyssal Echoes)",
              reason:
                "Распределение новой тройки раскрытия не подтверждено в каталоге — решение показано по текущим трём вариантам.",
            },
          ]
        : [];
      return {
        status: revealEval.plans.length ? "planned" : "blocked",
        reason: revealEval.decision.hasSufficientOption
          ? "Решение по текущим трём вариантам раскрытия: найден вариант, выполняющий цель."
          : revealEval.plans.length
            ? "Решение по текущим трём вариантам раскрытия рассчитано без догадок о весах будущих раскрытий."
            : "Все три предложенных варианта блокируют цель или нарушают защищённые условия.",
        plans: revealEval.plans,
        revealDecision: revealEval.decision,
        unmodelledActions: unmodelled,
        searchStats: {
          ...statsBase(),
          exploredStates: 4,
          timedOut: false,
          limitReached: false,
          cancelled: false,
        },
      };
    }
  }

  // 4. Deterministic auxiliary shortcuts (Influence Rune, Quality, Catalyst, Socket + Rune for `total` goals)
  // and structured zero-guessed-weight Desecration guidance.
  const excluded = new Set(limits.excludedConsumables);
  const startProg = goalProgress(r, item, goal)!;
  const targets = summarizeGoalGroups(r, goal, startProg.metGroups, item.ilvl ?? 100);
  const desecrationGuide = buildDesecrationGuidance(r, item, goal, targets, sheet);
  const auxiliaryPlans = findAuxiliaryShortcuts(
    r,
    item,
    goal,
    sheet,
    limits,
    excluded,
  );
  const { modelled, unmodelled } = candidateActionsFor(
    r,
    item,
    excluded,
    limits.consumableCaps,
    targets,
    limits.includeLegacyConsumables,
  );

  // 4b. Fast Exact SSP MDP Solver for mod / open_slot / single-res goals!
  // Solves multi-step crafts (even 0.01% 4-mod goals) analytically without Monte Carlo noise or survivorship bias.
  if (canCompileMdp(r, goal) && !item.hidden && !item.forgemarks?.length) {
    const mdpRes = solveCraftMdp(
      r,
      item,
      goal,
      sheet,
      {
        excludedConsumables: limits.excludedConsumables,
        consumableCaps: limits.consumableCaps,
        allowRestart: limits.allowRestart,
        includeLegacyConsumables: limits.includeLegacyConsumables,
        allowIntervalWeights: limits.allowIntervalWeights,
        budget: limits.budget,
        maxDepth: limits.maxDepth,
        maxNodes: limits.maxNodes,
        timeoutMs: limits.timeoutMs,
      },
      isRedundantOmen,
      actionLabel,
      describeEffect,
      hooks.shouldCancel,
    );
    if (mdpRes && mdpRes.plans.length > 0) {
      const baseInfo = baseReplacementCost(r, sheet);
      const missSalvage = sheet.missSalvage ?? 0;
      const modeNames: Record<"economical" | "max_chance" | "safe", string> = {
        economical: "оптимальный маршрут по цене (MDP)",
        max_chance: "максимальный шанс (MDP)",
        safe: "безопасный маршрут (MDP)",
      };
      const mdpCraftPlans: CraftPlan[] = [
        ...auxiliaryPlans,
        ...mdpRes.plans.map((mp): CraftPlan => {
          const stepName = mp.firstAction.victimModId
            ? `${actionLabel(r, mp.firstAction.id, mp.firstAction.omens)} → заменить «${plainText(r.mods[mp.firstAction.victimModId]?.name || mp.firstAction.victimModId)}»`
            : actionLabel(r, mp.firstAction.id, mp.firstAction.omens);
          const limitations: string[] = [];
          if (!mp.completePricing) {
            limitations.push(
              "Неполные цены: отсутствуют котировки для " +
                mp.missingItems.join(", ") +
                ".",
            );
          }
          if (!limits.allowRestart && mp.attemptSuccess < 1 - 1e-9) {
            limitations.push(
              "Перезапуск отключён: при шансе < 100% цена до гарантированного успеха не выводится — показана стоимость одной попытки.",
            );
          }
          if (mp.estimatedWeights && mp.missingWeightMods.length > 0) {
            limitations.push(
              `Интервальная оценка весов: в снимке PoE2DB отсутствуют веса для ${mp.missingWeightMods.length} модов (${mp.missingWeightMods.slice(0, 3).join(", ")}${mp.missingWeightMods.length > 3 ? " и др." : ""}).`,
            );
          }
          const ci: ConfidenceInterval = mp.weightBounds
            ? {
                low: Math.min(mp.attemptSuccess, mp.weightBounds.low),
                high: Math.max(mp.attemptSuccess, mp.weightBounds.high),
                center: mp.attemptSuccess,
              }
            : {
                low: mp.attemptSuccess,
                high: mp.attemptSuccess,
                center: mp.attemptSuccess,
              };
          const restartNeeded = mp.attemptSuccess < 1 - 1e-9 && limits.allowRestart;
          return {
            id: mp.id,
            name: `${stepName} → ${modeNames[mp.mode]}`,
            description:
              mp.mode === "economical"
                ? "Точная многошаговая политика (SSP MDP), минимизирующая ожидаемую стоимость достижения цели с учётом перезапусков."
                : mp.mode === "max_chance"
                  ? "Точная многошаговая политика (DP), максимизирующая шанс достижения цели за одну попытку."
                  : "Безопасная политика без риска потери выполненных условий и без тупиков на продолжении.",
            version: ODDS_ENGINE_VERSION,
            catalogPatch: r.c.data.manifest.patch,
            nextStep: {
              kind: "action",
              actionId: mp.firstAction.id,
              name: stepName,
              omens: mp.firstAction.omens,
              omenNames: mp.firstAction.omens.map(
                (o) => r.c.data.base_items[o]?.name ?? o,
              ),
              outcomes: mp.firstAction.victimModId
                ? [mp.firstAction.victimModId]
                : undefined,
              consumables: mp.firstAction.consumables,
              expectedEffect: describeEffect(
                r,
                mp.firstAction.id,
                mp.firstAction.omens,
              ),
              stepCost: mp.firstAction.cost,
              stepChance: mp.firstAction.stepChance,
              stepProgress: mp.firstAction.stepProgress,
              risk: mp.firstAction.stepRisk,
              source: mp.estimatedWeights
                ? "interval_weights"
                : mp.firstAction.stepSource,
              victims: mp.firstAction.victims,
            },
            branches: mp.branches,
            stepsPreview: mp.timeline,
            stopCondition:
              "Остановиться сразу после выполнения всех обязательных групп условий (или сменить базу, если стоимость доработки выше перезапуска).",
            deviationAdvice:
              "После применения валюты обновите описание вещи (Alt+C). Помощник сверит фактические свойства, предложит подтвердить расход и пересчитает оптимальный шаг.",
            attemptSuccess: mp.attemptSuccess,
            horizonSuccess: mp.attemptSuccess,
            conditionalSuccess: mp.attemptSuccess,
            ci,
            weightBounds: mp.weightBounds,
            missingWeightMods: mp.missingWeightMods.length
              ? mp.missingWeightMods
              : undefined,
            solverKind: "mdp",
            runs: 1,
            completed: 1,
            unfinished: 0,
            unknownRuns: 0,
            successes: mp.attemptSuccess,
            source: mp.estimatedWeights
              ? "interval_weights"
              : mp.attemptSuccess >= 1 - 1e-9 && mp.firstAction.stepChance >= 1 - 1e-9
                ? "guaranteed"
                : "community_weights",
            risk: mp.risk,
            ...(mp.exactFirstStepBrick !== undefined
              ? { exactFirstStepBrick: mp.exactFirstStepBrick }
              : {}),
            wantedRate: 0,
            unwantedRate: 0,
            expectedSteps: mp.expectedSteps,
            cost: {
              stepCost: mp.firstAction.cost.knownCost,
              attemptCost: mp.attemptCost,
              completedAttemptCost: mp.attemptCost,
              expectedTotalCost: mp.expectedTotalCost,
              expectedToStop: mp.attemptCost,
              complete: mp.completePricing,
              missingItems: mp.missingItems,
              baseIncluded: restartNeeded && baseInfo.complete,
              ...(missSalvage > 0 ? { missSalvageIncluded: true } : {}),
              ...(mp.budget ? { budget: mp.budget } : {}),
            },
            restartsAllowed: limits.allowRestart,
            accuracyLabel: mp.estimatedWeights
              ? "интервальная оценка"
              : "точный расчёт",
            limitations,
          };
        }),
      ];

      const mdpTips = buildTacticalTips(r, item, goal, mdpCraftPlans, targets);
      return {
        status: "planned",
        reason: mdpCraftPlans.some((p) => p.source === "interval_weights")
          ? "Оптимальные маршруты рассчитаны точным многошаговым солвером (MDP) с интервальной оценкой недостающих весов."
          : "Оптимальные маршруты рассчитаны точным многошаговым солвером (SSP MDP) без шума симуляции.",
        plans: mdpCraftPlans,
        ...(mdpTips.length ? { craftTips: mdpTips } : {}),
        ...(desecrationGuide ? { desecrationGuide } : {}),
        unmodelledActions: unmodelled,
        searchStats: {
          ...statsBase(),
          exploredStates: mdpRes.exploredStates,
          timedOut: false,
          limitReached: false,
          cancelled: false,
        },
      };
    }
  }

  if (!modelled.length && !auxiliaryPlans.length) {
    if (item.hidden && !item.hidden.options) {
      return {
        status: "unknown",
        reason:
          "Вероятности раскрытия десекрации не подтверждены. Раскройте предмет у Well of Souls (при необходимости заранее включив Omen of Abyssal Echoes) и передайте три выпавших варианта — помощник сравнит их по цели и цене снятия.",
        plans: [],
        unmodelledActions: unmodelled,
        searchStats: {
          ...statsBase(),
          exploredStates: 1,
          timedOut: false,
          limitReached: false,
          cancelled: false,
        },
      };
    }
    const resourceExhausted =
      limits.excludedConsumables.length > 0 ||
      Object.keys(limits.consumableCaps).length > 0;
    return {
      status: resourceExhausted ? "blocked" : "unknown",
      reason: resourceExhausted
        ? "Для текущего состояния нет разрешённых расходников. Проверьте исключения и остаток ресурсов."
        : "Нет подтверждённых действий с известными вероятностями для текущего состояния.",
      plans: [],
      unmodelledActions: unmodelled,
      searchStats: {
        ...statsBase(),
        exploredStates: 1,
        timedOut: false,
        limitReached: false,
        cancelled: false,
      },
    };
  }

  // 5. Evaluate immediate 1-step odds for all candidate first actions.
  let exploredStates = 1;
  let timedOut = false;
  let limitReached = false;
  let cancelled = false;
  const missingData = new Set<string>();
  const hasProtectedMet = startProg.protectedMetGroups.some(Boolean);
  let excludedByProtection = 0;

  type FirstEval = {
    cand: CandidateAction;
    cost: CostBreakdown;
    stepSuccess: number;
    stepProgress: number;
    stepRisk: RiskMetrics;
    stepSource: OddsSource;
    stepExact: boolean;
    stepWanted: number;
    stepUnwanted: number;
    family: string;
  };

  const evaluatedFirst: FirstEval[] = [];
  for (let i = 0; i < modelled.length; i++) {
    if (hooks.shouldCancel?.()) {
      cancelled = true;
      break;
    }
    if (Date.now() - startedAt > limits.timeoutMs) {
      timedOut = true;
      break;
    }
    if (exploredStates >= limits.maxNodes) {
      limitReached = true;
      break;
    }
    const cand = modelled[i];
    if (hooks.onProgress) hooks.onProgress("step", i, modelled.length);
    const odds = actionOdds(
      r,
      item,
      goal,
      { id: cand.id, omens: cand.omens, leagueMode },
      {
        budget: Math.min(2000, limits.maxNodes),
        samples: Math.min(200, limits.samples),
        seed: limits.seed + i,
        allowIntervalWeights: limits.allowIntervalWeights,
        shouldCancel: hooks.shouldCancel,
      },
    );
    exploredStates++;
    if ("reason" in odds) {
      missingData.add(odds.reason);
      continue;
    }
    // P2: Hard exclusion BEFORE ranking if this action can touch any currently-met `protect: true` group!
    if (hasProtectedMet && (odds.risk.loseProtected ?? 0) > 0) {
      excludedByProtection++;
      continue;
    }
    // P1-5: Never shortlist premature Divine Orb when max rolls cannot reach the goal!
    if (
      actionFamily(r, cand.id) === "ModValues" &&
      !canReachGoalByDivine(r, item, goal)
    ) {
      continue;
    }
    const cost = actionCost(r, sheet, cand.consumables);
    evaluatedFirst.push({
      cand,
      cost,
      stepSuccess: odds.success,
      stepProgress: odds.progress,
      stepRisk: odds.risk,
      stepSource: odds.source,
      stepExact: odds.status === "exact",
      stepWanted: odds.wanted,
      stepUnwanted: odds.unwanted,
      family: actionFamily(r, cand.id),
    });
  }

  if (cancelled) {
    return {
      status: "partial",
      reason: "Расчёт остановлен по запросу.",
      plans: [],
      unmodelledActions: unmodelled,
      searchStats: {
        ...statsBase(),
        exploredStates,
        timedOut,
        limitReached,
        cancelled: true,
      },
    };
  }

  if (!evaluatedFirst.length) {
    if (excludedByProtection > 0) {
      return {
        status: "blocked",
        reason:
          "Все доступные действия рискуют потерять защищённое свойство (отмеченное как «нельзя терять»). Снимите защиту с одного из условий или выберите другую заготовку.",
        plans: [],
        unmodelledActions: unmodelled,
        searchStats: {
          ...statsBase(),
          exploredStates,
          timedOut,
          limitReached,
          cancelled: false,
        },
      };
    }
    return {
      status: timedOut || limitReached ? "partial" : "unknown",
      reason:
        timedOut || limitReached
          ? "Достигнут лимит времени или поиска до завершения оценки первого шага. Невозможность цели не доказана."
          : missingData.size > 0
            ? [...missingData].slice(0, 2).join(" ")
            : "Не удалось рассчитать вероятности для доступных действий.",
      plans: [],
      unmodelledActions: unmodelled,
      missingData: [...missingData],
      searchStats: {
        ...statsBase(),
        exploredStates,
        timedOut,
        limitReached,
        cancelled: false,
      },
    };
  }

  // Pick diverse candidate first steps: keep best, cheapest, and safest per family
  // (up to 16 so Fracture/Flux/Essence/Exalt/Chaos/Annul/Divine aren't starved).
  const shortlist: FirstEval[] = [];
  const seenKeys = new Set<string>();
  const addShort = (e: FirstEval | undefined) => {
    if (!e) return;
    const k = e.cand.consumables.join("|");
    if (seenKeys.has(k)) return;
    seenKeys.add(k);
    shortlist.push(e);
  };

  const byFamily = new Map<string, FirstEval[]>();
  for (const e of evaluatedFirst) {
    const arr = byFamily.get(e.family) ?? [];
    arr.push(e);
    byFamily.set(e.family, arr);
  }
  for (const arr of byFamily.values()) {
    arr.sort(
      (a, b) =>
        b.stepSuccess * 10 +
        b.stepProgress -
        b.stepRisk.total -
        (a.stepSuccess * 10 + a.stepProgress - a.stepRisk.total),
    );
    addShort(arr[0]);
    const priced = arr.filter((x) => x.cost.complete);
    priced.sort((a, b) => a.cost.knownCost - b.cost.knownCost);
    addShort(priced[0]);
    arr.sort(
      (a, b) =>
        a.stepRisk.total - b.stepRisk.total || b.stepSuccess - a.stepSuccess,
    );
    addShort(arr[0]);
  }
  const limitedShortlist = shortlist.slice(0, 16);

  // 6. Build multi-step candidate routes (first step + continuation/recovery style).
  const styles: Array<{ id: FollowUpStyle; label: string; desc: string }> = [
    {
      id: "exalt_fill",
      label: "добор слотов и доработка",
      desc: "Заполняет свободные слоты сферами возвышения, затем при необходимости дорабатывает.",
    },
    {
      id: "safe_stop",
      label: "осторожный (без риска потери после шага)",
      desc: "После первого шага использует только щадящие добавления без риска потерять выполненные условия.",
    },
    {
      id: "chaos_cycle",
      label: "цикл замен (Chaos)",
      desc: "Последовательно заменяет неподходящие свойства сферами хаоса.",
    },
    {
      id: "annul_recover",
      label: "исправление через Annul",
      desc: "При заполнении слотов освобождает место сферой отмены и продолжает.",
    },
    {
      id: "essence_push",
      label: "через гарантированную сущность",
      desc: "Добавляет нужное Crafted-свойство и добирает оставшиеся условия.",
    },
  ];

  const baseInfo = baseReplacementCost(r, sheet);
  const missSalvage = sheet.missSalvage ?? 0;
  const plans: CraftPlan[] = [...auxiliaryPlans];
  const perCandidateNodeBudget = Math.max(
    350,
    Math.floor(limits.maxNodes / Math.max(1, limitedShortlist.length)),
  );
  const totalConfigs = limitedShortlist.length * 2;
  let cfgDone = 0;

  for (const first of limitedShortlist) {
    if (hooks.shouldCancel?.()) {
      cancelled = true;
      break;
    }
    if (Date.now() - startedAt > limits.timeoutMs) {
      timedOut = true;
      break;
    }

    const applicableStyles: typeof styles = [];
    if (first.stepSuccess >= 0.999999) {
      applicableStyles.push(styles[1]);
    } else if (first.family === "RerollRare") {
      applicableStyles.push(styles[2], styles[3]);
    } else if (first.family === "RemoveMod") {
      applicableStyles.push(styles[3], styles[0]);
    } else if (first.family === "replace" || first.family === "upgrade") {
      applicableStyles.push(styles[4], styles[0]);
    } else if (first.family === "FractureRare") {
      applicableStyles.push(styles[2], styles[0]);
    } else {
      applicableStyles.push(styles[0], styles[1]);
    }

    for (const style of applicableStyles) {
      if (hooks.shouldCancel?.()) {
        cancelled = true;
        break;
      }
      if (Date.now() - startedAt > limits.timeoutMs) {
        timedOut = true;
        break;
      }
      if (hooks.onProgress) hooks.onProgress("plan", cfgDone++, totalConfigs);

      const singleStepOnly =
        limits.maxDepth === 1 ||
        first.stepSuccess >= 0.999999 ||
        (style.id === "safe_stop" &&
          item.rarity === "Rare" &&
          slotLimits(r, item).prefix +
            slotLimits(r, item).suffix -
            item.affixes.length <=
            1);

      let attemptSuccess: number;
      let horizonSuccess: number;
      let conditionalSuccess: number;
      let ci: ConfidenceInterval;
      let uBounds: UnfinishedBounds | undefined;
      let runs: number;
      let completed: number;
      let unfinished: number;
      let unknownRuns: number;
      let successes: number;
      let attemptCost: number;
      let completedAttemptCost: number;
      let expectedSteps: number;
      let risk: RiskMetrics;
      let wantedRate: number;
      let unwantedRate: number;
      let completePricing: boolean;
      let missingItems: string[];
      let unknownReasons: string[] = [];
      let successfulCosts: number[];
      let source: OddsSource;
      let accuracyLabel: CraftPlan["accuracyLabel"];
      let branches: PlanBranch[] = [];

      if (singleStepOnly && first.stepExact) {
        attemptSuccess = first.stepSuccess;
        horizonSuccess = first.stepSuccess;
        conditionalSuccess = first.stepSuccess;
        ci = {
          low: attemptSuccess,
          high: attemptSuccess,
          center: attemptSuccess,
        };
        runs = 1;
        completed = 1;
        unfinished = 0;
        unknownRuns = 0;
        successes = attemptSuccess >= 1 ? 1 : 0;
        attemptCost = first.cost.knownCost;
        completedAttemptCost = first.cost.knownCost;
        expectedSteps = 1;
        risk = first.stepRisk;
        wantedRate = first.stepWanted;
        unwantedRate = first.stepUnwanted;
        completePricing = first.cost.complete;
        missingItems = [...first.cost.missingItems];
        successfulCosts = attemptSuccess > 0 ? [attemptCost] : [];
        source = first.stepSource;
        accuracyLabel = "точный расчёт";

        if (attemptSuccess > 0) {
          branches.push({
            condition: "Цель достигнута на этом шаге",
            probability: attemptSuccess,
            nextAction: "Остановиться",
            expectedEffect: "Все обязательные условия выполнены.",
          });
        }
        if (risk.brick > 0) {
          branches.push({
            condition: "Цель навсегда заблокирована на этом шаге",
            probability: risk.brick,
            nextAction: limits.allowRestart
              ? "Остановиться / заменить базу"
              : "Остановиться и пересмотреть цель",
            expectedEffect: limits.allowRestart
              ? baseInfo.complete
                ? `Замена базы стоит ${baseInfo.knownCost} Ex.`
                : "Для оценки перезапуска укажите цену новой базы."
              : "Из этого состояния цель недостижима.",
            riskNote: `Риск необратимого тупика: ${(risk.brick * 100).toFixed(1)}%.`,
          });
        }
        const remMiss = Math.max(0, 1 - attemptSuccess - risk.brick);
        if (remMiss > 1e-9) {
          branches.push({
            condition: "Цель не достигнута (предмет ещё можно доработать)",
            probability: remMiss,
            nextAction: limits.allowRestart
              ? "Пересчитать от нового состояния или заменить базу"
              : "Пересчитать от нового состояния",
            expectedEffect: limits.allowRestart
              ? baseInfo.complete
                ? `Возможен перезапуск на новой базе (${baseInfo.knownCost} Ex).`
                : "Для оценки перезапуска укажите цену новой базы."
              : "Дальнейшие попытки ограничены настройками.",
            riskNote:
              risk.loseCondition > 0
                ? `Риск потерять выполненные условия: ${(risk.loseCondition * 100).toFixed(1)}%.`
                : undefined,
          });
        }
      } else {
        const verify = simulatePolicy(
          r,
          item,
          goal,
          first.cand,
          style.id,
          sheet,
          limits,
          limits.verifySamples,
          verifySeed + plans.length * 37,
          baseInfo,
          perCandidateNodeBudget,
          hooks.shouldCancel,
        );
        exploredStates += verify.exploredStates;
        if (verify.limitReached) limitReached = true;
        // Never emit a fake "planned" route when 100% of simulation trajectories hit unknown!
        if (verify.runs > 0 && verify.unknownRuns >= verify.runs) continue;
        attemptSuccess = verify.attemptSuccess;
        horizonSuccess = verify.horizonSuccess;
        conditionalSuccess = verify.conditionalSuccess;
        ci = verify.ci;
        uBounds = verify.unfinishedBounds;
        runs = verify.runs;
        completed = verify.completed;
        unfinished = verify.unfinished;
        unknownRuns = verify.unknownRuns;
        successes = verify.successes;
        attemptCost = verify.attemptCost;
        completedAttemptCost = verify.completedAttemptCost;
        expectedSteps = verify.expectedSteps;
        // P0-1 invariant: irreversible first-step brick risk cannot vanish over the route!
        const exactBrickFloor = first.stepExact ? first.stepRisk.brick : 0;
        const exactLoseFloor = first.stepExact
          ? first.stepRisk.loseCondition
          : 0;
        const exactTotalFloor = first.stepExact ? first.stepRisk.total : 0;
        const brick = Math.max(verify.risk.brick, exactBrickFloor);
        const loseCondition = Math.max(
          verify.risk.loseCondition,
          exactLoseFloor,
        );
        const loseProtected = Math.max(
          verify.risk.loseProtected ?? 0,
          first.stepExact ? (first.stepRisk.loseProtected ?? 0) : 0,
        );
        risk = {
          loseCondition,
          loseProtected,
          brick,
          total: Math.max(verify.risk.total, brick, loseCondition, exactTotalFloor),
        };
        wantedRate = verify.wantedRate;
        unwantedRate = verify.unwantedRate;
        completePricing = verify.completePricing;
        missingItems = verify.missingItems;
        unknownReasons = verify.unknownReasons;
        successfulCosts = verify.successfulCosts;
        source = "simulation";
        accuracyLabel =
          timedOut || limitReached || unfinished > 0 || unknownRuns > 0
            ? "лучший из найденных"
            : "оценка симуляцией";
        branches = verify.branches;
      }

      // Compute expected total cost using owned first base + salvage R on failed restarts!
      const restartNeeded = attemptSuccess < 1 && limits.allowRestart;
      const allMissing = new Set(missingItems);
      if (restartNeeded && !baseInfo.complete) {
        for (const m of baseInfo.missingItems) allMissing.add(m);
      }
      const totalComplete = allMissing.size === 0;
      let expectedTotalCost: number | null = null;
      if (attemptSuccess > 0) {
        if (attemptSuccess >= 1) {
          expectedTotalCost = attemptCost;
        } else if (limits.allowRestart) {
          expectedTotalCost = expectedRepeatCost({
            baseCost: baseInfo.complete ? baseInfo.knownCost : 0,
            attemptCost,
            missSalvage,
            successRate: attemptSuccess,
            firstOwned: true,
          });
        } else {
          // P1-7: Non-restartable item with p < 1 must NOT show attemptCost/p as guaranteed cost to goal!
          expectedTotalCost = null;
        }
      }

      // Optional deferred budget metrics (correctly accounting for already-owned 1st base & salvage R!).
      let budgetSummary: PlanCostSummary["budget"];
      if (limits.budget && limits.budget > 0) {
        const closed = budgetAttemptOdds(
          attemptSuccess,
          attemptCost,
          limits.budget,
          {
            firstAttemptOwned: true,
            replacementBaseCost: baseInfo.complete ? baseInfo.knownCost : 0,
            missSalvage,
            allowRestart: limits.allowRestart,
          },
        );
        const sorted = [...successfulCosts].sort((a, b) => a - b);
        const mean = sorted.length
          ? sorted.reduce((a, b) => a + b, 0) / sorted.length
          : null;
        const p50 = sorted.length
          ? sorted[Math.floor((sorted.length - 1) * 0.5)]
          : null;
        budgetSummary = {
          budget: limits.budget,
          attempts: closed.attempts,
          budgetSuccess: closed.budgetSuccess,
          exhaustionChance: closed.exhaustionChance,
          successfulMeanCost: mean,
          successfulP50Cost: p50,
        };
      }

      const limitations: string[] = [];
      if (!totalComplete) {
        limitations.push(
          "Неполные цены: отсутствуют котировки для " +
            [...allMissing].join(", ") +
            ".",
        );
      }
      if (!limits.allowRestart && attemptSuccess < 1) {
        limitations.push(
          "Перезапуск отключён: при шансе < 100% цена до гарантированного успеха не выводится — показана стоимость одной попытки.",
        );
      }
      if (unfinished > 0) {
        limitations.push(
          `Не завершено ${unfinished} из ${runs} прогонов (глубина ${limits.maxDepth}): успех за горизонт ${(horizonSuccess * 100).toFixed(1)}% (условно среди завершённых — ${(conditionalSuccess * 100).toFixed(1)}%).`,
        );
      }
      if (unknownRuns > 0) {
        limitations.push(
          `Неизвестный исход в ${unknownRuns} из ${runs} прогонов${unknownReasons.length ? ` (${unknownReasons[0]})` : ""}.`,
        );
      }
      if (timedOut || limitReached) {
        limitations.push(
          "Достигнут лимит исследования — показан лучший из найденных вариантов.",
        );
      }

      const stepName = actionLabel(r, first.cand.id, first.cand.omens);
      const victims = computeVictimBreakdown(
        r,
        item,
        goal,
        first.cand.id,
        first.cand.omens,
        leagueMode,
      );
      const nextStep: PlannedStep = {
        kind: "action",
        actionId: first.cand.id,
        name: stepName,
        omens: first.cand.omens,
        omenNames: first.cand.omens.map(
          (o) => r.c.data.base_items[o]?.name ?? o,
        ),
        consumables: first.cand.consumables,
        expectedEffect: describeEffect(r, first.cand.id, first.cand.omens),
        stepCost: first.cost,
        stepChance: first.stepSuccess,
        stepProgress: first.stepProgress,
        risk: first.stepRisk,
        source: first.stepSource,
        ...(victims.length ? { victims } : {}),
      };

      plans.push({
        id: `${first.cand.consumables.join("+")}::${style.id}`,
        name: `${stepName} → ${style.label}`,
        description: style.desc,
        version: ODDS_ENGINE_VERSION,
        catalogPatch: r.c.data.manifest.patch,
        nextStep,
        branches,
        stopCondition:
          "Остановиться сразу после выполнения всех обязательных групп условий (или при потере ключевого свойства / необратимом конфликте — пересчитать путь).",
        deviationAdvice:
          "После применения валюты обновите описание вещи. Помощник сверит фактические свойства, предложит подтвердить расход и пересчитает оставшиеся шаги.",
        attemptSuccess,
        horizonSuccess,
        conditionalSuccess,
        ci,
        unfinishedBounds: uBounds,
        solverKind: singleStepOnly && first.stepExact ? "exact_step" : "simulation",
        runs,
        completed,
        unfinished,
        unknownRuns,
        successes,
        source,
        risk,
        ...(first.stepExact && first.stepRisk.brick > 0
          ? { exactFirstStepBrick: first.stepRisk.brick }
          : {}),
        wantedRate,
        unwantedRate,
        expectedSteps,
        cost: {
          stepCost: first.cost.knownCost,
          attemptCost,
          completedAttemptCost,
          expectedTotalCost,
          expectedToStop: attemptCost,
          complete: totalComplete,
          missingItems: [...allMissing],
          baseIncluded: restartNeeded && baseInfo.complete,
          ...(missSalvage > 0 ? { missSalvageIncluded: true } : {}),
          ...(budgetSummary ? { budget: budgetSummary } : {}),
        },
        restartsAllowed: limits.allowRestart,
        accuracyLabel,
        limitations,
      });
    }
  }

  const partial = timedOut || limitReached || cancelled;
  return {
    status: partial ? "partial" : plans.length ? "planned" : "unknown",
    reason: partial
      ? "Достигнут лимит поиска — показаны проверенные варианты (невозможность цели не доказана)."
      : plans.length
        ? "Маршруты рассчитаны и проверены на независимой выборке."
        : "Не найдено допустимых маршрутов в заданных ограничениях.",
    plans,
    ...(plans.length
      ? (() => {
          const tips = buildTacticalTips(r, item, goal, plans, targets);
          return tips.length ? { craftTips: tips } : {};
        })()
      : {}),
    ...(desecrationGuide ? { desecrationGuide } : {}),
    unmodelledActions: unmodelled,
    searchStats: {
      ...statsBase(),
      exploredStates,
      timedOut,
      limitReached,
      cancelled,
    },
  };
}

// ---- Context-Aware Tactical Crafting Insights ----

function buildTacticalTips(
  r: Rules,
  item: ItemState,
  goal: Objective,
  plans: CraftPlan[],
  targets: TargetSummary,
): string[] {
  const tips: string[] = [];
  const free = remainingSlots(r, item);
  const startProg = goalProgress(r, item, goal);
  const greaterExaltId = currency("OmenOnExaltAddTwoMods");
  const whittleId = currency("OmenOnChaosLowestLevelMod");

  // 1. Omen of Greater Exaltation + Greater/Perfect Exalt 2-for-1 & pre-fracture synergy
  const usesGreaterExalt = plans.some(
    (p) =>
      p.nextStep.omens.includes(greaterExaltId) ||
      p.stepsPreview?.some((s) => s.step.includes("Greater Exaltation")),
  );
  if (
    usesGreaterExalt ||
    (item.rarity === "Rare" &&
      free.prefix + free.suffix >= 2 &&
      (startProg?.hits ?? 0) >= 1 &&
      !item.affixes.some((a) => a.fractured))
  ) {
    const canPreFrac =
      item.rarity === "Rare" &&
      !item.affixes.some((a) => a.fractured) &&
      (startProg?.hits ?? 0) >= 1;
    tips.push(
      canPreFrac
        ? "Синергия до фрактуры: Omen of Greater Exaltation + Perfect/Greater Exalted Orb добавляет сразу 2 высокоуровневых свойства за 1 сферу и максимум 1 омен направления — это экономит валюту и даёт шанс поймать второй нужный мод до Fracturing Orb (повышая долю удачных закреплений с 1/4 до 2/4 или закрывая крафт без риска фрактуры)."
        : "Экономия 2-в-1: Omen of Greater Exaltation с Greater/Perfect Exalted Orb роллит сразу 2 свойства высокого уровня за одну сферу и один направленный омен.",
    );
  }

  // 2. Surgical Omen of Whittling + side-locking synergy
  const usesWhittling = plans.some(
    (p) =>
      p.nextStep.omens.includes(whittleId) ||
      p.stepsPreview?.some((s) => s.step.includes("Whittling")),
  );
  if (usesWhittling) {
    const oppositeFull =
      targets.targetSides.size === 1 &&
      ((targets.targetSides.has("prefix") && free.suffix === 0) ||
        (targets.targetSides.has("suffix") && free.prefix === 0));
    tips.push(
      oppositeFull
        ? "Изоляция стороны + Whittling: противоположная сторона уже заполнена (3/3), поэтому Chaos Orb + Omen of Whittling гарантированно снимает самый низкоуровневый мод и роллит замену строго на целевой стороне с 0% риска для высокоуровневых модов и без траты направленных оменов."
        : "Точечная замена (Omen of Whittling): сфера хаоса удаляет строго свойство с наименьшим уровнем (iLvl в списке риска ниже), защищая высокоуровневые целевые моды; заполнение готовой стороны до 3/3 дополнительно запирает новый ролл на нужной стороне.",
    );
  }

  // 3. Sibling Elemental Resistance + Flux probability multiplier
  const allResGroups = [
    "FireResistance",
    "ColdResistance",
    "LightningResistance",
    "ChaosResistance",
  ];
  if (
    targets.wantedResGroups.size > 0 &&
    targets.wantedResGroups.size < 3 &&
    allResGroups.some((g) => !targets.wantedResGroups.has(g))
  ) {
    const wantsChaos = targets.wantedResGroups.has("ChaosResistance");
    tips.push(
      wantsChaos
        ? "Конверсия через Void Flux: ролл любого стихийного сопротивления T1–T2 с последующим переводом через Void Flux повышает шанс получить высокий тир Chaos Resistance до ×13 по сравнению с прямым броском."
        : "Конверсия стихий (Blazing/Chilling/Crackling Flux): подойдёт любое из трёх стихийных сопротивлений нужного тира — перевод через Flux утраивает (×3) эффективный шанс попадания в целевой резист.",
    );
  }

  // 4. Magic-stage Perfect Transmutation / Augmentation min-level 70 concentration
  if (
    tips.length < 3 &&
    (item.rarity === "Normal" || item.rarity === "Magic") &&
    targets.targetMinLevel >= 70 &&
    (item.ilvl ?? 0) >= 70
  ) {
    tips.push(
      "Преимущество Magic-стадии: Perfect Orb of Transmutation и Perfect Orb of Augmentation имеют порог модификаторов 70+ (выше порога 50+ у Perfect Exalt/Chaos), отсекая максимум низких тиров на старте.",
    );
  }

  // 5. Jewellery Catalyst + Catalysing Exaltation note (honest about unverified exact multiplier)
  if (
    tips.length < 3 &&
    (r.canCatalyst || r.dualQuality) &&
    item.rarity === "Rare" &&
    free.prefix + free.suffix > 0
  ) {
    tips.push(
      "Катализаторы на бижутерии: 20% профильного Catalyst перед Exalt + Omen of Catalysing Exaltation смещает веса в сторону модов с совпадающим тегом (точный множитель GGG не раскрыт, поэтому в строгий расчёт шанса не подставляется).",
    );
  }

  return tips.slice(0, 3);
}

// ---- Deterministic Auxiliary Shortcuts (Influence Runes, Quality, Catalysts, Augments) ----

function findAuxiliaryShortcuts(
  r: Rules,
  item: ItemState,
  goal: Objective,
  sheet: PriceSheet,
  limits: CraftLimits,
  excluded: Set<string>,
): CraftPlan[] {
  if (item.corrupted || item.mirrored || item.sanctified || item.doubleCorrupted)
    return [];
  const plans: CraftPlan[] = [];
  const cap = slotLimits(r, item);
  const startProg = goalProgress(r, item, goal);
  if (!startProg || startProg.met) return [];

  const makeAuxPlan = (params: {
    id: string;
    actionId: string;
    name: string;
    consumables: string[];
    expectedEffect: string;
    metImmediately: boolean;
    timeline: StepTimelineEntry[];
  }) => {
    const cost = actionCost(r, sheet, params.consumables);
    const stepCost = cost.knownCost;
    plans.push({
      id: params.id,
      name: params.name,
      description: params.metImmediately
        ? "Детерминированный шаг без риска, сразу закрывающий цель."
        : "Обязательный подготовительный шаг для открытия нужного пула свойств.",
      version: ODDS_ENGINE_VERSION,
      catalogPatch: r.c.data.manifest.patch,
      nextStep: {
        kind: "action",
        actionId: params.actionId,
        name: params.name,
        omens: [],
        omenNames: [],
        consumables: params.consumables,
        expectedEffect: params.expectedEffect,
        stepCost: cost,
        stepChance: params.metImmediately ? 1 : 0,
        stepProgress: params.metImmediately ? 1 : 0.25,
        risk: { loseCondition: 0, loseProtected: 0, brick: 0, total: 0 },
        source: "guaranteed",
        isAuxiliary: true,
      },
      branches: [
        {
          condition: params.metImmediately
            ? "Гарантированный результат (100%)"
            : "Пул модификаторов расширен (100%)",
          probability: 1,
          nextAction: params.metImmediately
            ? "Остановиться"
            : "Пересчитать бросок в расширенном пуле",
          expectedEffect: params.expectedEffect,
        },
      ],
      stepsPreview: params.timeline,
      stopCondition: params.metImmediately
        ? "Остановиться сразу после применения — цель выполнена без риска."
        : "После вставки руны влияния пересчитать план для броска нужного свойства.",
      deviationAdvice:
        "После применения обновите предмет для фиксации расхода и нового состояния.",
      attemptSuccess: params.metImmediately ? 1 : 0.01,
      horizonSuccess: params.metImmediately ? 1 : 0.01,
      conditionalSuccess: params.metImmediately ? 1 : 0.01,
      ci: params.metImmediately
        ? { low: 1, high: 1, center: 1 }
        : { low: 0, high: 1, center: 0.01 },
      solverKind: "auxiliary",
      runs: 1,
      completed: 1,
      unfinished: 0,
      unknownRuns: 0,
      successes: params.metImmediately ? 1 : 0,
      source: "guaranteed",
      risk: { loseCondition: 0, loseProtected: 0, brick: 0, total: 0 },
      wantedRate: 0,
      unwantedRate: 0,
      expectedSteps: params.timeline.length,
      cost: {
        stepCost,
        attemptCost: stepCost,
        completedAttemptCost: stepCost,
        expectedTotalCost: params.metImmediately ? stepCost : null,
        expectedToStop: stepCost,
        complete: cost.complete,
        missingItems: cost.missingItems,
        baseIncluded: false,
      },
      restartsAllowed: limits.allowRestart,
      accuracyLabel: "точный расчёт",
      limitations: cost.complete
        ? []
        : ["Неполные цены: " + cost.missingItems.join(", ") + "."],
    });
  };

  // 1. Required Influence Rune preparation (e.g. Uhtred/Kolr/Vorana/Thrud/Medved/Katla).
  const activeInf = activeInfluenceTags(item);
  for (const g of goal) {
    if (g.priority !== "required") continue;
    for (const c of g.choices) {
      if (c.kind !== "mod" || c.via) continue;
      const infTag = influenceTagForMod(r, c.modId);
      if (!infTag || activeInf.includes(infTag)) continue;
      const runeId = influenceMechanicToRune[infTag];
      if (!runeId || excluded.has(runeId)) continue;
      const runeName = r.c.data.base_items[runeId]?.name ?? runeId;
      if (item.sockets === 0 && cap.sockets > 0) {
        const artId = currency("CurrencyAddEquipmentSocket");
        if (!excluded.has(artId)) {
          makeAuxPlan({
            id: `aux::artificer+${runeId}`,
            actionId: artId,
            name: `Artificer's Orb → ${runeName}`,
            consumables: [artId, runeId],
            expectedEffect: `Пробить гнездо и установить привязанную руну влияния ${runeName} для открытия пула ${infTag}.`,
            metImmediately: false,
            timeline: [
              {
                step: "Artificer's Orb",
                detail: "Добавить гнездо для вставки руны влияния.",
              },
              {
                step: runeName,
                detail: `Открыть пул влияния ${infTag} (внимание: руна Socket-Bound).`,
              },
            ],
          });
        }
      } else if (
        item.augments.length < item.sockets ||
        item.augments.some((a) => !isSocketBound(r, a))
      ) {
        makeAuxPlan({
          id: `aux::${runeId}`,
          actionId: runeId,
          name: `Установить руну влияния: ${runeName}`,
          consumables: [runeId],
          expectedEffect: `Открыть пул влияния ${infTag} перед бросками сфер (руна привязывается к гнезду).`,
          metImmediately: false,
          timeline: [
            {
              step: runeName,
              detail: `Открыть пул ${infTag} на предмете.`,
            },
          ],
        });
      }
    }
  }

  // Only check Quality / Catalyst / Rune direct-win shortcuts when goal involves `total` thresholds!
  const hasTotalGoal = goal.some(
    (g) => g.priority === "required" && g.choices.some((c) => c.kind === "total"),
  );
  if (!hasTotalGoal) return plans;

  // 2. Quality currency up to standard cap (20%) directly closing a total goal (e.g., pDPS / Armour / ES / Evasion).
  if (item.quality < cap.quality) {
    const qualId = r.martial
      ? currency("CurrencyWeaponQuality")
      : r.armour
        ? currency("CurrencyArmourQuality")
        : r.caster
          ? currency("CurrencyMagicQuality")
          : ["LifeFlask", "ManaFlask"].includes(r.cls)
            ? currency("CurrencyFlaskQuality")
            : undefined;
    if (qualId && !excluded.has(qualId)) {
      const upgraded = { ...item, quality: cap.quality };
      const pAfter = goalProgress(r, upgraded, goal);
      if (pAfter?.met) {
        const qName = r.c.data.base_items[qualId]?.name ?? qualId;
        makeAuxPlan({
          id: `aux::quality::${qualId}`,
          actionId: qualId,
          name: `${qName} (до ${cap.quality}% качества)`,
          consumables: [qualId],
          expectedEffect: `Повышение качества до ${cap.quality}% сразу закрывает все обязательные итоговые показатели без риска изменения модов.`,
          metImmediately: true,
          timeline: [
            {
              step: `${qName} до ${cap.quality}%`,
              detail: "Детерминированное усиление базовых характеристик.",
              chance: 1,
            },
          ],
        });
      }
    }
  }

  // 3. Matching Catalyst up to 20% on jewellery / dualQuality directly closing a total goal!
  if (r.canCatalyst || r.jewel) {
    const wantKind = r.jewel ? "jewel_catalyst" : "catalyst";
    const catIds = Object.keys(r.c.consumables).filter(
      (id) => r.c.consumables[id] === wantKind && !excluded.has(id),
    );
    for (const catId of catIds) {
      const test: ItemState = r.dualQuality
        ? { ...item, catalyst: catId, catalystQuality: cap.quality }
        : { ...item, catalyst: catId, quality: cap.quality };
      const pAfter = goalProgress(r, test, goal);
      if (pAfter?.met) {
        const cName = r.c.data.base_items[catId]?.name ?? catId;
        makeAuxPlan({
          id: `aux::catalyst::${catId}`,
          actionId: catId,
          name: `${cName} (до ${cap.quality}%)`,
          consumables: [catId],
          expectedEffect: `Качество ${cName} усиливает существующие аффиксы и сразу закрывает цель без риска.`,
          metImmediately: true,
          timeline: [
            {
              step: `${cName} до ${cap.quality}%`,
              detail: "Усиление теговых модификаторов до выполнения порога.",
              chance: 1,
            },
          ],
        });
        break;
      }
    }
  }

  // 4. Non-socket-bound Augment / Rune into open socket (or Artificer's Orb + Rune) directly closing a total goal!
  if (cap.sockets > 0) {
    const needsSocket = item.augments.length >= item.sockets;
    const canAddSocket = needsSocket && item.sockets < cap.sockets;
    if (!needsSocket || canAddSocket) {
      let bestRune: { id: string; name: string; cost: number; consumables: string[] } | undefined;
      for (const augId of r.augments) {
        if (excluded.has(augId) || isSocketBound(r, augId)) continue;
        // Skip Ancient Augments (character-wide limit) in quick deterministic suggestions.
        if (r.c.data.augments[augId]?.limit?.includes("Ancient")) continue;
        const test: ItemState = {
          ...item,
          sockets: canAddSocket ? item.sockets + 1 : item.sockets,
          augments: [...item.augments, augId],
        };
        const pAfter = goalProgress(r, test, goal);
        if (!pAfter?.met) continue;
        const consumables = canAddSocket
          ? [currency("CurrencyAddEquipmentSocket"), augId]
          : [augId];
        if (consumables.some((id) => excluded.has(id))) continue;
        const cost = actionCost(r, sheet, consumables);
        const cVal = cost.complete ? cost.knownCost : 1e9;
        if (!bestRune || cVal < bestRune.cost) {
          bestRune = {
            id: augId,
            name: r.c.data.base_items[augId]?.name ?? augId,
            cost: cVal,
            consumables,
          };
        }
      }
      if (bestRune) {
        const label = canAddSocket
          ? `Artificer's Orb + ${bestRune.name}`
          : `Вставить ${bestRune.name}`;
        makeAuxPlan({
          id: `aux::rune::${bestRune.id}`,
          actionId: bestRune.consumables[0],
          name: label,
          consumables: bestRune.consumables,
          expectedEffect: `Установка вставки ${bestRune.name} сразу закрывает итоговый показатель без риска переброса аффиксов.`,
          metImmediately: true,
          timeline: canAddSocket
            ? [
                { step: "Artificer's Orb", detail: "Открыть гнездо." },
                { step: bestRune.name, detail: "Закрыть итоговый порог вставкой.", chance: 1 },
              ]
            : [{ step: bestRune.name, detail: "Закрыть итоговый порог вставкой.", chance: 1 }],
        });
      }
    }
  }

  return plans;
}

// ---- Structured Zero-Guessed-Weight Desecration Guidance ----

function buildDesecrationGuidance(
  r: Rules,
  item: ItemState,
  goal: Objective,
  targets: TargetSummary,
  sheet: PriceSheet,
): DesecrationGuidance | undefined {
  if (
    item.rarity !== "Rare" ||
    item.corrupted ||
    item.mirrored ||
    item.sanctified ||
    item.hidden ||
    !r.b.mechanisms?.desecrated ||
    !r.bone ||
    item.affixes.some((a) => a.desecrated || r.desecrated.has(a.modId))
  ) {
    return undefined;
  }
  const ilvl = item.ilvl ?? 0;
  const boneId =
    targets.targetMinLevel >= 40 && ilvl >= 40
      ? currency("AbyssalBenchTicket" + r.bone + "High")
      : ilvl <= 64 && r.bone !== "Jewel"
        ? currency("AbyssalBenchTicket" + r.bone + "Low")
        : currency("AbyssalBenchTicket" + r.bone);
  if (!r.c.data.base_items[boneId]) return undefined;
  const boneName = r.c.data.base_items[boneId].name;

  const free = remainingSlots(r, item);
  const wantSide: Side | undefined =
    targets.targetSides.size === 1 ? [...targets.targetSides][0] : undefined;

  let directionOmen: DesecrationGuidance["directionOmen"];
  if (wantSide) {
    const omenId =
      wantSide === "prefix"
        ? currency("OmenOnAbyssAddPrefixes")
        : currency("OmenOnAbyssAddSuffixes");
    const omenName = r.c.data.base_items[omenId]?.name ?? omenId;
    const otherOpen = wantSide === "prefix" ? free.suffix > 0 : free.prefix > 0;
    const targetOpen = wantSide === "prefix" ? free.prefix > 0 : free.suffix > 0;
    directionOmen = {
      id: omenId,
      name: omenName,
      needed: targetOpen && otherOpen,
      reason: !targetOpen
        ? `Сторона ${wantSide === "prefix" ? "префиксов" : "суффиксов"} заполнена — сначала безопасно освободите слот.`
        : otherOpen
          ? "Обе стороны открыты — активируйте омен до кости, чтобы гарантировать нужную сторону."
          : "Противоположная сторона уже заполнена — омен направления не нужен (экономия).",
    };
  }

  // Check if any required target mod belongs to a specific Lich faction (Ulaman / Amanamu / Kurgal).
  let lichOmen: DesecrationGuidance["lichOmen"];
  if (["Weapon", "Jewellery"].includes(r.bone)) {
    const lichMap: Array<[string, string, string]> = [
      ["ulaman_mod", currency("OmenOnAbyssGuarenteeLichTypeMod1"), "Ulaman"],
      ["amanamu_mod", currency("OmenOnAbyssGuarenteeLichTypeMod2"), "Amanamu"],
      ["kurgal_mod", currency("OmenOnAbyssGuarenteeLichTypeMod3"), "Kurgal"],
    ];
    for (const modId of targets.targetMods) {
      if (!r.desecrated.has(modId)) continue;
      const m = r.mods[modId];
      for (const [tag, omenId, faction] of lichMap) {
        if (m?.spawn_weights.some((w) => w.tag === tag && w.weight > 0)) {
          lichOmen = {
            id: omenId,
            name: r.c.data.base_items[omenId]?.name ?? omenId,
            faction,
          };
          break;
        }
      }
      if (lichOmen) break;
    }
  }

  const lightCost = actionCost(r, sheet, [
    currency("CurrencyRemoveMod"),
    currency("OmenOnAnnulRemoveAbyssMod"),
  ]);
  const fullWarning =
    free.prefix + free.suffix === 0
      ? "Все 6 слотов заняты: кость случайно удалит один из текущих незакреплённых модов!"
      : undefined;

  return {
    boneId,
    boneName,
    targetSide: wantSide,
    directionOmen,
    lichOmen,
    echoesNote:
      "Включите Omen of Abyssal Echoes до раскрытия у Well of Souls ради одного переброса тройки. После показа 3 вариантов введите их в помощник для точного выбора.",
    removalCost: {
      label: "Omen of Light + Orb of Annulment",
      cost: lightCost,
    },
    ...(fullWarning ? { warning: fullWarning } : {}),
  };
}
