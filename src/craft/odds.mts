import {
  action,
  actionFamily,
  actionValidated,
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
  currency,
  effectiveNormalIds,
  pool,
  unknown,
  type ItemState,
  type Problem,
  type Rules,
  type Side,
} from "./rules.mts";
import type { Request } from "./transition.mts";

export const ODDS_ENGINE_VERSION = "1.3";

const CATALYSING_OMEN = currency("OmenOnExaltConsumeQuality");

// Families whose random outcomes are modelled with confirmed mechanics & weights.
// Corruption, Chance, desecration, Catalysing Exaltation and auxiliary actions with
// unconfirmed weights are surfaced separately as data gaps rather than normalized with guessed odds.
export const modelledFamilies = new Set([
  "UpgradeToMagic",
  "AddModToMagic",
  "UpgradeMagicToRare",
  "AddModToRare",
  "RerollRare",
  "RemoveMod",
  "UpgradeToRare",
  "FractureRare",
  "ModValues",
  "upgrade",
  "replace",
  "flux",
]);

const limitsDefault = {
  budget: 4000,
  samples: 600,
  valueSamples: 24,
  exactRollCap: 512,
};

export type OddsLimits = Partial<typeof limitsDefault> & {
  seed?: number;
  allowIntervalWeights?: boolean;
  shouldCancel?: () => boolean;
  onProgress?: (done: number, total: number) => void;
};

export type OddsSource =
  | "guaranteed"
  | "community_weights"
  | "interval_weights"
  | "simulation"
  | "gap";

export type ConfidenceInterval = {
  low: number;
  high: number;
  center: number;
};

export type UnfinishedBounds = {
  low: number;
  high: number;
};

export type RiskMetrics = {
  loseCondition: number;
  loseProtected?: number;
  brick: number;
  total: number;
};

export type Odds = {
  status: "exact" | "estimate";
  source: OddsSource;
  event: string;
  success: number;
  progress: number;
  loss: number;
  risk: RiskMetrics;
  wanted: number;
  unwanted: number;
  samples: number;
  successes: number;
  completed: number;
  unfinished: number;
  error: number;
  ci: ConfidenceInterval;
  unfinishedBounds?: UnfinishedBounds;
  seed: number;
  engineVersion: string;
  catalogPatch: string;
  aborted?: boolean;
  missingWeightMods?: string[];
  weightBounds?: { low: number; high: number };
};

export type OddsRow = {
  id: string;
  name: string;
  omens: string[];
  omenNames: string[];
  modelled: boolean;
} & (Odds | (Problem & { source: "gap" }));

// Deterministic Mulberry32 generator: the same seed and inputs always match.
export function random(seed = 1) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export type Random = ReturnType<typeof random>;

// 95% Wilson score interval for k successes in n independent completed runs.
const Z95 = 1.959963984540054;
export function wilsonInterval(
  successes: number,
  completed: number,
  z = Z95,
): ConfidenceInterval {
  if (completed <= 0) return { low: 0, high: 1, center: 0 };
  const p = Math.min(1, Math.max(0, successes / completed));
  const z2 = z * z;
  const denom = 1 + z2 / completed;
  const center = (p + z2 / (2 * completed)) / denom;
  const margin =
    (z * Math.sqrt((p * (1 - p) + z2 / (4 * completed)) / completed)) / denom;
  return {
    low: Math.max(0, center - margin),
    high: Math.min(1, center + margin),
    center: Math.min(1, Math.max(0, center)),
  };
}

// Bounds on true sample success rate when u out of N runs did not finish.
export function unfinishedBounds(
  successes: number,
  unfinished: number,
  total: number,
): UnfinishedBounds | undefined {
  if (unfinished <= 0 || total <= 0) return undefined;
  return {
    low: Math.max(0, Math.min(1, successes / total)),
    high: Math.max(0, Math.min(1, (successes + unfinished) / total)),
  };
}

export function formatZeroSuccesses(completed: number, ci: ConfidenceInterval) {
  return `0 из ${completed.toLocaleString("ru-RU")} (верхняя граница 95% — ${(ci.high * 100).toFixed(2)}%)`;
}

const weightCache = new WeakMap<Rules, Map<string, number | null>>();
export function weightOf(r: Rules, id: string) {
  let map = weightCache.get(r);
  if (!map) {
    map = new Map(r.b.normal.map((t) => [t.modId, t.weight?.value ?? null]));
    weightCache.set(r, map);
  }
  return map.get(id) ?? null;
}

// Check if all normal pool weights on this base are present.
export function weightCoverage(r: Rules) {
  const total = r.b.normal.length;
  const weighted = r.b.normal.filter(
    (t) => typeof t.weight?.value === "number" && t.weight.value > 0,
  ).length;
  return { total, weighted, complete: total > 0 && weighted === total };
}

// Conservative weight bounds [wLo, wMid, wHi] inferred from known normal weights
// on the same side of the base when PoE2DB emits placeholder 1/null weights.
const sideWeightCache = new WeakMap<
  Rules,
  Map<string, { lo: number; mid: number; hi: number }>
>();
export function sideWeightRange(
  r: Rules,
  side?: string,
): { lo: number; mid: number; hi: number } {
  const key = side ?? "all";
  let cache = sideWeightCache.get(r);
  if (!cache) sideWeightCache.set(r, (cache = new Map()));
  const hit = cache.get(key);
  if (hit) return hit;
  const known = r.b.normal
    .filter(
      (t) =>
        (!side || t.side === side) &&
        typeof t.weight?.value === "number" &&
        t.weight.value > 1,
    )
    .map((t) => t.weight!.value)
    .sort((a, b) => a - b);
  let res: { lo: number; mid: number; hi: number };
  if (!known.length) {
    res = { lo: 100, mid: 500, hi: 1000 };
  } else {
    const q = (p: number) =>
      known[Math.min(known.length - 1, Math.floor((known.length - 1) * p))];
    const lo = Math.max(50, Math.min(q(0.1), 250));
    const mid = Math.max(lo, q(0.5));
    const hi = Math.max(mid, Math.min(q(0.95), 2000));
    res = { lo, mid, hi };
  }
  cache.set(key, res);
  return res;
}

export type DistributionDetail = {
  weights: number[];
  estimated: boolean;
  missingMods: string[];
  rawWeights?: Array<number | null>;
  range?: { lo: number; mid: number; hi: number };
};

