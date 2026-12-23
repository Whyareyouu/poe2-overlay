import { z } from "zod";
import { action, actionFamily } from "./actions.mts";
import { diffItems } from "./session.mts";
import { goalProgress, type Objective } from "./objective.mts";
import { fillRolls, random, sampleAction } from "./odds.mts";
import { lookupPrice, type PriceSheet } from "./pricing.mts";
import { calculateItem } from "./properties.mts";
import {
  remainingSlots,
  type ItemState,
  type Rules,
} from "./rules.mts";

export const simConditionSchema = z.strictObject({
  kind: z.enum([
    "always",
    "goal_met",
    "goal_group_met",
    "goal_hits_at_least",
    "rarity_is",
    "open_prefix",
    "open_suffix",
    "affix_count_at_least",
    "prefix_count_at_least",
    "suffix_count_at_least",
    "has_fractured",
    "has_desecrated",
    "corrupted",
  ]),
  negate: z.boolean().optional(),
  groupIndex: z.int().min(0).optional(),
  value: z.int().min(0).max(12).optional(),
  rarity: z.enum(["Normal", "Magic", "Rare"]).optional(),
});

export type SimCondition = z.infer<typeof simConditionSchema>;

export const simBranchSchema = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("next") }),
  z.strictObject({ kind: z.literal("repeat") }),
  z.strictObject({ kind: z.literal("goto"), stepIndex: z.int().min(0) }),
  z.strictObject({ kind: z.literal("stop_success") }),
  z.strictObject({ kind: z.literal("stop_fail") }),
  z.strictObject({ kind: z.literal("restart") }),
]);

export type SimBranch = z.infer<typeof simBranchSchema>;

export const simScriptStepSchema = z.strictObject({
  id: z.string().min(1),
  label: z.string().optional(),
  kind: z.enum(["action", "branch"]).default("action"),
  actionId: z.string().optional(),
  omens: z.array(z.string()).default([]),
  condition: simConditionSchema.default({ kind: "always" }),
  thenBranch: simBranchSchema.default({ kind: "next" }),
  elseBranch: simBranchSchema.default({ kind: "repeat" }),
  onUnavailable: simBranchSchema.default({ kind: "stop_fail" }),
});

export type SimScriptStep = z.infer<typeof simScriptStepSchema>;

export type SimStepStat = {
  stepId: string;
  stepIndex: number;
  reachedRuns: number;
  reachedRate: number;
  executions: number;
  avgExecutionsPerRun: number;
  avgExecutionsWhenReached: number;
  appliedCount: number;
  unavailableCount: number;
  conditionTrueCount: number;
  conditionFalseCount: number;
  conditionTrueRate: number;
  goalMetAtStepRuns: number;
  failedAtStepRuns: number;
  restartsAtStep: number;
  totalCost: number;
  avgCostPerRun: number;
  costShare: number;
};

export type SimConsumableStat = {
  id: string;
  name: string;
  totalQty: number;
  avgPerRun: number;
  avgPerSuccess: number | null;
  unitPrice: number | null;
  avgCostPerRun: number;
};

export type SimTraceEntry = {
  index: number;
  stepIndex: number;
  stepName: string;
  actionName?: string;
  summary: string;
  conditionPassed: boolean | null;
  branchTaken: string;
  stepCost: number;
  cumulativeCost: number;
};

export type SimScriptResult = {
  kind: "simulate-script";
  runs: number;
  successRuns: number;
  successRate: number;
  firstBaseSuccessRuns: number;
  firstBaseSuccessRate: number;
  failRuns: number;
  failRate: number;
  limitRuns: number;
  limitRate: number;
  avgActions: number;
  avgRestarts: number;
  avgCost: number;
  p50Cost: number;
  p90Cost: number;
  avgSuccessCost: number | null;
  expectedCostPerSuccess: number | null;
  missingPriceItems: string[];
  stepStats: SimStepStat[];
  consumableUsage: SimConsumableStat[];
  sampleTrace: SimTraceEntry[];
  sampleOutcome: "success" | "fail" | "limit";
  sampleFinalItem: ItemState;
  elapsedMs: number;
};

