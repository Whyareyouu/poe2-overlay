import type { CraftPlan } from "./planner.mts";

export type StrategyId = "economical" | "max_chance" | "safe" | "balanced";

export const strategyMeta: Record<
  StrategyId,
  { label: string; short: string; criterion: string }
> = {
  economical: {
    label: "Экономная",
    short: "Эконом.",
    criterion: "Минимальная ожидаемая стоимость достижения цели с учётом неудач и перезапусков.",
  },
  max_chance: {
    label: "Максимальный шанс",
    short: "Макс. шанс",
    criterion: "Наибольшая вероятность успеха за одну попытку (или в рамках бюджета при его включении).",
  },
  safe: {
    label: "Безопасная",
    short: "Безопасная",
    criterion: "Минимальный риск потери базы или уже выполненных обязательных условий.",
  },
  balanced: {
    label: "Сбалансированная",
    short: "Баланс",
    criterion: "Компромисс по цене, вероятности и риску среди недоминируемых маршрутов.",
  },
};

export type StrategyDelta = {
  vs: string;
  costDiff: number | null;
  successDiff: number;
  riskDiff: number;
};

export type ComparedPlan = CraftPlan & {
  strategies: StrategyId[];
  strategyLabels: string[];
  pareto: boolean;
  balancedScore?: number;
  deltas: StrategyDelta[];
};

export type StrategyComparison = {
  recommended: ComparedPlan[];
  all: ComparedPlan[];
  byStrategy: Partial<Record<StrategyId, ComparedPlan>>;
  notes: string[];
  budgetMode: boolean;
};

function primaryChance(p: CraftPlan, budgetMode: boolean) {
  return budgetMode && p.cost.budget
    ? p.cost.budget.budgetSuccess
    : p.attemptSuccess;
}

function hasCurrencyOnlyCost(p: CraftPlan): boolean {
  if (p.cost.expectedTotalCost === null) return false;
  if (p.cost.complete) return true;
  return (
    p.cost.missingItems.length > 0 &&
    p.cost.missingItems.every((m) => m.startsWith("База «"))
  );
}

function comparableCost(p: CraftPlan): number {
  if (!p.cost.complete || p.cost.expectedTotalCost === null) return Infinity;
  return p.cost.expectedTotalCost;
}

function effortPenalty(p: CraftPlan, effortPerStep = 0.25, fetchPerRestart = 1.0): number {
  const steps = Number.isFinite(p.expectedSteps) ? p.expectedSteps : 0;
  const attempts =
    p.attemptSuccess > 0 && p.restartsAllowed ? 1 / p.attemptSuccess : 1;
  return steps * attempts * effortPerStep + Math.max(0, attempts - 1) * fetchPerRestart;
}

function rankingCost(p: CraftPlan, includeEffort = false): number {
  const extra = includeEffort ? effortPenalty(p) : 0;
  if (p.cost.complete && p.cost.expectedTotalCost !== null) {
    return p.cost.expectedTotalCost + extra;
  }
  if (hasCurrencyOnlyCost(p) && p.cost.expectedTotalCost !== null) {
    return p.cost.expectedTotalCost + extra;
  }
  return Infinity;
}

function isIncompleteOrGap(p: CraftPlan): boolean {
  return (
    p.source === "gap" ||
    ((p.unknownRuns ?? 0) > 0 && p.completed === 0) ||
    ((p.unknownRuns ?? 0) > p.runs * 0.25 && p.runs > 0)
  );
}

