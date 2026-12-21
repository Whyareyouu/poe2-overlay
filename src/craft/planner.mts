import { z } from "zod";
import {
  action,
  actionFamily,
  availableActions,
  omenOptions,
} from "./actions.mts";
import { evaluateGoal, goalProgress, type Objective } from "./objective.mts";
import {
  ODDS_ENGINE_VERSION,
  actionOdds,
  budgetAttemptOdds,
  fillRolls,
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
  currency,
  limits as slotLimits,
  type ItemState,
  type Rules,
} from "./rules.mts";

export const craftLimitsSchema = z.strictObject({
  // Consumable IDs excluded by the player.
  excludedConsumables: z.array(z.string()).default([]),
  // Optional stock limits per consumable ID (undefined = unlimited).
  consumableCaps: z.record(z.string(), z.int().nonnegative()).default({}),
  // Allow recommending a base replacement restart branch.
  allowRestart: z.boolean().default(true),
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
  consumables: string[];
  expectedEffect: string;
  stepCost: CostBreakdown;
  stepChance: number;
  stepProgress: number;
  risk: RiskMetrics;
  source: OddsSource;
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
  expectedTotalCost: number | null;
  expectedToStop: number;
  complete: boolean;
  missingItems: string[];
  baseIncluded: boolean;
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
  ci: ConfidenceInterval;
  unfinishedBounds?: UnfinishedBounds;
  runs: number;
  completed: number;
  unfinished: number;
  successes: number;
  source: OddsSource;
  risk: RiskMetrics;
  wantedRate: number;
  unwantedRate: number;
  expectedSteps: number;
  cost: PlanCostSummary;
  restartsAllowed: boolean;
  accuracyLabel: "точный расчёт" | "оценка симуляцией" | "лучший из найденных";
  limitations: string[];
};

export type UnmodelledActionNote = {
  id: string;
  name: string;
  reason: string;
};

export type PlanResult = {
  status: "met" | "planned" | "partial" | "blocked" | "unknown";
  reason: string;
  plans: CraftPlan[];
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
    item.sockets,
    item.augments,
    item.corrupted ? 1 : 0,
    item.doubleCorrupted ? 1 : 0,
    item.mirrored ? 1 : 0,
    item.sanctified ? 1 : 0,
    item.hidden ?? null,
    includeValues ? (item.implicitValues ?? null) : null,
    affixes,
    stockPart,
  ]);
}

function goalHasValueThresholds(goal: Objective) {
  return goal.some((g) =>
    g.choices.some(
      (c) => c.kind === "total" || c.minimum.some((v) => v !== null),
    ),
  );
}