function evaluateCondition(
  r: Rules,
  item: ItemState,
  goal: Objective,
  cond: SimCondition,
): boolean {
  let raw = false;
  switch (cond.kind) {
    case "always":
      raw = true;
      break;
    case "goal_met": {
      const prog = goalProgress(r, item, goal);
      raw = Boolean(prog?.met);
      break;
    }
    case "goal_group_met": {
      const idx = cond.groupIndex ?? 0;
      const g = goal[idx];
      if (!g) {
        raw = false;
      } else {
        const prog = goalProgress(r, item, [
          { ...g, priority: "required" as const },
        ]);
        raw = Boolean(prog?.met);
      }
      break;
    }
    case "goal_hits_at_least": {
      const prog = goalProgress(r, item, goal);
      raw = (prog?.hits ?? 0) >= (cond.value ?? 1);
      break;
    }
    case "rarity_is":
      raw = item.rarity === (cond.rarity ?? "Rare");
      break;
    case "open_prefix": {
      raw = remainingSlots(r, item).prefix > 0;
      break;
    }
    case "open_suffix": {
      raw = remainingSlots(r, item).suffix > 0;
      break;
    }
    case "affix_count_at_least":
      raw = item.affixes.length >= (cond.value ?? 1);
      break;
    case "prefix_count_at_least": {
      const pCount = item.affixes.filter(
        (a) => r.c.data.mods[a.modId]?.generation_type === "prefix",
      ).length;
      raw = pCount >= (cond.value ?? 1);
      break;
    }
    case "suffix_count_at_least": {
      const sCount = item.affixes.filter(
        (a) => r.c.data.mods[a.modId]?.generation_type === "suffix",
      ).length;
      raw = sCount >= (cond.value ?? 1);
      break;
    }
    case "has_fractured":
      raw = item.affixes.some((a) => a.fractured);
      break;
    case "has_desecrated":
      raw = item.affixes.some((a) => a.desecrated);
      break;
    case "corrupted":
      raw = Boolean(item.corrupted);
      break;
  }
  return cond.negate ? !raw : raw;
}

function branchLabel(b: SimBranch): string {
  switch (b.kind) {
    case "next":
      return "Следующий шаг";
    case "repeat":
      return "Повторить шаг";
    case "goto":
      return `Перейти к шагу ${b.stepIndex + 1}`;
    case "stop_success":
      return "Стоп (успех)";
    case "stop_fail":
      return "Стоп (тупик)";
    case "restart":
      return "Новая база (рестарт)";
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor((sorted.length - 1) * p)),
  );
  return sorted[idx];
}

function applyOneStep(
  r: Rules,
  cur: ItemState,
  actionId: string,
  omens: string[],
  rng: () => number,
  leagueMode: "league" | "standard",
): { ok: true; item: ItemState } | { ok: false; reason: string } {
  const direct = action(r, cur, {
    id: actionId,
    omens,
    outcomes: [],
    leagueMode,
  });
  if (direct.status === "applied") {
    return { ok: true, item: fillRolls(r, direct.item, rng).item };
  }
  if (direct.status === "ready" && direct.step === "quality") {
    const appliedQ = action(r, cur, {
      id: actionId,
      quality: 20,
      leagueMode,
    });
    if (appliedQ.status === "applied") {
      return { ok: true, item: appliedQ.item };
    }
  }
  if (
    direct.status === "ready" &&
    direct.step === "socket" &&
    direct.options.length > 0
  ) {
    const appliedS = action(r, cur, {
      id: actionId,
      outcomes: [direct.options[0]],
      leagueMode,
    });
    if (appliedS.status === "applied") {
      return { ok: true, item: appliedS.item };
    }
  }
  const fam = actionFamily(r, actionId);
  if (fam === "forgemark") {
    return { ok: false, reason: "Forgemark требует выбора цели." };
  }
  const leaf = sampleAction(
    r,
    cur,
    {
      id: actionId,
      omens,
      outcomes: [],
      inputs: [],
      leagueMode,
    },
    rng,
    { allowIntervalWeights: true },
  );
  if ("reason" in leaf) {
    return { ok: false, reason: leaf.reason };
  }
  if (!leaf.item) {
    return { ok: false, reason: leaf.outcome ?? "Терминальный исход" };
  }
  return { ok: true, item: fillRolls(r, leaf.item, rng).item };
}