// Plan `a` dominates `b` if `a` is at least as good on cost, success, and risk,
// and strictly better on at least one. A plan with incomplete prices or unmodelled
// unknown runs can never dominate a complete plan!
function dominates(a: CraftPlan, b: CraftPlan, budgetMode: boolean): boolean {
  if (!a.cost.complete && b.cost.complete) return false;
  if (!hasCurrencyOnlyCost(a) && hasCurrencyOnlyCost(b)) return false;
  if (isIncompleteOrGap(a) && !isIncompleteOrGap(b)) return false;
  const bothCurrencyComparable =
    (a.cost.complete && b.cost.complete) ||
    (!a.cost.complete &&
      !b.cost.complete &&
      hasCurrencyOnlyCost(a) &&
      hasCurrencyOnlyCost(b));
  const costA = bothCurrencyComparable ? rankingCost(a) : comparableCost(a);
  const costB = bothCurrencyComparable ? rankingCost(b) : comparableCost(b);
  const succA = primaryChance(a, budgetMode);
  const succB = primaryChance(b, budgetMode);
  const riskA = a.risk.total;
  const riskB = b.risk.total;

  const costOk =
    (!a.cost.complete && !b.cost.complete && !bothCurrencyComparable) ||
    costA <= costB + 1e-9;
  const succOk = succA >= succB - 1e-9;
  const riskOk = riskA <= riskB + 1e-9;
  if (!costOk || !succOk || !riskOk) return false;

  const costBetter =
    (a.cost.complete && (!b.cost.complete || costA < costB - 1e-9)) ||
    (bothCurrencyComparable && costA < costB - 1e-9);
  const succBetter = succA > succB + 1e-9;
  const riskBetter = riskA < riskB - 1e-9;
  return costBetter || succBetter || riskBetter;
}

function tieBreakWanted(a: CraftPlan, b: CraftPlan) {
  const scoreA = a.wantedRate - a.unwantedRate;
  const scoreB = b.wantedRate - b.unwantedRate;
  if (Math.abs(scoreB - scoreA) > 1e-9) return scoreB - scoreA;
  // Prefer exact/MDP plans over noisy Monte Carlo on ties.
  const exactRank = (p: CraftPlan) =>
    p.solverKind === "auxiliary"
      ? 4
      : p.solverKind === "exact_step" || p.solverKind === "mdp"
        ? 3
        : p.source === "interval_weights"
          ? 2
          : 1;
  return exactRank(b) - exactRank(a);
}