export function distributionWithBounds(
  r: Rules,
  step: string,
  options: string[],
  allowIntervalWeights = false,
): DistributionDetail | Problem {
  if (step === "remove" || step === "fracture" || step === "flux") {
    return {
      weights: options.map(() => 1 / options.length),
      estimated: false,
      missingMods: [],
    };
  }
  if (step !== "add" && step !== "forgemark") {
    return unknown("Вероятности шага «" + step + "» не подтверждены.");
  }
  const raw = options.map((id) => weightOf(r, id));
  const missing = options.filter((_, i) => !raw[i] || raw[i]! <= 0);
  if (missing.length && !allowIntervalWeights) {
    return unknown(
      "Нет веса выпадения для " +
        missing.slice(0, 3).join(", ") +
        (missing.length > 3 ? " и ещё " + (missing.length - 3) : "") +
        ". Пул нельзя нормировать.",
    );
  }
  if (!missing.length) {
    const sum = raw.reduce<number>((s, w) => s + w!, 0);
    return {
      weights: raw.map((w) => w! / sum),
      estimated: false,
      missingMods: [],
    };
  }
  const sides = new Set(options.map((id) => r.mods[id]?.generation_type));
  const side = sides.size === 1 ? [...sides][0] : undefined;
  const range = sideWeightRange(r, side);
  const filled = raw.map((w) => (w && w > 0 ? w : range.mid));
  const sum = filled.reduce((s, w) => s + w, 0);
  return {
    weights: filled.map((w) => w / sum),
    estimated: true,
    missingMods: missing,
    rawWeights: raw,
    range,
  };
}

// Probabilities of the next random choice. Removal, fracturing and Flux pick any
// eligible affix with equal chance; new affixes follow the base spawn weights.
export function distribution(
  r: Rules,
  step: string,
  options: string[],
): number[] | Problem {
  const res = distributionWithBounds(r, step, options, false);
  return "status" in res ? res : res.weights;
}

// Standalone weighted step evaluator for arbitrary outcome tables (used in
// control-example verification and custom trees).
export type WeightedOutcome = {
  id: string;
  weight: number | null;
  excluded?: boolean;
  // Optional discrete inclusive integer ranges for each rolled stat of this outcome.
  rollRanges?: Array<[number, number]>;
  passes: (values?: number[]) => boolean;
};

export function weightedStepOdds(outcomes: WeightedOutcome[]):
  | {
      status: "exact";
      source: OddsSource;
      success: number;
      totalProbability: number;
      breakdown: Array<{ id: string; chance: number; passChance: number }>;
    }
  | Problem {
  const eligible = outcomes.filter((o) => !o.excluded);
  if (!eligible.length) return unknown("Нет допустимых исходов.");
  const missing = eligible.filter(
    (o) => typeof o.weight !== "number" || !Number.isFinite(o.weight) || o.weight <= 0,
  );
  if (missing.length)
    return unknown(
      "Отсутствуют веса для: " +
        missing.map((o) => o.id).join(", ") +
        ". Неполный пул нельзя нормировать.",
    );
  const sum = eligible.reduce((acc, o) => acc + o.weight!, 0);
  let success = 0;
  let totalProbability = 0;
  const breakdown: Array<{ id: string; chance: number; passChance: number }> =
    [];
  for (const o of eligible) {
    const chance = o.weight! / sum;
    totalProbability += chance;
    let passChance = 0;
    if (!o.rollRanges?.length) {
      passChance = o.passes() ? 1 : 0;
    } else {
      const combos = enumerateIntRanges(o.rollRanges, 4096);
      if (!combos)
        return unknown("Слишком большой диапазон значений для точного перебора.");
      let hits = 0;
      for (const vals of combos) if (o.passes(vals)) hits++;
      passChance = hits / combos.length;
    }
    success += chance * passChance;
    breakdown.push({ id: o.id, chance, passChance });
  }
  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  return {
    status: "exact",
    source: eligible.length === 1 && !eligible[0].rollRanges?.length ? "guaranteed" : "community_weights",
    success: clamp(success),
    totalProbability,
    breakdown,
  };
}

function enumerateIntRanges(
  ranges: Array<[number, number]>,
  cap: number,
): number[][] | undefined {
  let total = 1;
  for (const [min, max] of ranges) {
    const span = max - min + 1;
    if (span <= 0) return [];
    total *= span;
    if (total > cap) return undefined;
  }
  let acc: number[][] = [[]];
  for (const [min, max] of ranges) {
    const next: number[][] = [];
    for (const prefix of acc) {
      for (let v = min; v <= max; v++) next.push([...prefix, v]);
    }
    acc = next;
  }
  return acc;
}

// Divine Orb: the listed values reroll. Missing values are evaluated/sampled later.
function rerolled(item: ItemState, req: Request, ids: string[]): ItemState {
  if (req.omens.some((x) => x.endsWith("DivineRerollImplicits"))) {
    const implicitValues = { ...item.implicitValues };
    for (const id of ids) delete implicitValues[id];
    return { ...item, implicitValues };
  }
  return {
    ...item,
    affixes: item.affixes.map((a) =>
      ids.includes(a.modId) && !a.fractured ? { ...a, values: undefined } : a,
    ),
  };
}

export type Leaf = {
  p: number;
  pLo?: number;
  pHi?: number;
  estimated?: boolean;
  item?: ItemState;
  outcome?: string;
};

type StepContext = {
  allowIntervalWeights?: boolean;
  missingWeightMods?: Set<string>;
};

function nextStep(
  r: Rules,
  item: ItemState,
  req: Request,
  result: ReturnType<typeof action>,
  ctx?: StepContext,
):
  | Leaf
  | Problem
  | {
      options: string[];
      weights: number[];
      step: string;
      estimated: boolean;
      rawWeights?: Array<number | null>;
      range?: { lo: number; mid: number; hi: number };
    } {
  if (result.status === "applied") return { p: 1, item: result.item };
  if (result.status === "terminal") return { p: 1, outcome: result.outcome };
  if (result.status !== "ready") return result;
  if (result.step === "values")
    return { p: 1, item: rerolled(item, req, result.options) };
  if (result.player) return unknown("Шаг требует выбора игрока.");
  if (result.step === "add" && req.omens.includes(CATALYSING_OMEN)) {
    return unknown(
      "Влияние Omen of Catalysing Exaltation на веса модификаторов не подтверждено в текущем снимке каталога — расчёт шанса невозможен (показаны только направление и расход качества).",
    );
  }
  const dist = distributionWithBounds(
    r,
    result.step,
    result.options,
    ctx?.allowIntervalWeights ?? false,
  );
  if ("status" in dist) return dist;
  if (dist.estimated && ctx?.missingWeightMods) {
    for (const id of dist.missingMods) ctx.missingWeightMods.add(id);
  }
  return {
    options: result.options,
    weights: dist.weights,
    step: result.step,
    estimated: dist.estimated,
    rawWeights: dist.rawWeights,
    range: dist.range,
  };
}