export function runCraftSimulation(
  r: Rules,
  params: {
    item: ItemState;
    goal: Objective;
    steps: SimScriptStep[];
    priceSheet: PriceSheet;
    runs: number;
    maxActionsPerRun: number;
    seed?: number;
    includeLegacy?: boolean;
  },
  hooks?: {
    shouldCancel?: () => boolean;
    onProgress?: (stage: string, done: number, total: number) => void;
  },
): SimScriptResult {
  const t0 = Date.now();
  const runs = Math.max(1, Math.min(10000, Math.floor(params.runs)));
  const maxActions = Math.max(
    1,
    Math.min(500, Math.floor(params.maxActionsPerRun)),
  );
  const steps = params.steps;
  const leagueMode = params.includeLegacy ? "standard" : "league";
  const rng = random(params.seed ?? ((Date.now() ^ 0x5f3759df) & 0x7fffffff));

  // Pre-compute consumable names and unit prices
  const missingPrices = new Set<string>();
  const consumableName = (id: string) =>
    r.c.data.base_items[id]?.name ?? id;
  const priceCache = new Map<string, number | null>();
  const getUnitPrice = (id: string): number | null => {
    if (priceCache.has(id)) return priceCache.get(id)!;
    const name = consumableName(id);
    const q = lookupPrice(params.priceSheet, id, name);
    if (q.price === null) missingPrices.add(name);
    priceCache.set(id, q.price);
    return q.price;
  };
  const baseUnitPrice = params.priceSheet.basePrice ?? null;
  const baseName =
    r.c.data.base_items[params.item.baseId]?.name ?? params.item.baseId;

  // Per-step accumulators
  const stepAcc = steps.map((s, idx) => ({
    stepId: s.id,
    stepIndex: idx,
    reachedRuns: 0,
    executions: 0,
    appliedCount: 0,
    unavailableCount: 0,
    conditionTrueCount: 0,
    conditionFalseCount: 0,
    goalMetAtStepRuns: 0,
    failedAtStepRuns: 0,
    restartsAtStep: 0,
    totalCost: 0,
  }));

  const usageTotals = new Map<string, number>();
  const addUsage = (id: string, qty = 1) => {
    usageTotals.set(id, (usageTotals.get(id) ?? 0) + qty);
  };

  let successRuns = 0;
  let firstBaseSuccessRuns = 0;
  let failRuns = 0;
  let limitRuns = 0;
  let totalActionsAll = 0;
  let totalRestartsAll = 0;
  let totalCostAll = 0;
  let successCostSum = 0;
  const allCosts: number[] = [];

  let sampleTrace: SimTraceEntry[] = [];
  let sampleOutcome: "success" | "fail" | "limit" = "limit";
  let sampleFinalItem: ItemState = params.item;
  let haveSuccessTrace = false;

  const progressEvery = Math.max(25, Math.floor(runs / 20));

  for (let runIdx = 0; runIdx < runs; runIdx++) {
    if (hooks?.shouldCancel?.()) {
      throw new Error("Симуляция отменена.");
    }
    if (runIdx > 0 && runIdx % progressEvery === 0) {
      hooks?.onProgress?.("sim", runIdx, runs);
    }

    const recordTrace = runIdx === 0 || (!haveSuccessTrace && runIdx < 40);
    const trace: SimTraceEntry[] = [];
    const reachedThisRun = new Uint8Array(steps.length);

    let curItem: ItemState = params.item;
    let stepIdx = 0;
    let actionsUsed = 0;
    let restartsUsed = 0;
    let runCost = 0;
    let outcome: "success" | "fail" | "limit" = "limit";
    let lastStepIdx = -1;

    if (steps.length === 0) {
      const metNow = Boolean(goalProgress(r, curItem, params.goal)?.met);
      outcome = metNow ? "success" : "fail";
    } else {
      while (actionsUsed < maxActions && stepIdx >= 0 && stepIdx < steps.length) {
        const st = steps[stepIdx];
        const acc = stepAcc[stepIdx];
        if (!reachedThisRun[stepIdx]) {
          reachedThisRun[stepIdx] = 1;
          acc.reachedRuns++;
        }
        acc.executions++;
        actionsUsed++;
        lastStepIdx = stepIdx;

        let stepCost = 0;
        let stepSummary = "";
        let condPassed: boolean | null = null;
        let nextBranch: SimBranch = { kind: "next" };
        let actionName: string | undefined;

        if (st.kind === "action") {
          if (!st.actionId) {
            acc.unavailableCount++;
            stepSummary = "Не выбрана валюта для шага";
            nextBranch = st.onUnavailable;
          } else {
            const actName = consumableName(st.actionId);
            const omenNames = st.omens.map(consumableName);
            actionName = omenNames.length
              ? `${actName} + ${omenNames.join(" + ")}`
              : actName;

            const applied = applyOneStep(
              r,
              curItem,
              st.actionId,
              st.omens,
              rng,
              leagueMode,
            );
            if (!applied.ok) {
              acc.unavailableCount++;
              stepSummary = `Неприменимо: ${applied.reason}`;
              nextBranch = st.onUnavailable;
            } else {
              acc.appliedCount++;
              // Charge consumables
              const actPrice = getUnitPrice(st.actionId);
              addUsage(st.actionId, 1);
              if (actPrice !== null) stepCost += actPrice;
              for (const oid of st.omens) {
                const oPrice = getUnitPrice(oid);
                addUsage(oid, 1);
                if (oPrice !== null) stepCost += oPrice;
              }
              acc.totalCost += stepCost;
              runCost += stepCost;

              const prevItem = curItem;
              curItem = applied.item;
              if (recordTrace) {
                const d = diffItems(r, prevItem, curItem);
                stepSummary = d.summary || "Применено";
              }

              // Check condition
              condPassed = evaluateCondition(r, curItem, params.goal, st.condition);
              if (condPassed) {
                acc.conditionTrueCount++;
                nextBranch = st.thenBranch;
              } else {
                acc.conditionFalseCount++;
                nextBranch = st.elseBranch;
              }
            }
          }
        } else {
          // Pure conditional branch step (0 cost)
          acc.appliedCount++;
          condPassed = evaluateCondition(r, curItem, params.goal, st.condition);
          if (condPassed) {
            acc.conditionTrueCount++;
            nextBranch = st.thenBranch;
          } else {
            acc.conditionFalseCount++;
            nextBranch = st.elseBranch;
          }
          if (recordTrace) {
            stepSummary = condPassed ? "Условие выполнено" : "Условие не выполнено";
          }
        }

        if (recordTrace && trace.length < 120) {
          trace.push({
            index: actionsUsed,
            stepIndex: stepIdx,
            stepName: st.label?.trim() || `Шаг ${stepIdx + 1}`,
            actionName,
            summary: stepSummary,
            conditionPassed: condPassed,
            branchTaken: branchLabel(nextBranch),
            stepCost,
            cumulativeCost: runCost,
          });
        }

        // Execute branch transition
        if (nextBranch.kind === "stop_success") {
          outcome = "success";
          break;
        }
        if (nextBranch.kind === "stop_fail") {
          outcome = "fail";
          acc.failedAtStepRuns++;
          break;
        }
        if (nextBranch.kind === "restart") {
          restartsUsed++;
          acc.restartsAtStep++;
          addUsage("__base__", 1);
          if (baseUnitPrice !== null) {
            runCost += baseUnitPrice;
            acc.totalCost += baseUnitPrice;
          }
          curItem = params.item;
          stepIdx = 0;
          continue;
        }
        if (nextBranch.kind === "repeat") {
          continue;
        }
        if (nextBranch.kind === "goto") {
          stepIdx = Math.min(steps.length - 1, Math.max(0, nextBranch.stepIndex));
          continue;
        }
        // "next"
        stepIdx++;
        if (stepIdx >= steps.length) {
          // Reached end of script: check if goal is met (or if no goal is set, treat completion as success)
          const hasReqGoal = params.goal.some((g) => g.priority === "required");
          const met = hasReqGoal
            ? Boolean(goalProgress(r, curItem, params.goal)?.met)
            : calculateItem(r, curItem).status === "calculated";
          outcome = met ? "success" : "fail";
          if (!met) acc.failedAtStepRuns++;
          break;
        }
      }
    }

    if (outcome === "success") {
      successRuns++;
      if (restartsUsed === 0) firstBaseSuccessRuns++;
      successCostSum += runCost;
      if (lastStepIdx >= 0 && lastStepIdx < stepAcc.length) {
        stepAcc[lastStepIdx].goalMetAtStepRuns++;
      }
    } else if (outcome === "fail") {
      failRuns++;
    } else {
      limitRuns++;
    }

    totalActionsAll += actionsUsed;
    totalRestartsAll += restartsUsed;
    totalCostAll += runCost;
    allCosts.push(runCost);

    if (recordTrace) {
      if (runIdx === 0 || (outcome === "success" && !haveSuccessTrace)) {
        sampleTrace = trace;
        sampleOutcome = outcome;
        sampleFinalItem = curItem;
        if (outcome === "success") haveSuccessTrace = true;
      }
    }
  }

  allCosts.sort((a, b) => a - b);

  const stepStats: SimStepStat[] = stepAcc.map((acc) => ({
    stepId: acc.stepId,
    stepIndex: acc.stepIndex,
    reachedRuns: acc.reachedRuns,
    reachedRate: acc.reachedRuns / runs,
    executions: acc.executions,
    avgExecutionsPerRun: acc.executions / runs,
    avgExecutionsWhenReached:
      acc.reachedRuns > 0 ? acc.executions / acc.reachedRuns : 0,
    appliedCount: acc.appliedCount,
    unavailableCount: acc.unavailableCount,
    conditionTrueCount: acc.conditionTrueCount,
    conditionFalseCount: acc.conditionFalseCount,
    conditionTrueRate:
      acc.appliedCount > 0 ? acc.conditionTrueCount / acc.appliedCount : 0,
    goalMetAtStepRuns: acc.goalMetAtStepRuns,
    failedAtStepRuns: acc.failedAtStepRuns,
    restartsAtStep: acc.restartsAtStep,
    totalCost: acc.totalCost,
    avgCostPerRun: acc.totalCost / runs,
    costShare: totalCostAll > 0 ? acc.totalCost / totalCostAll : 0,
  }));

  const consumableUsage: SimConsumableStat[] = [...usageTotals.entries()]
    .map(([id, totalQty]) => {
      const isBase = id === "__base__";
      const name = isBase ? `Новая база (${baseName})` : consumableName(id);
      const unitPrice = isBase ? baseUnitPrice : getUnitPrice(id);
      const avgPerRun = totalQty / runs;
      return {
        id,
        name,
        totalQty,
        avgPerRun,
        avgPerSuccess: successRuns > 0 ? totalQty / successRuns : null,
        unitPrice,
        avgCostPerRun: unitPrice !== null ? avgPerRun * unitPrice : 0,
      };
    })
    .sort((a, b) => b.avgCostPerRun - a.avgCostPerRun || b.totalQty - a.totalQty);

  return {
    kind: "simulate-script",
    runs,
    successRuns,
    successRate: successRuns / runs,
    firstBaseSuccessRuns,
    firstBaseSuccessRate: firstBaseSuccessRuns / runs,
    failRuns,
    failRate: failRuns / runs,
    limitRuns,
    limitRate: limitRuns / runs,
    avgActions: totalActionsAll / runs,
    avgRestarts: totalRestartsAll / runs,
    avgCost: totalCostAll / runs,
    p50Cost: percentile(allCosts, 0.5),
    p90Cost: percentile(allCosts, 0.9),
    avgSuccessCost: successRuns > 0 ? successCostSum / successRuns : null,
    expectedCostPerSuccess: successRuns > 0 ? totalCostAll / successRuns : null,
    missingPriceItems: [...missingPrices],
    stepStats,
    consumableUsage,
    sampleTrace,
    sampleOutcome,
    sampleFinalItem,
    elapsedMs: Date.now() - t0,
  };
}