// Identify required target mod IDs and their sides for policy guidance.
function goalTargets(r: Rules, goal: Objective) {
  const targetMods = new Set<string>();
  const targetSides = new Set<"prefix" | "suffix">();
  let hasTotals = false;
  let hasValueMins = false;

  for (const g of goal) {
    if (g.priority !== "required") continue;
    for (const c of g.choices) {
      if (c.kind === "total") {
        hasTotals = true;
        continue;
      }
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
        const side = r.mods[id]?.generation_type;
        if (side === "prefix" || side === "suffix") targetSides.add(side);
      }
    }
  }
  return { targetMods, targetSides, hasTotals, hasValueMins };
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
  const base = r.c.data.base_items[id]?.name ?? id;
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
      return `Повысить редкость до Rare с гарантированным свойством сущности${omenDesc}.`;
    case "replace":
      return `Заменить случайное свойство гарантированным модификатором сущности${omenDesc}.`;
    default:
      return `Применить ${r.c.data.base_items[id]?.name ?? id}${omenDesc}.`;
  }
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
  targets: ReturnType<typeof goalTargets>,
): { modelled: CandidateAction[]; unmodelled: UnmodelledActionNote[] } {
  const modelled: CandidateAction[] = [];
  const unmodelled: UnmodelledActionNote[] = [];

  for (const { id, name } of availableActions(r, item)) {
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
    // For essences, only consider essences that grant a target mod (or any mod if totals are used).
    const guarantee = r.guaranteed.get(id);
    if (guarantee) {
      const relevant =
        targets.hasTotals ||
        guarantee.mods.some((modId) => targets.targetMods.has(modId));
      if (!relevant) continue;
    }
    const omenSets =
      fam === "ModValues" ? [[]] : [[], ...omenOptions(r, item, id)];
    for (const omens of omenSets) {
      const consumables = [id, ...omens];
      if (!isAllowed(consumables, excluded, stock)) continue;
      // Validate legality right now.
      const check = action(r, item, { id, omens });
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

// Choose the next legal action for a given intermediate state under a policy style.
function choosePolicyAction(
  r: Rules,
  item: ItemState,
  goal: Objective,
  style: FollowUpStyle,
  targets: ReturnType<typeof goalTargets>,
  excluded: Set<string>,
  stock: Record<string, number>,
  sheet: PriceSheet,
): CandidateAction | null {
  if (item.corrupted || item.mirrored || item.sanctified || item.doubleCorrupted)
    return null;

  const progress = goalProgress(r, item, goal);
  if (!progress || progress.met) return null;

  const cap = slotLimits(r, item);
  const prefixes = item.affixes.filter(
    (a) => r.mods[a.modId].generation_type === "prefix",
  ).length;
  const suffixes = item.affixes.filter(
    (a) => r.mods[a.modId].generation_type === "suffix",
  ).length;
  const freePrefix = Math.max(0, cap.prefix - prefixes);
  const freeSuffix = Math.max(0, cap.suffix - suffixes);
  const freeTotal = freePrefix + freeSuffix;

  const wantOnlyPrefix =
    targets.targetSides.size === 1 && targets.targetSides.has("prefix");
  const wantOnlySuffix =
    targets.targetSides.size === 1 && targets.targetSides.has("suffix");

  const tryPick = (id: string, omens: string[] = []): CandidateAction | null => {
    const consumables = [id, ...omens];
    if (!isAllowed(consumables, excluded, stock)) return null;
    const res = action(r, item, { id, omens });
    if (
      res.status === "ready" ||
      res.status === "applied" ||
      res.status === "terminal"
    ) {
      return { id, omens, consumables };
    }
    return null;
  };

  // If all target tiers are already on the item and only numeric rolls/totals are short, try Divine Orb!
  if (targets.hasValueMins || targets.hasTotals) {
    const allTargetTiersPresent =
      targets.targetMods.size > 0 &&
      [...targets.targetMods].some((id) =>
        item.affixes.some((a) => a.modId === id && !a.fractured),
      );
    if (allTargetTiersPresent && freeTotal === 0) {
      const div = tryPick(currency("CurrencyModValues"));
      if (div && style !== "safe_stop") return div;
    }
  }

  // Normal -> Magic or Rare preparation.
  if (item.rarity === "Normal") {
    if (style === "chaos_cycle") {
      return (
        tryPick(currency("CurrencyUpgradeToRare")) ??
        tryPick(currency("CurrencyUpgradeToMagic"))
      );
    }
    return (
      tryPick(currency("CurrencyUpgradeToMagic")) ??
      tryPick(currency("CurrencyUpgradeToRare"))
    );
  }

  // Magic -> Augment if space, else upgrade with relevant Essence or Regal.
  if (item.rarity === "Magic") {
    if (freeTotal > 0) {
      const aug = tryPick(currency("CurrencyAddModToMagic"));
      if (aug) return aug;
    }
    // Check relevant upgrade essences.
    for (const [id, rule] of r.guaranteed) {
      if (
        rule.upgrade &&
        (targets.hasTotals ||
          rule.mods.some((m) => targets.targetMods.has(m)))
      ) {
        const picked = tryPick(id);
        if (picked) return picked;
      }
    }
    if (wantOnlyPrefix) {
      const regP = tryPick(currency("CurrencyUpgradeMagicToRare"), [
        currency("OmenOnRegalPrefix"),
      ]);
      if (regP) return regP;
    }
    if (wantOnlySuffix) {
      const regS = tryPick(currency("CurrencyUpgradeMagicToRare"), [
        currency("OmenOnRegalSuffix"),
      ]);
      if (regS) return regS;
    }
    return tryPick(currency("CurrencyUpgradeMagicToRare"));
  }

  // Rare item logic.
  if (style === "safe_stop") {
    // Only take zero-loss additive actions (Exalt with appropriate side omen).
    if (freeTotal > 0) {
      if (wantOnlyPrefix && freePrefix > 0) {
        return (
          tryPick(currency("CurrencyAddModToRare"), [
            currency("OmenOnExaltAddPrefixes"),
          ]) ?? tryPick(currency("CurrencyAddModToRare"))
        );
      }
      if (wantOnlySuffix && freeSuffix > 0) {
        return (
          tryPick(currency("CurrencyAddModToRare"), [
            currency("OmenOnExaltAddSuffixes"),
          ]) ?? tryPick(currency("CurrencyAddModToRare"))
        );
      }
      return tryPick(currency("CurrencyAddModToRare"));
    }
    return null;
  }

  if (style === "essence_push") {
    // Prefer guaranteed essence replacement if available and cheaper/direct.
    let bestEss: { pick: CandidateAction; cost: number } | undefined;
    for (const [id, rule] of r.guaranteed) {
      if (rule.upgrade) continue;
      if (
        !targets.hasTotals &&
        !rule.mods.some((m) => targets.targetMods.has(m))
      )
        continue;
      const pick = tryPick(id);
      if (pick) {
        const c = actionCost(r, sheet, pick.consumables);
        const cost = c.complete ? c.knownCost : 1e9;
        if (!bestEss || cost < bestEss.cost) bestEss = { pick, cost };
      }
    }
    if (bestEss) return bestEss.pick;
  }

  // If slots are open on the desired side, Exalt first!
  if (
    (wantOnlyPrefix && freePrefix > 0) ||
    (wantOnlySuffix && freeSuffix > 0) ||
    (!wantOnlyPrefix && !wantOnlySuffix && freeTotal > 0)
  ) {
    if (wantOnlyPrefix && freePrefix > 0) {
      return (
        tryPick(currency("CurrencyAddModToRare"), [
          currency("OmenOnExaltAddPrefixes"),
        ]) ?? tryPick(currency("CurrencyAddModToRare"))
      );
    }
    if (wantOnlySuffix && freeSuffix > 0) {
      return (
        tryPick(currency("CurrencyAddModToRare"), [
          currency("OmenOnExaltAddSuffixes"),
        ]) ?? tryPick(currency("CurrencyAddModToRare"))
      );
    }
    return tryPick(currency("CurrencyAddModToRare"));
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
    if (wantOnlyPrefix) {
      const c = tryPick(currency("CurrencyRerollRare"), [
        currency("OmenOnChaosPrefix"),
      ]);
      if (c) return c;
    }
    if (wantOnlySuffix) {
      const c = tryPick(currency("CurrencyRerollRare"), [
        currency("OmenOnChaosSuffix"),
      ]);
      if (c) return c;
    }
    return tryPick(currency("CurrencyRerollRare"));
  }

  return null;
}

type SimulationOutcome = {
  runs: number;
  completed: number;
  unfinished: number;
  successes: number;
  attemptSuccess: number;
  ci: ConfidenceInterval;
  unfinishedBounds?: UnfinishedBounds;
  attemptCost: number;
  expectedSteps: number;
  risk: RiskMetrics;
  wantedRate: number;
  unwantedRate: number;
  completePricing: boolean;
  missingItems: string[];
  successfulCosts: number[];
  exploredStates: number;
  branchStats: {
    immediateHit: number;
    progressHit: number;
    lostHit: number;
    recoveryAttempt: number;
    recoverySuccess: number;
    nextAfterProgress?: CandidateAction;
    nextAfterMiss?: CandidateAction;
  };
};

// Simulate a policy starting with `firstAction` followed by `style` recovery/continuation.
function simulatePolicy(
  r: Rules,
  startItem: ItemState,
  goal: Objective,
  firstAction: CandidateAction,
  style: FollowUpStyle,
  targets: ReturnType<typeof goalTargets>,
  sheet: PriceSheet,
  limits: CraftLimits,
  runs: number,
  seed: number,
  shouldCancel?: () => boolean,
): SimulationOutcome {
  const rng = random(seed);
  const excluded = new Set(limits.excludedConsumables);
  const startProg = goalProgress(r, startItem, goal)!;
  const sensitive = goalHasValueThresholds(goal);

  let completed = 0;
  let unfinished = 0;
  let successes = 0;
  let totalCost = 0;
  let totalSteps = 0;
  let loseCount = 0;
  let brickCount = 0;
  let riskAnyCount = 0;
  let wantedTotal = 0;
  let unwantedTotal = 0;
  let immediateHit = 0;
  let progressHit = 0;
  let lostHit = 0;
  let recoveryAttempt = 0;
  let recoverySuccess = 0;
  let nextAfterProgress: CandidateAction | undefined;
  let nextAfterMiss: CandidateAction | undefined;
  const successfulCosts: number[] = [];
  const missingSet = new Set<string>();
  const seenStates = new Set<string>();

  for (let i = 0; i < runs; i++) {
    if (shouldCancel?.()) break;
    let cur = startItem;
    let stock = { ...limits.consumableCaps };
    let cost = 0;
    let steps = 0;
    let lostAny = false;
    let bricked = false;
    let met = false;
    let done = false;
    const visitCount = new Map<string, number>();

    while (steps < limits.maxDepth) {
      const chosen =
        steps === 0
          ? firstAction
          : choosePolicyAction(
              r,
              cur,
              goal,
              style,
              targets,
              excluded,
              stock,
              sheet,
            );
      if (!chosen) {
        done = true;
        break;
      }
      if (!isAllowed(chosen.consumables, excluded, stock)) {
        done = true;
        break;
      }
      const stepCost = actionCost(r, sheet, chosen.consumables);
      for (const m of stepCost.missingItems) missingSet.add(m);
      cost += stepCost.knownCost;
      stock = consumeStock(stock, chosen.consumables);
      steps++;

      const leaf = sampleAction(
        r,
        cur,
        {
          id: chosen.id,
          omens: chosen.omens,
          outcomes: [],
          inputs: [],
        },
        rng,
      );
      if ("reason" in leaf) {
        done = true;
        break;
      }
      if (!leaf.item) {
        bricked = true;
        if (startProg.metGroups.some(Boolean)) lostAny = true;
        done = true;
        break;
      }
      const filled = fillRolls(r, leaf.item, sensitive ? rng : undefined).item;
      const prog = goalProgress(r, filled, goal);
      if (!prog) {
        done = true;
        break;
      }
      const key = canonicalStateKey(filled, sensitive, stock);
      seenStates.add(key);
      const repeats = (visitCount.get(key) ?? 0) + 1;
      visitCount.set(key, repeats);

      const lostThisStep = startProg.metGroups.some(
        (was, idx) => was && !prog.metGroups[idx],
      );
      if (lostThisStep) lostAny = true;

      if (steps === 1) {
        if (prog.met) immediateHit++;
        else if (lostThisStep) lostHit++;
        else if (prog.hits > startProg.hits) {
          progressHit++;
          if (!nextAfterProgress) {
            nextAfterProgress =
              choosePolicyAction(
                r,
                filled,
                goal,
                style,
                targets,
                excluded,
                stock,
                sheet,
              ) ?? undefined;
          }
        } else if (!nextAfterMiss) {
          nextAfterMiss =
            choosePolicyAction(
              r,
              filled,
              goal,
              style,
              targets,
              excluded,
              stock,
              sheet,
            ) ?? undefined;
        }
      }

      cur = filled;
      if (prog.met) {
        met = true;
        wantedTotal += prog.wanted;
        unwantedTotal += prog.unwanted;
        done = true;
        break;
      }
      // Prevent no-progress cycles (especially if cost is 0 or repeated identical state).
      if (repeats >= 3) {
        done = true;
        break;
      }
    }

    if (steps > 1) {
      recoveryAttempt++;
      if (met) recoverySuccess++;
    }
    if (done) {
      completed++;
      if (met) {
        successes++;
        successfulCosts.push(cost);
      }
    } else {
      unfinished++;
    }
    totalCost += cost;
    totalSteps += steps;
    if (lostAny) loseCount++;
    if (bricked) brickCount++;
    if (lostAny || bricked) riskAnyCount++;
  }

  const started = completed + unfinished;
  const attemptSuccess = completed > 0 ? successes / completed : 0;
  return {
    runs: started,
    completed,
    unfinished,
    successes,
    attemptSuccess,
    ci: wilsonInterval(successes, completed),
    unfinishedBounds: unfinishedBounds(successes, unfinished, started),
    attemptCost: started > 0 ? totalCost / started : 0,
    expectedSteps: started > 0 ? totalSteps / started : 0,
    risk: {
      loseCondition: started > 0 ? loseCount / started : 0,
      brick: started > 0 ? brickCount / started : 0,
      total: started > 0 ? riskAnyCount / started : 0,
    },
    wantedRate: successes > 0 ? wantedTotal / successes : 0,
    unwantedRate: successes > 0 ? unwantedTotal / successes : 0,
    completePricing: missingSet.size === 0,
    missingItems: [...missingSet],
    successfulCosts,
    exploredStates: seenStates.size,
    branchStats: {
      immediateHit,
      progressHit,
      lostHit,
      recoveryAttempt,
      recoverySuccess,
      nextAfterProgress,
      nextAfterMiss,
    },
  };
}

// ---- Exact small-graph MDP / AND-OR solver (for exhaustive verification) ----

export type SmallGraphAction = {
  id: string;
  label: string;
  cost: number;
  outcomes: Array<{ nextState: string; probability: number; lost?: boolean; brick?: boolean }>;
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

    // Stopping without meeting goal: success 0, cost 0, risk 0.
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
  // min_risk among achieving plans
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
      risk: { loseCondition: 0, brick: 0, total: 0 },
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
      deviationAdvice: "Если вы решите улучшить вещь дальше, импортируйте новое состояние.",
      attemptSuccess: 1,
      ci: { low: 1, high: 1, center: 1 },
      runs: 1,
      completed: 1,
      unfinished: 0,
      successes: 1,
      source: "guaranteed",
      risk: { loseCondition: 0, brick: 0, total: 0 },
      wantedRate: assessment.wanted,
      unwantedRate: assessment.unwanted,
      expectedSteps: 0,
      cost: {
        stepCost: 0,
        attemptCost: 0,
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
      reason: "Цель достигнута. Предлагается остановиться без дополнительных затрат.",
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

  // 4. Expand legal first actions respecting excluded consumables and stock caps.
  const excluded = new Set(limits.excludedConsumables);
  const targets = goalTargets(r, goal);
  const { modelled, unmodelled } = candidateActionsFor(
    r,
    item,
    excluded,
    limits.consumableCaps,
    targets,
  );

  if (!modelled.length) {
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

  // 5. Evaluate immediate 1-step odds for all candidate first actions, keeping the best diverse set.
  let exploredStates = 1;
  let timedOut = false;
  let limitReached = false;
  let cancelled = false;
  const missingData = new Set<string>();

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
      { id: cand.id, omens: cand.omens },
      {
        budget: Math.min(2000, limits.maxNodes),
        samples: Math.min(200, limits.samples),
        seed: limits.seed + i,
        shouldCancel: hooks.shouldCancel,
      },
    );
    exploredStates++;
    if ("reason" in odds) {
      missingData.add(odds.reason);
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

  // Pick diverse candidate first steps: best by success, progress, low risk, and cost per family.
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
    // Best success/progress in family
    arr.sort(
      (a, b) =>
        b.stepSuccess * 10 +
        b.stepProgress -
        b.stepRisk.total -
        (a.stepSuccess * 10 + a.stepProgress - a.stepRisk.total),
    );
    addShort(arr[0]);
    // Cheapest priced in family
    const priced = arr.filter((x) => x.cost.complete);
    priced.sort((a, b) => a.cost.knownCost - b.cost.knownCost);
    addShort(priced[0]);
    // Lowest risk in family
    arr.sort((a, b) => a.stepRisk.total - b.stepRisk.total || b.stepSuccess - a.stepSuccess);
    addShort(arr[0]);
  }
  const limitedShortlist = shortlist.slice(0, 10);

  // 6. Build multi-step candidate routes (first step + continuation/recovery style),
  // pre-screen with limits.samples, then evaluate finalists on an independent verification sample!
  const styles: Array<{ id: FollowUpStyle; label: string; desc: string }> = [
    {
      id: "exalt_fill",
      label: "добор слотов и доработка",
      desc: "Заполняет свободные слоты сферами возвышения, затем при необходимости дорабатывает.",
    },
    {
      id: "safe_stop",
      label: "осторожный (без риска потери)",
      desc: "Использует только щадящие добавления без риска потерять уже выполненные условия.",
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
      desc: "Закрепляет нужное свойство сущностью и добирает оставшиеся условия.",
    },
  ];

  const baseInfo = baseReplacementCost(r, sheet);
  const plans: CraftPlan[] = [];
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

    // Determine which follow-up styles make sense for this opening step.
    const applicableStyles: typeof styles = [];
    if (first.stepSuccess >= 0.999999) {
      // Single-step guaranteed success! No multi-step simulation needed.
      applicableStyles.push(styles[1]);
    } else if (first.family === "RerollRare") {
      applicableStyles.push(styles[2], styles[3]);
    } else if (first.family === "RemoveMod") {
      applicableStyles.push(styles[3], styles[0]);
    } else if (first.family === "replace" || first.family === "upgrade") {
      applicableStyles.push(styles[4], styles[0]);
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

      // Single-step exact plan when 1-step already covers or maxDepth === 1.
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
      let ci: ConfidenceInterval;
      let uBounds: UnfinishedBounds | undefined;
      let runs: number;
      let completed: number;
      let unfinished: number;
      let successes: number;
      let attemptCost: number;
      let expectedSteps: number;
      let risk: RiskMetrics;
      let wantedRate: number;
      let unwantedRate: number;
      let completePricing: boolean;
      let missingItems: string[];
      let successfulCosts: number[];
      let source: OddsSource;
      let accuracyLabel: CraftPlan["accuracyLabel"];
      const branches: PlanBranch[] = [];

      if (singleStepOnly && first.stepExact) {
        attemptSuccess = first.stepSuccess;
        ci = { low: attemptSuccess, high: attemptSuccess, center: attemptSuccess };
        runs = 1;
        completed = 1;
        unfinished = 0;
        successes = attemptSuccess >= 1 ? 1 : 0;
        attemptCost = first.cost.knownCost;
        expectedSteps = 1;
        risk = first.stepRisk;
        wantedRate = first.stepWanted;
        unwantedRate = first.stepUnwanted;
        completePricing = first.cost.complete;
        missingItems = [...first.cost.missingItems];
        successfulCosts = attemptSuccess > 0 ? [attemptCost] : [];
        source = first.stepSource;
        accuracyLabel = "точный расчёт";

        branches.push({
          condition: "Цель достигнута на этом шаге",
          probability: attemptSuccess,
          nextAction: "Остановиться",
          expectedEffect: "Все обязательные условия выполнены.",
        });
        if (attemptSuccess < 1) {
          branches.push({
            condition: "Цель не достигнута",
            probability: Math.max(0, 1 - attemptSuccess),
            nextAction: limits.allowRestart
              ? "Пересчитать от нового состояния или заменить базу"
              : "Остановиться и пересмотреть цель",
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
        // Pre-screen then run independent verification sample!
        const verify = simulatePolicy(
          r,
          item,
          goal,
          first.cand,
          style.id,
          targets,
          sheet,
          limits,
          limits.verifySamples,
          verifySeed + plans.length * 37,
          hooks.shouldCancel,
        );
        exploredStates += verify.exploredStates;
        attemptSuccess = verify.attemptSuccess;
        ci = verify.ci;
        uBounds = verify.unfinishedBounds;
        runs = verify.runs;
        completed = verify.completed;
        unfinished = verify.unfinished;
        successes = verify.successes;
        attemptCost = verify.attemptCost;
        expectedSteps = verify.expectedSteps;
        risk = verify.risk;
        wantedRate = verify.wantedRate;
        unwantedRate = verify.unwantedRate;
        completePricing = verify.completePricing;
        missingItems = verify.missingItems;
        successfulCosts = verify.successfulCosts;
        source = "simulation";
        accuracyLabel =
          timedOut || limitReached || unfinished > 0
            ? "лучший из найденных"
            : "оценка симуляцией";

        const pImm = runs > 0 ? verify.branchStats.immediateHit / runs : 0;
        const pProg = runs > 0 ? verify.branchStats.progressHit / runs : 0;
        const pLost = runs > 0 ? verify.branchStats.lostHit / runs : 0;
        const pOther = Math.max(0, 1 - pImm - pProg - pLost);

        if (pImm > 0) {
          branches.push({
            condition: "Цель достигнута сразу",
            probability: pImm,
            nextAction: "Остановиться",
            expectedEffect: "Обязательные условия выполнены без дальнейших шагов.",
          });
        }
        if (pProg > 0) {
          const next = verify.branchStats.nextAfterProgress;
          branches.push({
            condition: "Выпало полезное свойство (прогресс)",
            probability: pProg,
            nextAction: next
              ? actionLabel(r, next.id, next.omens)
              : "Продолжить доработку",
            actionId: next?.id,
            omens: next?.omens,
            expectedEffect: next
              ? describeEffect(r, next.id, next.omens)
              : "Продолжить по маршруту к оставшимся условиям.",
          });
        }
        if (pLost > 0) {
          branches.push({
            condition: "Потеряно уже выполненное условие",
            probability: pLost,
            nextAction: limits.allowRestart
              ? "Восстановить свойство или заменить базу"
              : "Восстановить потерянное условие",
            expectedEffect:
              "Импортируйте получившуюся вещь для пересчёта пути восстановления.",
            riskNote: "Возможно пересечение с потерей других условий.",
          });
        }
        if (pOther > 0) {
          const next = verify.branchStats.nextAfterMiss;
          branches.push({
            condition: "Первый шаг не приблизил цель",
            probability: pOther,
            nextAction: next
              ? actionLabel(r, next.id, next.omens)
              : limits.allowRestart
                ? "Завершить попытку / заменить базу"
                : "Остановиться",
            actionId: next?.id,
            omens: next?.omens,
            expectedEffect: next
              ? describeEffect(r, next.id, next.omens)
              : "Исправление на текущей вещи или переход к новой базе.",
          });
        }
      }

      // Compute expected total cost to goal including base replacement on failed attempts!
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
          // Geometric restarts: 1st attempt uses current item (no base purchase);
          // each subsequent failed attempt buys a new base + spends attemptCost.
          const extraAttempts = (1 - attemptSuccess) / attemptSuccess;
          const basePerExtra = baseInfo.complete ? baseInfo.knownCost : 0;
          expectedTotalCost =
            attemptCost + extraAttempts * (attemptCost + basePerExtra);
        } else {
          expectedTotalCost = attemptCost / attemptSuccess;
        }
      }

      // Optional deferred budget metrics.
      let budgetSummary: PlanCostSummary["budget"];
      if (limits.budget && limits.budget > 0) {
        const perTry =
          attemptCost + (limits.allowRestart && baseInfo.complete ? baseInfo.knownCost : 0);
        const closed = budgetAttemptOdds(
          attemptSuccess,
          Math.max(attemptCost, perTry),
          limits.budget,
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
      if (unfinished > 0) {
        limitations.push(
          `Не завершено ${unfinished} из ${runs} прогонов (достигнута глубина ${limits.maxDepth}).`,
        );
      }
      if (timedOut || limitReached) {
        limitations.push(
          "Достигнут лимит исследования — показан лучший из найденных вариантов.",
        );
      }

      const stepName = actionLabel(r, first.cand.id, first.cand.omens);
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
          "Остановиться сразу после выполнения всех обязательных групп условий (или при потере ключевого свойства — пересчитать путь).",
        deviationAdvice:
          "После применения валюты обновите описание вещи. Помощник сверит фактические свойства, предложит подтвердить расход и пересчитает оставшиеся шаги.",
        attemptSuccess,
        ci,
        unfinishedBounds: uBounds,
        runs,
        completed,
        unfinished,
        successes,
        source,
        risk,
        wantedRate,
        unwantedRate,
        expectedSteps,
        cost: {
          stepCost: first.cost.knownCost,
          attemptCost,
          expectedTotalCost,
          expectedToStop: attemptCost,
          complete: totalComplete,
          missingItems: [...allMissing],
          baseIncluded: restartNeeded && baseInfo.complete,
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