export function enumerateAction(
  r: Rules,
  item: ItemState,
  req: Request,
  budget: number,
  shouldCancel?: () => boolean,
  ctx?: StepContext,
): Leaf[] | Problem | "large" | "cancelled" {
  const leaves: Leaf[] = [];
  let calls = 0,
    problem: Problem | undefined,
    cancelled = false;
  const visit = (
    outcomes: string[],
    p: number,
    pLo: number,
    pHi: number,
    est: boolean,
  ) => {
    if (problem || cancelled || calls > budget) return;
    if (shouldCancel?.()) {
      cancelled = true;
      return;
    }
    calls++;
    const result = actionValidated(r, item, { ...req, outcomes });
    const step = nextStep(r, item, req, result, ctx);
    if ("status" in step) problem = step;
    else if ("options" in step) {
      if (step.estimated && step.rawWeights && step.range) {
        const { lo, hi } = step.range;
        const knownSum = step.rawWeights.reduce<number>(
          (s, w) => s + (w && w > 0 ? w : 0),
          0,
        );
        const missingCount = step.rawWeights.filter((w) => !w || w <= 0).length;
        step.options.forEach((id, i) => {
          const w = step.rawWeights![i];
          const isMiss = !w || w <= 0;
          const ownLo = isMiss ? lo : w;
          const ownHi = isMiss ? hi : w;
          const otherMiss = isMiss ? missingCount - 1 : missingCount;
          const otherKnown = isMiss ? knownSum : knownSum - w;
          const probLo = ownLo / (ownLo + otherKnown + otherMiss * hi);
          const probHi = ownHi / (ownHi + otherKnown + otherMiss * lo);
          visit(
            [...outcomes, id],
            p * step.weights[i],
            pLo * probLo,
            pHi * probHi,
            true,
          );
        });
      } else {
        step.options.forEach((id, i) =>
          visit(
            [...outcomes, id],
            p * step.weights[i],
            pLo * step.weights[i],
            pHi * step.weights[i],
            est,
          ),
        );
      }
    } else
      leaves.push({
        p,
        ...(est ? { pLo, pHi, estimated: true } : {}),
        item: step.item,
        outcome: step.outcome,
      });
  };
  visit([], 1, 1, 1, false);
  if (cancelled) return "cancelled";
  return problem ?? (calls > budget ? "large" : leaves);
}

export function sampleAction(
  r: Rules,
  item: ItemState,
  req: Request,
  rng: Random,
  ctx?: StepContext,
): Leaf | Problem {
  const outcomes: string[] = [];
  let estimated = false;
  for (;;) {
    const result = actionValidated(r, item, { ...req, outcomes });
    const step = nextStep(r, item, req, result, ctx);
    if ("status" in step) return step;
    if (!("options" in step)) return estimated ? { ...step, estimated: true } : step;
    if (step.estimated) estimated = true;
    let x = rng(),
      i = 0;
    while (i < step.options.length - 1 && (x -= step.weights[i]) > 0) i++;
    outcomes.push(step.options[i]);
  }
}

// Rolls are uniform integers within the tier range, each stat independently.
export function fillRolls(r: Rules, item: ItemState, rng?: Random) {
  let open = false;
  const roll = (id: string) =>
    r.mods[id].stats.map(({ min, max }) => {
      if (min !== max) open = true;
      return rng ? min + Math.floor(rng() * (max - min + 1)) : min;
    });
  const affixes = item.affixes.map((a) =>
    a.values ? a : { ...a, values: roll(a.modId) },
  );
  const implicitValues = { ...item.implicitValues };
  for (const id of r.b.base.implicits)
    if (
      !implicitValues[id] &&
      r.mods[id].stats.some((s) => s.min !== s.max)
    )
      implicitValues[id] = roll(id);
  return { item: { ...item, affixes, implicitValues }, open };
}

function hasTotalConditions(goal: Objective) {
  return goal.some(
    (g) => g.choices.some((c) => c.kind === "total"),
  );
}

function valueSensitive(goal: Objective) {
  return goal.some((g) =>
    g.choices.some(
      (c) =>
        c.kind === "total" ||
        (c.kind === "mod" && c.minimum.some((v) => v !== null)),
    ),
  );
}

// Try to enumerate all integer roll combinations for open affixes/implicits
// that can affect the goal, up to `cap`. Returns undefined if space > cap.
function enumerateRollVariants(
  r: Rules,
  item: ItemState,
  goal: Objective,
  cap: number,
): ItemState[] | undefined {
  const totalsUsed = hasTotalConditions(goal);
  const relevantModIds = new Set<string>();
  if (!totalsUsed) {
    for (const g of goal) {
      for (const c of g.choices) {
        if (c.kind === "mod" && c.minimum.some((v) => v !== null)) {
          relevantModIds.add(c.modId);
          if (c.better) {
            const tier = r.b.normal.find((t) => t.modId === c.modId);
            if (tier?.tierByLevel) {
              for (const t of r.b.normal) {
                if (
                  t.family === tier.family &&
                  t.side === tier.side &&
                  t.tierByLevel &&
                  t.tierByLevel <= tier.tierByLevel
                )
                  relevantModIds.add(t.modId);
              }
            }
          }
        }
      }
    }
  }
  type Slot =
    | { kind: "affix"; index: number; statIndex: number; min: number; max: number }
    | { kind: "implicit"; modId: string; statIndex: number; min: number; max: number };
  const slots: Slot[] = [];
  let total = 1;
  item.affixes.forEach((a, index) => {
    if (a.values) return;
    if (!totalsUsed && !relevantModIds.has(a.modId)) return;
    r.mods[a.modId].stats.forEach((s, statIndex) => {
      if (s.min !== s.max) {
        total *= s.max - s.min + 1;
        slots.push({ kind: "affix", index, statIndex, min: s.min, max: s.max });
      }
    });
  });
  if (totalsUsed) {
    for (const modId of r.b.base.implicits) {
      if (item.implicitValues?.[modId]) continue;
      r.mods[modId].stats.forEach((s, statIndex) => {
        if (s.min !== s.max) {
          total *= s.max - s.min + 1;
          slots.push({ kind: "implicit", modId, statIndex, min: s.min, max: s.max });
        }
      });
    }
  }
  if (total > cap) return undefined;
  const baseFilled = fillRolls(r, item).item;
  if (!slots.length) return [baseFilled];
  const combos = enumerateIntRanges(
    slots.map((s) => [s.min, s.max]),
    cap,
  );
  if (!combos) return undefined;
  return combos.map((vals) => {
    const affixes = baseFilled.affixes.map((a) => ({
      ...a,
      values: a.values ? [...a.values] : undefined,
    }));
    const implicitValues = { ...baseFilled.implicitValues };
    for (const [k, v] of Object.entries(implicitValues))
      implicitValues[k] = [...v];
    slots.forEach((slot, i) => {
      if (slot.kind === "affix") affixes[slot.index].values![slot.statIndex] = vals[i];
      else implicitValues[slot.modId][slot.statIndex] = vals[i];
    });
    return { ...baseFilled, affixes, implicitValues };
  });
}