export function compareStrategies(
  plans: CraftPlan[],
  options: { budgetMode?: boolean } = {},
): StrategyComparison {
  const budgetMode =
    options.budgetMode ?? plans.some((p) => p.cost.budget !== undefined);
  const notes: string[] = [];

  if (!plans.length) {
    return {
      recommended: [],
      all: [],
      byStrategy: {},
      notes: ["Нет маршрутов для сравнения."],
      budgetMode,
    };
  }

  // Special case: goal already met (single stop plan).
  if (plans.length === 1 && plans[0].nextStep.kind === "stop") {
    const stop: ComparedPlan = {
      ...plans[0],
      strategies: ["economical", "max_chance", "safe", "balanced"],
      strategyLabels: [
        strategyMeta.economical.label,
        strategyMeta.max_chance.label,
        strategyMeta.safe.label,
        strategyMeta.balanced.label,
      ],
      pareto: true,
      deltas: [],
    };
    return {
      recommended: [stop],
      all: [stop],
      byStrategy: {
        economical: stop,
        max_chance: stop,
        safe: stop,
        balanced: stop,
      },
      notes: ["Цель уже достигнута — остановка оптимальна по всем стратегиям."],
      budgetMode,
    };
  }

  // 1. Identify Pareto-undominated set (excluding gap/all-unknown plans when solid plans exist).
  const solidExist = plans.some((p) => !isIncompleteOrGap(p));
  const paretoFlags = plans.map(
    (p, i) =>
      (!solidExist || !isIncompleteOrGap(p)) &&
      !plans.some((other, j) => i !== j && dominates(other, p, budgetMode)),
  );
  const frontIndices = paretoFlags
    .map((ok, i) => (ok ? i : -1))
    .filter((i) => i >= 0);

  // Active plans that actually advance toward the goal (never reward inaction).
  const positiveIndices = frontIndices.filter(
    (i) => primaryChance(plans[i], budgetMode) > 0,
  );
  const activeIndices = positiveIndices.length
    ? positiveIndices
    : frontIndices.filter(
        (i) =>
          plans[i].nextStep.stepProgress > 0 ||
          plans[i].nextStep.kind === "action",
      );
  const pool = activeIndices.length ? activeIndices : frontIndices;

  // 2. Economical: lowest expectedTotalCost strictly among complete-priced achieving plans.
  const pricedAchieving = pool.filter(
    (i) =>
      !isIncompleteOrGap(plans[i]) &&
      plans[i].cost.complete &&
      plans[i].cost.expectedTotalCost !== null &&
      primaryChance(plans[i], budgetMode) > 0,
  );
  let econIdx: number | undefined;
  if (pricedAchieving.length) {
    pricedAchieving.sort(
      (a, b) =>
        plans[a].cost.expectedTotalCost! - plans[b].cost.expectedTotalCost! ||
        primaryChance(plans[b], budgetMode) -
          primaryChance(plans[a], budgetMode) ||
        tieBreakWanted(plans[a], plans[b]),
    );
    econIdx = pricedAchieving[0];
  } else {
    notes.push(
      "Маршрут с неизвестными ценами или нулевым измеренным успехом не получает метку самого дешёвого. Укажите недостающие цены вручную.",
    );
  }

  // 3. Max Chance: highest attemptSuccess (or budgetSuccess in deferred budget mode).
  const byChance = [...pool].sort(
    (a, b) =>
      primaryChance(plans[b], budgetMode) -
        primaryChance(plans[a], budgetMode) ||
      rankingCost(plans[a]) - rankingCost(plans[b]) ||
      plans[b].nextStep.stepProgress - plans[a].nextStep.stepProgress ||
      tieBreakWanted(plans[a], plans[b]),
  );
  const chanceIdx = byChance[0];

  // 4. Safe: lowest risk.total among plans making real progress (preferring positive success).
  const safeCandidates = pool.filter(
    (i) =>
      plans[i].nextStep.kind === "action" &&
      (primaryChance(plans[i], budgetMode) > 0 ||
        plans[i].nextStep.stepProgress > 0),
  );
  const safePool = safeCandidates.length ? safeCandidates : pool;
  safePool.sort(
    (a, b) =>
      plans[a].risk.total - plans[b].risk.total ||
      primaryChance(plans[b], budgetMode) -
        primaryChance(plans[a], budgetMode) ||
      rankingCost(plans[a]) - rankingCost(plans[b]) ||
      tieBreakWanted(plans[a], plans[b]),
  );
  const safeIdx = safePool[0];

  // 5. Balanced: minimax regret over normalized (cost, success, risk) on Pareto front.
  // Constant metrics have range 0 and contribute 0 regret (do not distort order).
  // When all plans only lack a base price (currency costs are known), still compare currency cost!
  const currencyPricedAchieving = pool.filter(
    (i) =>
      !isIncompleteOrGap(plans[i]) &&
      hasCurrencyOnlyCost(plans[i]) &&
      primaryChance(plans[i], budgetMode) > 0,
  );
  const comparableForBalance = pricedAchieving.length
    ? pricedAchieving
    : currencyPricedAchieving.length
      ? currencyPricedAchieving
      : pool;
  const costFn = (p: CraftPlan) =>
    pricedAchieving.length
      ? comparableCost(p) + effortPenalty(p)
      : rankingCost(p, true);
  const costs = comparableForBalance
    .map((i) => costFn(plans[i]))
    .filter(Number.isFinite);
  const minCost = costs.length ? Math.min(...costs) : 0;
  const maxCost = costs.length ? Math.max(...costs) : 0;

  const succs = comparableForBalance.map((i) =>
    primaryChance(plans[i], budgetMode),
  );
  const minSucc = Math.min(...succs);
  const maxSucc = Math.max(...succs);

  const risks = comparableForBalance.map((i) => plans[i].risk.total);
  const minRisk = Math.min(...risks);
  const maxRisk = Math.max(...risks);

  const balanceScores = new Map<number, number>();
  for (const i of comparableForBalance) {
    const p = plans[i];
    const c = costFn(p);
    const s = primaryChance(p, budgetMode);
    const r = p.risk.total;
    const regCost =
      maxCost - minCost > 1e-9 && Number.isFinite(c)
        ? (c - minCost) / (maxCost - minCost)
        : 0;
    const regSucc =
      maxSucc - minSucc > 1e-9 ? (maxSucc - s) / (maxSucc - minSucc) : 0;
    const regRisk =
      maxRisk - minRisk > 1e-9 ? (r - minRisk) / (maxRisk - minRisk) : 0;
    balanceScores.set(i, Math.max(regCost, regSucc, regRisk));
  }

  const byBalanced = [...comparableForBalance].sort((a, b) => {
    const diff = (balanceScores.get(a) ?? 1) - (balanceScores.get(b) ?? 1);
    if (Math.abs(diff) > 1e-9) return diff;
    return tieBreakWanted(plans[a], plans[b]);
  });
  const balancedIdx = byBalanced[0];

  // Collect strategy labels per plan index (deduplicating multi-strategy winners).
  const tags = new Map<number, StrategyId[]>();
  const assign = (idx: number | undefined, id: StrategyId) => {
    if (idx === undefined) return;
    const arr = tags.get(idx) ?? [];
    arr.push(id);
    tags.set(idx, arr);
  };
  assign(econIdx, "economical");
  assign(chanceIdx, "max_chance");
  assign(safeIdx, "safe");
  assign(balancedIdx, "balanced");

  const winnerIndices = [...tags.keys()];

  const all: ComparedPlan[] = plans.map((p, i) => {
    const strategies = tags.get(i) ?? [];
    const deltas: StrategyDelta[] = [];
    for (const otherIdx of winnerIndices) {
      if (otherIdx === i) continue;
      const other = plans[otherIdx];
      const otherLabels = (tags.get(otherIdx) ?? [])
        .map((id) => strategyMeta[id].short)
        .join("/");
      const costDiff =
        p.cost.complete &&
        other.cost.complete &&
        p.cost.expectedTotalCost !== null &&
        other.cost.expectedTotalCost !== null
          ? p.cost.expectedTotalCost - other.cost.expectedTotalCost
          : null;
      deltas.push({
        vs: otherLabels,
        costDiff,
        successDiff:
          primaryChance(p, budgetMode) - primaryChance(other, budgetMode),
        riskDiff: p.risk.total - other.risk.total,
      });
    }
    return {
      ...p,
      strategies,
      strategyLabels: strategies.map((id) => strategyMeta[id].label),
      pareto: paretoFlags[i],
      balancedScore: balanceScores.get(i),
      deltas,
    };
  });

  const byStrategy: Partial<Record<StrategyId, ComparedPlan>> = {
    economical: econIdx !== undefined ? all[econIdx] : undefined,
    max_chance: chanceIdx !== undefined ? all[chanceIdx] : undefined,
    safe: safeIdx !== undefined ? all[safeIdx] : undefined,
    balanced: balancedIdx !== undefined ? all[balancedIdx] : undefined,
  };

  // Recommended list: unique winning routes in canonical strategy order.
  const recommended: ComparedPlan[] = [];
  const seenRec = new Set<string>();
  for (const id of ["balanced", "economical", "max_chance", "safe"] as const) {
    const plan = byStrategy[id];
    if (plan && !seenRec.has(plan.id)) {
      seenRec.add(plan.id);
      recommended.push(plan);
    }
  }

  return { recommended, all, byStrategy, notes, budgetMode };
}