// Single shared reachability / irreversible-brick predicate used by BOTH
// single-step exact odds and multi-step planner simulations.
export function isGoalBricked(r: Rules, item: ItemState, goal: Objective) {
  if (item.mirrored || item.sanctified || item.doubleCorrupted) return true;
  if (item.corrupted) return true;
  if (item.affixes.some((a) => a.fractured) || item.forgemarks?.length) {
    const check = evaluateGoal(r, item, goal);
    return check.status === "blocked";
  }
  return false;
}

const SLOT_CAP_STATS = new Set([
  "local_maximum_prefixes_allowed_+",
  "local_maximum_suffixes_allowed_+",
]);

export function goalRelevantModSet(
  r: Rules,
  goal: Objective,
  ilvl = 100,
): Set<string> {
  const rel = new Set<string>();
  let hasLocalTotal = false;
  for (const g of goal) {
    for (const c of g.choices) {
      if (c.kind === "mod") {
        rel.add(c.modId);
        if (c.better) {
          const tier = r.b.normal.find((t) => t.modId === c.modId);
          if (tier?.tierByLevel) {
            for (const t of r.b.normal) {
              if (
                t.family === tier.family &&
                t.side === tier.side &&
                t.tierByLevel &&
                t.tierByLevel <= tier.tierByLevel
              ) {
                rel.add(t.modId);
              }
            }
          }
        }
      } else if (c.kind === "total") {
        const contrib = contributingModsForTotal(r, c.field, ilvl);
        for (const id of contrib.modIds) rel.add(id);
        if (
          [
            "dps",
            "pdps",
            "edps",
            "attacksPerSecond",
            "critChance",
            "armour",
            "evasion",
            "energyShield",
            "block",
            "ward",
          ].includes(c.field)
        ) {
          hasLocalTotal = true;
        }
      }
    }
  }
  for (const [id, m] of Object.entries(r.mods)) {
    if (
      m.stats.some(
        (s) =>
          SLOT_CAP_STATS.has(s.id) ||
          (hasLocalTotal && s.id.startsWith("local_")),
      )
    ) {
      rel.add(id);
    }
  }
  return rel;
}

function stepProbBounds(
  step: {
    options: string[];
    weights: number[];
    estimated: boolean;
    rawWeights?: Array<number | null>;
    range?: { lo: number; mid: number; hi: number };
  },
  i: number,
): { p: number; pLo: number; pHi: number } {
  const p = step.weights[i];
  if (!step.estimated || !step.rawWeights || !step.range) {
    return { p, pLo: p, pHi: p };
  }
  const { lo, hi } = step.range;
  const knownSum = step.rawWeights.reduce<number>(
    (s, w) => s + (w && w > 0 ? w : 0),
    0,
  );
  const missingCount = step.rawWeights.filter((w) => !w || w <= 0).length;
  const w = step.rawWeights[i];
  const isMiss = !w || w <= 0;
  const ownLo = isMiss ? lo : w;
  const ownHi = isMiss ? hi : w;
  const otherMiss = isMiss ? missingCount - 1 : missingCount;
  const otherKnown = isMiss ? knownSum : knownSum - w;
  return {
    p,
    pLo: ownLo / (ownLo + otherKnown + otherMiss * hi),
    pHi: ownHi / (ownHi + otherKnown + otherMiss * lo),
  };
}

// Exact analytical 2-draw combinatorics for Omen of Greater Exaltation (N * (N-1) up to 45k pairs),
// coalescing goal-inert 2nd draws by side so exact evaluation finishes in ~2-5 ms without Monte Carlo noise.
function enumerateTwoModExaltExact(
  r: Rules,
  item: ItemState,
  req: Request,
  goal: Objective,
  shouldCancel: (() => boolean) | undefined,
  ctx: StepContext,
): Leaf[] | Problem | "cancelled" | null {
  if (
    actionFamily(r, req.id) !== "AddModToRare" ||
    !req.omens.includes(currency("OmenOnExaltAddTwoMods"))
  ) {
    return null;
  }
  const res1 = actionValidated(r, item, { ...req, outcomes: [] });
  const step1 = nextStep(r, item, req, res1, ctx);
  if ("status" in step1) return step1;
  if (!("options" in step1)) {
    return [{ p: 1, item: step1.item, outcome: step1.outcome }];
  }

  const floor = req.id.endsWith("3") ? 50 : req.id.endsWith("2") ? 35 : 0;
  const sideOmen: Side | undefined = req.omens.some((o) =>
    o.endsWith("Prefixes"),
  )
    ? "prefix"
    : req.omens.some((o) => o.endsWith("Suffixes"))
      ? "suffix"
      : undefined;
  const relevant = goalRelevantModSet(r, goal, item.ilvl ?? 100);
  const normalIds = effectiveNormalIds(r, item);
  const leaves: Leaf[] = [];

  for (let i = 0; i < step1.options.length; i++) {
    if (shouldCancel?.()) return "cancelled";
    const m1 = step1.options[i];
    const b1 = stepProbBounds(step1, i);
    const item1: ItemState = {
      ...item,
      affixes: [...item.affixes, { modId: m1 }],
    };
    const pool2 = pool(r, item1, normalIds, floor, sideOmen);
    if (!pool2.length) continue;
    const dist2 = distributionWithBounds(
      r,
      "add",
      pool2,
      ctx.allowIntervalWeights ?? false,
    );
    if ("status" in dist2) return dist2;
    if (dist2.estimated && ctx.missingWeightMods) {
      for (const id of dist2.missingMods) ctx.missingWeightMods.add(id);
    }
    const step2 = {
      options: pool2,
      weights: dist2.weights,
      step: "add",
      estimated: dist2.estimated,
      rawWeights: dist2.rawWeights,
      range: dist2.range,
    };
    const est = step1.estimated || step2.estimated;

    let inertP = 0,
      inertPLo = 0,
      inertPHi = 0,
      inertPRep: string | undefined;
    let inertS = 0,
      inertSLo = 0,
      inertSHi = 0,
      inertSRep: string | undefined;

    for (let j = 0; j < pool2.length; j++) {
      const m2 = pool2[j];
      const b2 = stepProbBounds(step2, j);
      const p = b1.p * b2.p;
      const pLo = b1.pLo * b2.pLo;
      const pHi = b1.pHi * b2.pHi;
      if (!relevant.has(m2)) {
        const s2 = r.mods[m2]?.generation_type;
        if (s2 === "prefix") {
          inertP += p;
          inertPLo += pLo;
          inertPHi += pHi;
          inertPRep ??= m2;
          continue;
        }
        if (s2 === "suffix") {
          inertS += p;
          inertSLo += pLo;
          inertSHi += pHi;
          inertSRep ??= m2;
          continue;
        }
      }
      leaves.push({
        p,
        ...(est ? { pLo, pHi, estimated: true } : {}),
        item: {
          ...item1,
          affixes: [...item1.affixes, { modId: m2 }],
        },
      });
    }

    if (inertPRep && inertP > 0) {
      leaves.push({
        p: inertP,
        ...(est ? { pLo: inertPLo, pHi: inertPHi, estimated: true } : {}),
        item: {
          ...item1,
          affixes: [...item1.affixes, { modId: inertPRep }],
        },
      });
    }
    if (inertSRep && inertS > 0) {
      leaves.push({
        p: inertS,
        ...(est ? { pLo: inertSLo, pHi: inertSHi, estimated: true } : {}),
        item: {
          ...item1,
          affixes: [...item1.affixes, { modId: inertSRep }],
        },
      });
    }
  }
  return leaves;
}

export function actionOdds(
  r: Rules,
  item: ItemState,
  goal: Objective,
  request: Partial<Request> & { id: string },
  options: OddsLimits = {},
): Odds | Problem {
  const { budget, samples, valueSamples, exactRollCap } = {
    ...limitsDefault,
    ...options,
  };
  const seed = options.seed ?? 1;
  const rng = random(seed);
  const req: Request = {
    omens: [],
    outcomes: [],
    inputs: [],
    ...request,
  };
  if (req.omens.includes(CATALYSING_OMEN)) {
    return unknown(
      "Влияние Omen of Catalysing Exaltation на веса модификаторов не подтверждено в текущем снимке каталога — расчёт шанса невозможен (показаны только направление и расход качества).",
    );
  }
  const start = goalProgress(r, item, goal);
  if (!start) return unknown("Уточните значения свойств исходного предмета.");
  if (!start.need) return unknown("Добавьте обязательное условие.");

  const actionName = r.c.data.base_items[req.id]?.name ?? req.id;
  const omenLabel = req.omens.length
    ? " + " +
      req.omens.map((x) => r.c.data.base_items[x]?.name ?? x).join(" + ")
    : "";
  const event = `Достичь цели за один шаг: ${actionName}${omenLabel}`;

  const sensitive = valueSensitive(goal);
  const missingWeightMods = new Set<string>();
  const stepCtx: StepContext = {
    allowIntervalWeights: options.allowIntervalWeights ?? false,
    missingWeightMods,
  };
  const fastTwoExalt = enumerateTwoModExaltExact(
    r,
    item,
    req,
    goal,
    options.shouldCancel,
    stepCtx,
  );
  let leaves =
    fastTwoExalt ??
    enumerateAction(
      r,
      item,
      req,
      budget,
      options.shouldCancel,
      stepCtx,
    );
  if (leaves === "cancelled") return unknown("Расчёт отменён.");
  let exact = true;
  let aborted = false;
  let monteCarloLeaves = false;
  if (leaves === "large") {
    exact = false;
    monteCarloLeaves = true;
    const drawn: Leaf[] = [];
    for (let i = 0; i < samples; i++) {
      if (options.shouldCancel?.()) {
        aborted = true;
        break;
      }
      if (options.onProgress && i % 50 === 0) options.onProgress(i, samples);
      const leaf = sampleAction(r, item, req, rng, stepCtx);
      if ("status" in leaf) return leaf;
      drawn.push({ ...leaf, p: 1 });
    }
    if (!drawn.length) return unknown("Расчёт отменён.");
    const norm = 1 / drawn.length;
    leaves = drawn.map((l) => ({ ...l, p: norm }));
  }
  if ("status" in leaves) return leaves;

  let success = 0,
    successLo = 0,
    successHi = 0,
    processedWeight = 0,
    progress = 0,
    loseCondition = 0,
    loseProtected = 0,
    brick = 0,
    loss = 0,
    wanted = 0,
    unwanted = 0,
    count = 0,
    successes = 0,
    stratifiedVar = 0,
    stratifiedWeightSq = 0;
  const usedIntervalWeights = missingWeightMods.size > 0;

  const hadMet = start.metGroups.some(Boolean);
  const hadProtMet = start.protectedMetGroups.some(Boolean);
  for (let idx = 0; idx < leaves.length; idx++) {
    if (options.shouldCancel?.()) {
      aborted = true;
      break;
    }
    const leaf = leaves[idx];
    processedWeight += leaf.p;
    if (!leaf.item) {
      count++;
      const lost = hadMet;
      const lostProt = hadProtMet;
      const isBrick = true;
      loseCondition += leaf.p * Number(lost);
      loseProtected += leaf.p * Number(lostProt);
      brick += leaf.p * Number(isBrick);
      loss += leaf.p;
      continue;
    }
    const plain = fillRolls(r, leaf.item);
    let variants: ItemState[] | undefined;
    if (sensitive && plain.open && exact) {
      variants = enumerateRollVariants(r, leaf.item, goal, exactRollCap);
    }
    if (variants) {
      const p = leaf.p / variants.length;
      let leafMetCount = 0;
      for (const variant of variants) {
        const state = goalProgress(r, variant, goal);
        if (!state) return unknown("Не удалось рассчитать итоговую вещь.");
        const lost = start.metGroups.some(
          (was, g) => was && !state.metGroups[g],
        );
        const lostProt = start.protectedMetGroups.some(
          (was, g) => was && !state.metGroups[g],
        );
        const br = !state.met && isGoalBricked(r, variant, goal);
        if (state.met) {
          successes++;
          leafMetCount++;
        }
        success += p * Number(state.met);
        progress += (p * state.hits) / state.need;
        loseCondition += p * Number(lost);
        loseProtected += p * Number(lostProt);
        brick += p * Number(br);
        loss += p * Number(lost || br);
        wanted += p * state.wanted;
        unwanted += p * state.unwanted;
        count++;
      }
      const passFrac = leafMetCount / variants.length;
      successLo += (leaf.pLo ?? leaf.p) * passFrac;
      successHi += (leaf.pHi ?? leaf.p) * passFrac;
      continue;
    }

    const k = sensitive && plain.open && exact ? valueSamples : 1;
    if (sensitive && plain.open) exact = false;
    let leafHits = 0;
    for (let j = 0; j < k; j++) {
      const filled = sensitive && plain.open ? fillRolls(r, leaf.item, rng) : plain;
      const state = goalProgress(r, filled.item, goal);
      if (!state) return unknown("Не удалось рассчитать итоговую вещь.");
      const p = leaf.p / k;
      const lost = start.metGroups.some((was, g) => was && !state.metGroups[g]);
      const lostProt = start.protectedMetGroups.some(
        (was, g) => was && !state.metGroups[g],
      );
      const br = !state.met && isGoalBricked(r, filled.item, goal);
      if (state.met) {
        successes++;
        leafHits++;
      }
      success += p * Number(state.met);
      progress += (p * state.hits) / state.need;
      loseCondition += p * Number(lost);
      loseProtected += p * Number(lostProt);
      brick += p * Number(br);
      loss += p * Number(lost || br);
      wanted += p * state.wanted;
      unwanted += p * state.unwanted;
      count++;
    }
    const qHat = leafHits / k;
    successLo += (leaf.pLo ?? leaf.p) * qHat;
    successHi += (leaf.pHi ?? leaf.p) * qHat;
    if (!monteCarloLeaves && k > 1) {
      stratifiedVar += (leaf.p * leaf.p * qHat * (1 - qHat)) / k;
      stratifiedWeightSq += (leaf.p * leaf.p) / k;
    }
  }

  // Renormalize accumulated probability mass when aborted partway through leaves.
  if (aborted && processedWeight > 0 && processedWeight < 1 - 1e-9) {
    const inv = 1 / processedWeight;
    success *= inv;
    successLo *= inv;
    successHi *= inv;
    progress *= inv;
    loseCondition *= inv;
    loseProtected *= inv;
    brick *= inv;
    loss *= inv;
    wanted *= inv;
    unwanted *= inv;
  }

  const clamp = (x: number) => Math.min(1, Math.max(0, x));
  success = clamp(success);
  const completed = count;
  const unfinished = aborted ? Math.max(0, samples - completed) : 0;

  let ci: ConfidenceInterval;
  if (exact && !usedIntervalWeights) {
    ci = { low: success, high: success, center: success };
  } else if (usedIntervalWeights && exact) {
    ci = {
      low: clamp(Math.min(success, successLo)),
      high: clamp(Math.max(success, successHi)),
      center: success,
    };
  } else if (!monteCarloLeaves && stratifiedWeightSq > 0) {
    // Stratified effective sample size (prevents false precision from leaves.length * valueSamples).
    const nEff = Math.max(1, Math.round(1 / stratifiedWeightSq));
    const se = Math.sqrt(stratifiedVar);
    const wCi = wilsonInterval(Math.round(success * nEff), nEff);
    ci = {
      low: clamp(Math.min(wCi.low, success - Z95 * se)),
      high: clamp(Math.max(wCi.high, success + Z95 * se)),
      center: success,
    };
  } else {
    ci = wilsonInterval(Math.round(success * completed), completed);
  }
  const source: OddsSource = usedIntervalWeights
    ? "interval_weights"
    : !exact
      ? "simulation"
      : leaves.length === 1 && !valueSensitive(goal)
        ? "guaranteed"
        : "community_weights";

  return {
    status: exact && !usedIntervalWeights ? "exact" : "estimate",
    source,
    event,
    success,
    progress: clamp(progress),
    loss: clamp(loss),
    risk: {
      loseCondition: clamp(loseCondition),
      loseProtected: clamp(loseProtected),
      brick: clamp(brick),
      total: clamp(loss),
    },
    wanted,
    unwanted,
    samples: count,
    successes: exact ? Math.round(success * count) : successes,
    completed,
    unfinished,
    error: exact && !usedIntervalWeights ? 0 : Math.max(ci.high - success, success - ci.low),
    ci,
    unfinishedBounds: unfinishedBounds(
      Math.round(success * completed),
      unfinished,
      completed + unfinished,
    ),
    seed,
    engineVersion: ODDS_ENGINE_VERSION,
    catalogPatch: r.c.data.manifest.patch,
    ...(aborted ? { aborted: true } : {}),
    ...(usedIntervalWeights
      ? {
          missingWeightMods: [...missingWeightMods],
          weightBounds: {
            low: clamp(Math.min(success, successLo)),
            high: clamp(Math.max(success, successHi)),
          },
        }
      : {}),
  };
}

export function oddsTable(
  r: Rules,
  item: ItemState,
  goal: Objective,
  options: OddsLimits & {
    includeUnmodelled?: boolean;
    includeLegacy?: boolean;
  } = {},
) {
  const start = goalProgress(r, item, goal);
  const rows: OddsRow[] = [];
  const includeLegacy = options.includeLegacy ?? false;
  for (const { id, name } of availableActions(r, item, { includeLegacy })) {
    const family = actionFamily(r, id);
    const isModelled = modelledFamilies.has(family);
    if (!isModelled) {
      if (options.includeUnmodelled) {
        rows.push({
          id,
          name,
          omens: [],
          omenNames: [],
          modelled: false,
          source: "gap",
          ...unknown(
            "Вероятности исходов для этого действия не подтверждены в текущем снимке каталога.",
          ),
        });
      }
      continue;
    }
    const variants =
      family === "ModValues"
        ? [[]]
        : [[], ...omenOptions(r, item, id, { includeLegacy })];
    for (const omens of variants) {
      const odds = actionOdds(
        r,
        item,
        goal,
        { id, omens, leagueMode: includeLegacy ? "standard" : "league" },
        options,
      );
      if ("reason" in odds) {
        rows.push({
          id,
          name,
          omens,
          omenNames: omens.map((x) => r.c.data.base_items[x]?.name ?? x),
          modelled: !omens.includes(CATALYSING_OMEN),
          source: "gap",
          ...odds,
        });
      } else {
        rows.push({
          id,
          name,
          omens,
          omenNames: omens.map((x) => r.c.data.base_items[x]?.name ?? x),
          modelled: true,
          ...odds,
        });
      }
    }
  }
  const score = (x: OddsRow) =>
    "success" in x ? x.success * 10 + x.progress - x.loss : -1;
  rows.sort((a, b) => score(b) - score(a));
  return { start, rows };
}

// ---- Exact & Monte Carlo evaluation of finite branching attempt trees ----

export type ChanceBranch = {
  label: string;
  probability: number;
  next: ChanceTreeNode;
};

export type ChanceTreeNode =
  | { kind: "success"; cost?: number }
  | { kind: "fail"; cost?: number }
  | { kind: "step"; label: string; cost: number; branches: ChanceBranch[] }
  | { kind: "choice"; label: string; options: ChanceTreeNode[] };

export type TreeEvaluation = {
  status: "exact";
  source: OddsSource;
  success: number;
  expectedCost: number;
  totalProbability: number;
};

export function evaluateBranchTree(
  node: ChanceTreeNode,
  strategy: "max_chance" | "min_cost" = "max_chance",
): TreeEvaluation | Problem {
  if (node.kind === "success") {
    return {
      status: "exact",
      source: "guaranteed",
      success: 1,
      expectedCost: node.cost ?? 0,
      totalProbability: 1,
    };
  }
  if (node.kind === "fail") {
    return {
      status: "exact",
      source: "guaranteed",
      success: 0,
      expectedCost: node.cost ?? 0,
      totalProbability: 1,
    };
  }
  if (node.kind === "choice") {
    if (!node.options.length) return unknown("Нет доступных вариантов выбора.");
    let best: TreeEvaluation | undefined;
    for (const opt of node.options) {
      const ev = evaluateBranchTree(opt, strategy);
      if ("status" in ev && ev.status !== "exact") return ev;
      const val = ev as TreeEvaluation;
      if (
        !best ||
        (strategy === "max_chance"
          ? val.success > best.success ||
            (val.success === best.success && val.expectedCost < best.expectedCost)
          : val.expectedCost < best.expectedCost)
      ) {
        best = val;
      }
    }
    return best!;
  }
  if (!node.branches.length) return unknown("У шага отсутствуют ветви.");
  const sumP = node.branches.reduce((acc, b) => acc + b.probability, 0);
  if (Math.abs(sumP - 1) > 1e-6)
    return unknown(
      `Сумма вероятностей ветвей шага «${node.label}» равна ${(sumP * 100).toFixed(2)}% вместо 100%.`,
    );
  let success = 0;
  let expectedCost = node.cost;
  for (const branch of node.branches) {
    const child = evaluateBranchTree(branch.next, strategy);
    if ("status" in child && child.status !== "exact") return child;
    const ev = child as TreeEvaluation;
    success += branch.probability * ev.success;
    expectedCost += branch.probability * ev.expectedCost;
  }
  return {
    status: "exact",
    source: "community_weights",
    success: Math.min(1, Math.max(0, success)),
    expectedCost,
    totalProbability: sumP,
  };
}

export type TreeSimulation = {
  status: "estimate";
  source: "simulation";
  runs: number;
  completed: number;
  unfinished: number;
  successes: number;
  success: number;
  expectedCost: number;
  successfulMeanCost: number | null;
  ci: ConfidenceInterval;
  unfinishedBounds?: UnfinishedBounds;
  seed: number;
  engineVersion: string;
  aborted: boolean;
};

export function simulateBranchTree(
  node: ChanceTreeNode,
  options: {
    runs?: number;
    seed?: number;
    maxDepth?: number;
    strategy?: "max_chance" | "min_cost";
    shouldCancel?: () => boolean;
    onProgress?: (done: number, total: number) => void;
  } = {},
): TreeSimulation {
  const runs = options.runs ?? 10000;
  const seed = options.seed ?? 42;
  const maxDepth = options.maxDepth ?? 64;
  const strategy = options.strategy ?? "max_chance";
  const rng = random(seed);

  let completed = 0,
    unfinished = 0,
    successes = 0,
    totalCost = 0,
    successCost = 0,
    aborted = false;

  for (let i = 0; i < runs; i++) {
    if (options.shouldCancel?.()) {
      aborted = true;
      break;
    }
    if (options.onProgress && i % 250 === 0) options.onProgress(i, runs);
    let cur: ChanceTreeNode = node;
    let cost = 0;
    let depth = 0;
    let done = false;
    while (depth < maxDepth) {
      if (cur.kind === "success") {
        cost += cur.cost ?? 0;
        completed++;
        successes++;
        totalCost += cost;
        successCost += cost;
        done = true;
        break;
      }
      if (cur.kind === "fail") {
        cost += cur.cost ?? 0;
        completed++;
        totalCost += cost;
        done = true;
        break;
      }
      if (cur.kind === "choice") {
        // Choose according to exact evaluation of options.
        let pick = cur.options[0];
        let bestScore = -Infinity;
        for (const opt of cur.options) {
          const ev = evaluateBranchTree(opt, strategy);
          const sc =
            "success" in ev
              ? strategy === "max_chance"
                ? ev.success - ev.expectedCost * 1e-6
                : -ev.expectedCost
              : -Infinity;
          if (sc > bestScore) {
            bestScore = sc;
            pick = opt;
          }
        }
        cur = pick;
        depth++;
        continue;
      }
      cost += cur.cost;
      let u = rng();
      let picked = cur.branches[cur.branches.length - 1];
      for (const br of cur.branches) {
        u -= br.probability;
        if (u <= 0) {
          picked = br;
          break;
        }
      }
      cur = picked.next;
      depth++;
    }
    if (!done) {
      unfinished++;
      totalCost += cost;
    }
  }

  const started = completed + unfinished;
  const success = completed > 0 ? successes / completed : 0;
  return {
    status: "estimate",
    source: "simulation",
    runs: started,
    completed,
    unfinished,
    successes,
    success,
    expectedCost: started > 0 ? totalCost / started : 0,
    successfulMeanCost: successes > 0 ? successCost / successes : null,
    ci: wilsonInterval(successes, completed),
    unfinishedBounds: unfinishedBounds(successes, unfinished, started),
    seed,
    engineVersion: ODDS_ENGINE_VERSION,
    aborted,
  };
}

// ---- Deferred budget mode calculations ----

export type BudgetOdds = {
  attempts: number;
  attemptSuccess: number;
  budgetSuccess: number;
  exhaustionChance: number;
  attemptCost: number;
  budget: number;
  remainder: number;
};

// Closed-form for independent identical attempts with fixed cost.
// When `firstAttemptOwned` is true, the 1st attempt uses the already-owned item
// (spending only `attemptCost`), while each restart buys a replacement base minus salvage.
export function budgetAttemptOdds(
  attemptSuccess: number,
  attemptCost: number,
  budget: number,
  options: {
    firstAttemptOwned?: boolean;
    replacementBaseCost?: number;
    missSalvage?: number;
    allowRestart?: boolean;
  } = {},
): BudgetOdds {
  const p = Math.min(1, Math.max(0, attemptSuccess));
  if (budget <= 0 || attemptCost < 0) {
    return {
      attempts: 0,
      attemptSuccess: p,
      budgetSuccess: 0,
      exhaustionChance: 1,
      attemptCost,
      budget,
      remainder: Math.max(0, budget),
    };
  }
  if (options.firstAttemptOwned) {
    if (budget < attemptCost) {
      return {
        attempts: 0,
        attemptSuccess: p,
        budgetSuccess: 0,
        exhaustionChance: 1,
        attemptCost,
        budget,
        remainder: Math.max(0, budget),
      };
    }
    const remAfterFirst = budget - attemptCost;
    if (options.allowRestart === false) {
      return {
        attempts: 1,
        attemptSuccess: p,
        budgetSuccess: p,
        exhaustionChance: 1 - p,
        attemptCost,
        budget,
        remainder: remAfterFirst,
      };
    }
    const extraPerTry =
      attemptCost +
      (options.replacementBaseCost ?? 0) -
      (options.missSalvage ?? 0);
    const extra =
      extraPerTry > 0 ? Math.floor(remAfterFirst / extraPerTry) : 0;
    const attempts = 1 + extra;
    const budgetSuccess = 1 - Math.pow(1 - p, attempts);
    return {
      attempts,
      attemptSuccess: p,
      budgetSuccess,
      exhaustionChance: 1 - budgetSuccess,
      attemptCost,
      budget,
      remainder: remAfterFirst - extra * Math.max(0, extraPerTry),
    };
  }
  if (attemptCost <= 0) {
    return {
      attempts: 0,
      attemptSuccess: p,
      budgetSuccess: 0,
      exhaustionChance: 1,
      attemptCost,
      budget,
      remainder: Math.max(0, budget),
    };
  }
  const attempts = Math.floor(budget / attemptCost);
  const budgetSuccess = attempts > 0 ? 1 - Math.pow(1 - p, attempts) : 0;
  return {
    attempts,
    attemptSuccess: p,
    budgetSuccess,
    exhaustionChance: 1 - budgetSuccess,
    attemptCost,
    budget,
    remainder: budget - attempts * attemptCost,
  };
}

// Expected cost to first success under independent identical retries:
// Fresh bases: (B + F - (1 - p) * R) / p
// First base owned: F + ((1 - p) / p) * (B + F - R)
export function expectedRepeatCost(params: {
  baseCost: number;
  attemptCost: number;
  missSalvage?: number;
  successRate: number;
  firstOwned?: boolean;
}): number | null {
  const { baseCost, attemptCost, missSalvage = 0, successRate, firstOwned } =
    params;
  if (successRate <= 0) return null;
  if (successRate >= 1) return firstOwned ? attemptCost : baseCost + attemptCost;
  const p = Math.min(1, Math.max(0, successRate));
  const val = firstOwned
    ? attemptCost + ((1 - p) / p) * (baseCost + attemptCost - missSalvage)
    : (baseCost + attemptCost - (1 - p) * missSalvage) / p;
  return Math.max(0, val);
}

export type BudgetSimulation = {
  budget: number;
  runs: number;
  completed: number;
  successes: number;
  budgetSuccess: number;
  exhaustionChance: number;
  expectedSpent: number;
  successfulCost: {
    mean: number | null;
    p25: number | null;
    p50: number | null;
    p75: number | null;
  };
  ci: ConfidenceInterval;
  seed: number;
};

function quantile(sorted: number[], q: number): number | null {
  if (!sorted.length) return null;
  const idx = Math.min(
    sorted.length - 1,
    Math.max(0, Math.floor((sorted.length - 1) * q)),
  );
  return sorted[idx];
}

// Simulate repeated attempts on a variable-cost branching tree within a fixed budget.
export function simulateBudgetTree(
  node: ChanceTreeNode,
  budget: number,
  options: { runs?: number; seed?: number; baseCost?: number } = {},
): BudgetSimulation {
  const runs = options.runs ?? 5000;
  const seed = options.seed ?? 101;
  const baseCost = options.baseCost ?? 0;
  const rng = random(seed);

  let successes = 0;
  let totalSpent = 0;
  const successCosts: number[] = [];

  for (let i = 0; i < runs; i++) {
    let remaining = budget;
    let spent = 0;
    let firstAttempt = true;
    let succeeded = false;
    while (remaining >= (firstAttempt ? 0 : baseCost)) {
      if (!firstAttempt) {
        if (remaining < baseCost) break;
        remaining -= baseCost;
        spent += baseCost;
      }
      firstAttempt = false;
      let cur: ChanceTreeNode = node;
      let canAfford = true;
      let depth = 0;
      while (depth++ < 64) {
        if (cur.kind === "success") {
          const c = cur.cost ?? 0;
          if (remaining < c) {
            canAfford = false;
            break;
          }
          remaining -= c;
          spent += c;
          succeeded = true;
          break;
        }
        if (cur.kind === "fail") {
          const c = cur.cost ?? 0;
          if (remaining < c) {
            canAfford = false;
            break;
          }
          remaining -= c;
          spent += c;
          break;
        }
        if (cur.kind === "choice") {
          cur = cur.options[0];
          continue;
        }
        if (remaining < cur.cost) {
          canAfford = false;
          break;
        }
        remaining -= cur.cost;
        spent += cur.cost;
        let u = rng();
        let picked = cur.branches[cur.branches.length - 1];
        for (const br of cur.branches) {
          u -= br.probability;
          if (u <= 0) {
            picked = br;
            break;
          }
        }
        cur = picked.next;
      }
      if (succeeded || !canAfford) break;
      if (spent === 0) break; // prevent infinite 0-cost loop
    }
    totalSpent += spent;
    if (succeeded) {
      successes++;
      successCosts.push(spent);
    }
  }

  successCosts.sort((a, b) => a - b);
  const budgetSuccess = runs > 0 ? successes / runs : 0;
  return {
    budget,
    runs,
    completed: runs,
    successes,
    budgetSuccess,
    exhaustionChance: 1 - budgetSuccess,
    expectedSpent: runs > 0 ? totalSpent / runs : 0,
    successfulCost: {
      mean: successCosts.length
        ? successCosts.reduce((a, b) => a + b, 0) / successCosts.length
        : null,
      p25: quantile(successCosts, 0.25),
      p50: quantile(successCosts, 0.5),
      p75: quantile(successCosts, 0.75),
    },
    ci: wilsonInterval(successes, runs),
    seed,
  };
}
