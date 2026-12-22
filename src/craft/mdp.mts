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
  distributionWithBounds,
  enumerateAction,
  expectedRepeatCost,
  fillRolls,
  isGoalBricked,
  sideWeightRange,
  weightOf,
  type ConfidenceInterval,
  type OddsSource,
  type RiskMetrics,
} from "./odds.mts";
import {
  actionCost,
  baseReplacementCost,
  type CostBreakdown,
  type PriceSheet,
} from "./pricing.mts";
import {
  consumableAvailability,
  currency,
  effectiveNormalIds,
  limits as slotLimits,
  pool,
  remainingSlots,
  type ItemState,
  type Rules,
  type Side,
} from "./rules.mts";
import { plainText } from "../item-text.mts";

export type VictimOutcome = {
  modId: string;
  label: string;
  side: Side;
  chance: number;
  verdict:
    | "goal_met"
    | "brick"
    | "lose_protected"
    | "lose_condition"
    | "fracture_target"
    | "fracture_useful"
    | "safe_junk";
};

export type StepTimelineEntry = {
  step: string;
  detail: string;
  cost?: number;
  chance?: number;
};

type GroupSpec = {
  index: number;
  need: number;
  protect: boolean;
  requiresFracture: boolean;
  openSlot?: { side: Side; min: number };
  // Distinct target families inside this group (each entry maps modId -> roll pass fraction).
  families: Array<{
    key: string;
    side: Side;
    modPass: Map<string, number>;
    groups: Set<string>;
  }>;
};

type CompiledGoal = {
  groups: GroupSpec[];
  allTargetMods: Map<string, { groupIndices: number[]; side: Side; passFrac: number; familyKey: string }>;
  allTargetGroups: Set<string>;
  openNeed: { prefix: number; suffix: number };
  needsFracture: boolean;
  protectedIndices: number[];
  wantedResGroups: Set<string>;
};

const RES_FIELD_TO_GROUP: Record<string, string> = {
  fire: "FireResistance",
  cold: "ColdResistance",
  lightning: "LightningResistance",
  chaos: "ChaosResistance",
};

// Check whether the objective can be compiled cleanly into the exact abstract MDP
// (mod conditions, open_slot conditions, and single-element resistance totals).
export function canCompileMdp(r: Rules, goal: Objective): boolean {
  const req = goal.filter((g) => g.priority === "required");
  if (!req.length || req.length > 5) return false;
  for (const g of req) {
    if (g.count > 3) return false;
    for (const c of g.choices) {
      if (c.kind === "total") {
        if (!RES_FIELD_TO_GROUP[c.field]) return false;
      }
      if (c.kind === "mod") {
        // Corrupted / bloodmark / desecrated-only mods cannot be rolled by normal orbs in MDP.
        if (r.corrupted.has(c.modId) || r.bloodmark.has(c.modId)) return false;
        if (
          !c.via &&
          !r.normal.has(c.modId) &&
          !r.extraNormal.has(c.modId) &&
          ![...r.influencePools.values()].some((s) => s.has(c.modId))
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

function modPassFraction(
  r: Rules,
  modId: string,
  refModId: string,
  minimum: (number | null)[],
): number {
  const m = r.mods[modId];
  const ref = r.mods[refModId];
  if (!m || !ref) return 0;
  let frac = 1;
  for (let i = 0; i < minimum.length; i++) {
    const reqMin = minimum[i];
    if (reqMin === null) continue;
    const statIdx = m.stats.findIndex((s) => s.id === ref.stats[i]?.id);
    if (statIdx < 0) return 0;
    const { min, max } = m.stats[statIdx];
    if (reqMin > max) return 0;
    if (reqMin <= min) continue;
    frac *= (max - reqMin + 1) / (max - min + 1);
  }
  return frac;
}

function compileGoal(r: Rules, item: ItemState, goal: Objective): CompiledGoal {
  const groups: GroupSpec[] = [];
  const allTargetMods = new Map<
    string,
    { groupIndices: number[]; side: Side; passFrac: number; familyKey: string }
  >();
  const allTargetGroups = new Set<string>();
  const openNeed = { prefix: 0, suffix: 0 };
  const wantedResGroups = new Set<string>();
  let needsFracture = false;
  const protectedIndices: number[] = [];

  let reqIdx = 0;
  for (const g of goal) {
    if (g.priority !== "required") continue;
    const idx = reqIdx++;
    if (g.protect) protectedIndices.push(idx);
    const famMap = new Map<
      string,
      { key: string; side: Side; modPass: Map<string, number>; groups: Set<string> }
    >();
    let requiresFracture = false;
    let openSlot: { side: Side; min: number } | undefined;

    for (const c of g.choices) {
      if (c.kind === "open_slot") {
        openSlot = { side: c.side, min: c.min };
        openNeed[c.side] = Math.max(openNeed[c.side], c.min);
        continue;
      }
      if (c.kind === "total") {
        const resGroup = RES_FIELD_TO_GROUP[c.field];
        if (!resGroup) continue;
        wantedResGroups.add(resGroup);
        // Subtract any resistance already provided by implicits/augments.
        const implicitBonus = r.b.base.implicits.reduce((sum, impId) => {
          const im = r.mods[impId];
          const vals = item.implicitValues?.[impId];
          if (!im) return sum;
          const hit = im.stats.findIndex((s) =>
            s.id.includes(c.field + "_damage_resistance") ||
            s.id === "base_resist_all_elements_%",
          );
          if (hit < 0) return sum;
          return sum + (vals?.[hit] ?? im.stats[hit].min);
        }, 0);
        const neededFromMod = Math.max(1, c.min - implicitBonus);
        const fKey = "total:" + c.field;
        const entry = famMap.get(fKey) ?? {
          key: fKey,
          side: "suffix" as Side,
          modPass: new Map<string, number>(),
          groups: new Set<string>([resGroup]),
        };
        for (const row of r.b.normal) {
          if (row.side !== "suffix") continue;
          const m = r.mods[row.modId];
          if (!m || !m.groups.includes(resGroup)) continue;
          const st = m.stats[0];
          if (!st || st.max < neededFromMod) continue;
          const pass =
            neededFromMod <= st.min
              ? 1
              : (st.max - neededFromMod + 1) / (st.max - st.min + 1);
          entry.modPass.set(
            row.modId,
            Math.max(entry.modPass.get(row.modId) ?? 0, pass),
          );
          m.groups.forEach((grp) => allTargetGroups.add(grp));
        }
        famMap.set(fKey, entry);
        continue;
      }

      if (c.fractured) {
        requiresFracture = true;
        needsFracture = true;
      }
      const m0 = r.mods[c.modId];
      if (!m0) continue;
      const side = (
        m0.generation_type === "prefix" ? "prefix" : "suffix"
      ) as Side;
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
      const fKey = "mod:" + m0.type + (c.fractured ? ":frac" : "");
      const entry = famMap.get(fKey) ?? {
        key: fKey,
        side,
        modPass: new Map<string, number>(),
        groups: new Set<string>(m0.groups),
      };
      for (const id of ids) {
        const pass = modPassFraction(r, id, c.modId, c.minimum);
        if (pass <= 0) continue;
        entry.modPass.set(id, Math.max(entry.modPass.get(id) ?? 0, pass));
        const modObj = r.mods[id];
        if (modObj) {
          modObj.groups.forEach((grp) => {
            entry.groups.add(grp);
            allTargetGroups.add(grp);
            if (Object.values(RES_FIELD_TO_GROUP).includes(grp))
              wantedResGroups.add(grp);
          });
        }
      }
      famMap.set(fKey, entry);
    }

    const families = [...famMap.values()];
    for (const fam of families) {
      for (const [modId, passFrac] of fam.modPass) {
        const prev = allTargetMods.get(modId);
        if (prev) {
          if (!prev.groupIndices.includes(idx)) prev.groupIndices.push(idx);
          prev.passFrac = Math.max(prev.passFrac, passFrac);
        } else {
          allTargetMods.set(modId, {
            groupIndices: [idx],
            side: fam.side,
            passFrac,
            familyKey: fam.key,
          });
        }
      }
    }

    groups.push({
      index: idx,
      need: g.count,
      protect: !!g.protect,
      requiresFracture,
      openSlot,
      families,
    });
  }

  return {
    groups,
    allTargetMods,
    allTargetGroups,
    openNeed,
    needsFracture,
    protectedIndices,
    wantedResGroups,
  };
}

// Abstract state representation for SSP MDP.
// Captures rarity, per-group hit counts, target/junk P/S counts, fracture & crafted state, and bad desecration.
type AbstractState = {
  rarity: 0 | 1 | 2; // 0=Normal, 1=Magic, 2=Rare
  hits: number[]; // hits[g] in 0..groups[g].need
  tP: number; // removable target prefixes
  tS: number; // removable target suffixes
  jP: number; // removable junk prefixes
  jS: number; // removable junk suffixes
  fracP: number; // fractured prefixes (total)
  fracS: number; // fractured suffixes (total)
  fracTargetP: number; // fractured target prefixes
  fracTargetS: number; // fractured target suffixes
  craftedUsed: number; // 0..cap.crafted
  desJunkSide: 0 | 1 | 2; // 0=none, 1=prefix, 2=suffix
  hasFracTarget: boolean; // whether fractured target requirement is satisfied
};

function encodeAbs(s: AbstractState): string {
  return `${s.rarity}|${s.hits.join(",")}|${s.tP},${s.tS},${s.jP},${s.jS}|${s.fracP},${s.fracS},${s.fracTargetP},${s.fracTargetS}|${s.craftedUsed}|${s.desJunkSide}|${s.hasFracTarget ? 1 : 0}`;
}

function isAbsGoal(
  s: AbstractState,
  compiled: CompiledGoal,
  cap: { prefix: number; suffix: number },
): boolean {
  const rCapP = s.rarity === 0 ? 0 : s.rarity === 1 ? Math.min(1, cap.prefix) : cap.prefix;
  const rCapS = s.rarity === 0 ? 0 : s.rarity === 1 ? Math.min(1, cap.suffix) : cap.suffix;
  const freeP = Math.max(0, rCapP - (s.tP + s.jP + s.fracP));
  const freeS = Math.max(0, rCapS - (s.tS + s.jS + s.fracS));
  for (const g of compiled.groups) {
    if (g.openSlot) {
      const free = g.openSlot.side === "prefix" ? freeP : freeS;
      if (free < g.openSlot.min) return false;
      continue;
    }
    if (s.hits[g.index] < g.need) return false;
    if (g.requiresFracture && !s.hasFracTarget) return false;
  }
  return true;
}

function concreteToAbstract(
  r: Rules,
  item: ItemState,
  goal: Objective,
  compiled: CompiledGoal,
): AbstractState | "GOAL" | "BRICK" {
  const prog = goalProgress(r, item, goal);
  if (prog?.met) return "GOAL";
  if (isGoalBricked(r, item, goal)) return "BRICK";

  const rarity: 0 | 1 | 2 =
    item.rarity === "Normal" ? 0 : item.rarity === "Magic" ? 1 : 2;
  const hits = compiled.groups.map(() => 0);
  const hitFamilyKeysPerGroup = compiled.groups.map(() => new Set<string>());
  let tP = 0,
    tS = 0,
    jP = 0,
    jS = 0,
    fracP = 0,
    fracS = 0,
    fracTargetP = 0,
    fracTargetS = 0,
    craftedUsed = 0;
  let desJunkSide: 0 | 1 | 2 = 0;
  let hasFracTarget = false;

  for (const a of item.affixes) {
    const m = r.mods[a.modId];
    if (!m) continue;
    const isP = m.generation_type === "prefix";
    if (a.crafted || a.via) craftedUsed++;

    let isTarget = false;
    const info = compiled.allTargetMods.get(a.modId);
    if (info) {
      // Check if actual roll values satisfy at least one group's condition.
      for (const gi of info.groupIndices) {
        const gSpec = compiled.groups[gi];
        if (gSpec.requiresFracture && !a.fractured) {
          // Present unfractured: still counts as target mod on item for fracturing!
          isTarget = true;
          continue;
        }
        const fam = gSpec.families.find((f) => f.modPass.has(a.modId));
        if (fam) {
          const hit = !a.values || checkConcreteModMatch(r, goal, gi, a);
          if (hit) {
            isTarget = true;
            if (!hitFamilyKeysPerGroup[gi].has(fam.key)) {
              hitFamilyKeysPerGroup[gi].add(fam.key);
              hits[gi] = Math.min(gSpec.need, hits[gi] + 1);
            }
            if (gSpec.requiresFracture && a.fractured) hasFracTarget = true;
          }
        }
      }
    }

    if (a.fractured) {
      if (isP) {
        fracP++;
        if (isTarget) fracTargetP++;
      } else {
        fracS++;
        if (isTarget) fracTargetS++;
      }
    } else if (isTarget) {
      if (isP) tP++;
      else tS++;
    } else {
      if (isP) jP++;
      else jS++;
      if (a.desecrated || r.desecrated.has(a.modId)) {
        desJunkSide = isP ? 1 : 2;
      }
    }
  }

  return {
    rarity,
    hits,
    tP,
    tS,
    jP,
    jS,
    fracP,
    fracS,
    fracTargetP,
    fracTargetS,
    craftedUsed,
    desJunkSide,
    hasFracTarget,
  };
}

function checkConcreteModMatch(
  r: Rules,
  goal: Objective,
  reqIdx: number,
  a: ItemState["affixes"][number],
): boolean {
  let idx = 0;
  for (const g of goal) {
    if (g.priority !== "required") continue;
    if (idx++ !== reqIdx) continue;
    for (const c of g.choices) {
      if (c.kind === "mod") {
        const ref = r.mods[c.modId];
        const m = r.mods[a.modId];
        if (!ref || !m) continue;
        if (!a.values) return true;
        const ok = c.minimum.every((minVal, si) => {
          if (minVal === null) return true;
          const j = m.stats.findIndex((s) => s.id === ref.stats[si]?.id);
          return j >= 0 && (a.values![j] ?? m.stats[j].max) >= minVal;
        });
        if (ok) return true;
      } else if (c.kind === "total" && RES_FIELD_TO_GROUP[c.field]) {
        const m = r.mods[a.modId];
        if (!m || !m.groups.includes(RES_FIELD_TO_GROUP[c.field])) continue;
        if (!a.values || (a.values[0] ?? 0) >= c.min) return true;
      }
    }
  }
  return false;
}

// Compute exact per-affix victim breakdown for concrete first step on `startItem`.
export function computeVictimBreakdown(
  r: Rules,
  startItem: ItemState,
  goal: Objective,
  actionId: string,
  omens: string[],
  leagueMode: "league" | "standard",
  fixedOutcome?: string,
): VictimOutcome[] {
  const fam = actionFamily(r, actionId);
  if (
    !["RemoveMod", "RerollRare", "FractureRare", "replace", "flux", "forgemark"].includes(
      fam,
    )
  ) {
    return [];
  }
  const startProg = goalProgress(r, startItem, goal);
  if (!startProg) return [];

  const firstCheck = action(r, startItem, {
    id: actionId,
    omens,
    outcomes: [],
    leagueMode,
  });
  if (firstCheck.status !== "ready") return [];
  if (
    !["remove", "fracture", "flux", "mark"].includes(firstCheck.step)
  ) {
    return [];
  }

  const candidateIds = fixedOutcome
    ? firstCheck.options.includes(fixedOutcome)
      ? [fixedOutcome]
      : []
    : firstCheck.options;
  if (!candidateIds.length) return [];
  const chance = 1 / candidateIds.length;
  const results: VictimOutcome[] = [];

  for (const modId of candidateIds) {
    const m = r.mods[modId];
    if (!m) continue;
    const side: Side = m.generation_type === "prefix" ? "prefix" : "suffix";
    const label = plainText(m.text || m.name || modId);

    // Evaluate immediate structural effect of selecting `modId` as victim / fracture target.
    let verdict: VictimOutcome["verdict"] = "safe_junk";
    if (fam === "FractureRare") {
      const appliedRes = action(r, startItem, {
        id: actionId,
        omens,
        outcomes: [modId],
        leagueMode,
      });
      if (appliedRes.status === "applied") {
        const filled = fillRolls(r, appliedRes.item).item;
        const pAfter = goalProgress(r, filled, goal);
        if (pAfter?.met) verdict = "goal_met";
        else if (isGoalBricked(r, filled, goal)) verdict = "brick";
        else {
          const isTarget = goal.some(
            (g) =>
              g.priority === "required" &&
              g.choices.some(
                (c) =>
                  c.kind === "mod" &&
                  (c.modId === modId ||
                    (c.better &&
                      r.mods[c.modId]?.groups.some((gr) =>
                        m.groups.includes(gr),
                      ))),
              ),
          );
          const isWanted = goal.some(
            (g) =>
              g.priority === "wanted" &&
              g.choices.some((c) => c.kind === "mod" && c.modId === modId),
          );
          verdict = isTarget
            ? "fracture_target"
            : isWanted
              ? "fracture_useful"
              : "safe_junk";
        }
      }
    } else if (fam === "flux") {
      const appliedRes = action(r, startItem, {
        id: actionId,
        omens,
        outcomes: candidateIds.length === 1 ? [] : [modId],
        leagueMode,
      });
      if (appliedRes.status === "applied") {
        const filled = fillRolls(r, appliedRes.item).item;
        const pAfter = goalProgress(r, filled, goal);
        if (pAfter?.met) verdict = "goal_met";
        else if (
          pAfter &&
          startProg.protectedMetGroups.some((w, i) => w && !pAfter.metGroups[i])
        )
          verdict = "lose_protected";
        else if (
          pAfter &&
          startProg.metGroups.some((w, i) => w && !pAfter.metGroups[i])
        )
          verdict = "lose_condition";
      }
    } else {
      // Removal (Annul / Chaos / Essence replace / Forgemark): inspect item without `modId`.
      const stripped: ItemState = {
        ...startItem,
        affixes: startItem.affixes.filter((a) => a.modId !== modId),
      };
      const pAfter = goalProgress(r, stripped, goal);
      if (pAfter?.met) verdict = "goal_met";
      else if (
        pAfter &&
        startProg.protectedMetGroups.some((w, i) => w && !pAfter.metGroups[i])
      )
        verdict = "lose_protected";
      else if (
        pAfter &&
        startProg.metGroups.some((w, i) => w && !pAfter.metGroups[i])
      )
        verdict = "lose_condition";
    }

    results.push({ modId, label, side, chance, verdict });
  }

  return results;
}

// Precomputed pool weights for a given item ilvl and currency minimum floor.
type SideWeights = {
  total: number;
  byGroupHit: number[]; // effective hitting weight for each unmet group on this side
  byGroupFrac: number[]; // fraction of total weight hitting group g
  estimated: boolean;
  missingMods: string[];
};

function computeSidePoolWeights(
  r: Rules,
  baseItem: ItemState,
  compiled: CompiledGoal,
  side: Side,
  minimum: number,
  allowIntervalWeights: boolean,
): SideWeights | null {
  const emptyRare: ItemState = {
    ...baseItem,
    rarity: "Rare",
    affixes: [],
    hidden: undefined,
    forgemarks: undefined,
  };
  const ids = pool(r, emptyRare, effectiveNormalIds(r, emptyRare), minimum, side);
  if (!ids.length) return null;
  const dist = distributionWithBounds(r, "add", ids, allowIntervalWeights);
  if ("status" in dist) return null;

  const range = sideWeightRange(r, side);
  let total = 0;
  const byGroupHit = compiled.groups.map(() => 0);

  for (const id of ids) {
    const rawW = weightOf(r, id);
    const w = rawW && rawW > 0 ? rawW : range.mid;
    total += w;
    for (const g of compiled.groups) {
      if (g.openSlot) continue;
      for (const fam of g.families) {
        if (fam.side !== side) continue;
        const pass = fam.modPass.get(id);
        if (pass && pass > 0) {
          byGroupHit[g.index] += w * pass;
        }
      }
    }
  }
  if (total <= 0) return null;
  return {
    total,
    byGroupHit,
    byGroupFrac: byGroupHit.map((w) => w / total),
    estimated: dist.estimated,
    missingMods: dist.missingMods,
  };
}

export type MdpTransition = {
  to: string; // encoded AbstractState | "GOAL" | "BRICK" | "RESTART"
  prob: number;
  loseCond?: boolean;
  loseProt?: boolean;
  brick?: boolean;
};

export type MdpActionSpec = {
  key: string;
  id: string;
  omens: string[];
  consumables: string[];
  victimModId?: string; // for Forgemarks
  cost: number;
  costBreakdown: CostBreakdown;
  transitions: MdpTransition[];
  estimatedWeights: boolean;
  missingWeightMods: string[];
};

export type MdpSolvedPlan = {
  id: string;
  firstAction: {
    id: string;
    omens: string[];
    consumables: string[];
    victimModId?: string;
    cost: CostBreakdown;
    stepChance: number;
    stepProgress: number;
    stepRisk: RiskMetrics;
    stepSource: OddsSource;
    victims: VictimOutcome[];
  };
  mode: "economical" | "max_chance" | "safe";
  attemptSuccess: number; // exact horizon success (no survivorship bias!)
  expectedTotalCost: number | null;
  attemptCost: number;
  expectedSteps: number;
  risk: RiskMetrics;
  exactFirstStepBrick?: number;
  completePricing: boolean;
  missingItems: string[];
  estimatedWeights: boolean;
  missingWeightMods: string[];
  weightBounds?: { low: number; high: number };
  timeline: StepTimelineEntry[];
  branches: Array<{
    condition: string;
    probability: number;
    nextAction: string;
    actionId?: string;
    omens?: string[];
    expectedEffect: string;
    riskNote?: string;
  }>;
  exploredStates: number;
  budget?: {
    budget: number;
    attempts: number;
    budgetSuccess: number;
    exhaustionChance: number;
    successfulMeanCost: number | null;
    successfulP50Cost: number | null;
  };
};

// Enumerate legal abstract transitions for one single-mod addition onto state `s`.
function addSingleModTransitions(
  s: AbstractState,
  compiled: CompiledGoal,
  cap: { prefix: number; suffix: number },
  sideWeights: Map<string, SideWeights | null>,
  minimum: number,
  forcedSide?: Side,
  nextRarity?: 1 | 2,
): { transitions: MdpTransition[]; estimated: boolean; missingMods: string[] } | null {
  const rarity = nextRarity ?? s.rarity;
  const rCapP = rarity === 1 ? Math.min(1, cap.prefix) : cap.prefix;
  const rCapS = rarity === 1 ? Math.min(1, cap.suffix) : cap.suffix;
  const openP = rCapP - (s.tP + s.jP + s.fracP);
  const openS = rCapS - (s.tS + s.jS + s.fracS);

  const canP = openP > 0 && (!forcedSide || forcedSide === "prefix");
  const canS = openS > 0 && (!forcedSide || forcedSide === "suffix");
  if (!canP && !canS) return null;

  const wp = canP ? sideWeights.get(`prefix@${minimum}`) ?? null : null;
  const ws = canS ? sideWeights.get(`suffix@${minimum}`) ?? null : null;
  if ((canP && !wp) || (canS && !ws)) return null;

  // Approximate remaining available pool weight subtracting occupied slots (each occupied slot blocks ~1/12 of side pool).
  const occP = s.tP + s.jP + s.fracP;
  const occS = s.tS + s.jS + s.fracS;
  const availP = wp ? Math.max(wp.total * 0.2, wp.total * (1 - occP * 0.06)) : 0;
  const availS = ws ? Math.max(ws.total * 0.2, ws.total * (1 - occS * 0.06)) : 0;
  const totalW = availP + availS;
  if (totalW <= 0) return null;

  const acc = new Map<string, MdpTransition>();
  const addT = (next: AbstractState | "GOAL" | "BRICK", p: number, brick = false) => {
    if (p <= 1e-12) return;
    const to =
      typeof next === "string"
        ? next
        : isAbsGoal(next, compiled, cap)
          ? "GOAL"
          : encodeAbs(next);
    const prev = acc.get(to);
    if (prev) {
      prev.prob += p;
      prev.brick = prev.brick || brick;
    } else {
      acc.set(to, { to, prob: p, brick });
    }
  };

  const applySide = (side: Side, sw: SideWeights, sideShare: number) => {
    const isP = side === "prefix";
    let usedHitShare = 0;

    // For each unmet group that has target families on this side:
    for (const g of compiled.groups) {
      if (g.openSlot) continue;
      if (s.hits[g.index] >= g.need) continue;
      const rawHitW = sw.byGroupHit[g.index];
      if (rawHitW <= 0) continue;
      const totalFamsOnSide = g.families.filter((f) => f.side === side).length;
      if (totalFamsOnSide <= 0) continue;
      // Proportion of still-unhit families in this group.
      const remainingFrac = Math.max(
        0,
        (totalFamsOnSide - s.hits[g.index]) / totalFamsOnSide,
      );
      const effHitW = Math.min(sw.total * 0.9, rawHitW * remainingFrac);
      const pHit = sideShare * (effHitW / sw.total);
      if (pHit <= 1e-12) continue;
      usedHitShare += pHit;

      const nextHits = [...s.hits];
      nextHits[g.index] = Math.min(g.need, nextHits[g.index] + 1);
      const next: AbstractState = {
        ...s,
        rarity,
        hits: nextHits,
        tP: s.tP + (isP ? 1 : 0),
        tS: s.tS + (isP ? 0 : 1),
      };
      addT(next, pHit);
    }

    const pJunk = Math.max(0, sideShare - usedHitShare);
    if (pJunk > 1e-12) {
      const next: AbstractState = {
        ...s,
        rarity,
        jP: s.jP + (isP ? 1 : 0),
        jS: s.jS + (isP ? 0 : 1),
      };
      addT(next, pJunk);
    }
  };

  if (wp && availP > 0) applySide("prefix", wp, availP / totalW);
  if (ws && availS > 0) applySide("suffix", ws, availS / totalW);

  const estimated = !!(wp?.estimated || ws?.estimated);
  const missingMods = [
    ...(wp?.missingMods ?? []),
    ...(ws?.missingMods ?? []),
  ];
  return { transitions: [...acc.values()], estimated, missingMods };
}

// Chain two stochastic transition tables (e.g. Remove -> Add for Chaos, or Add -> Add for Greater Exaltation).
function chainTransitions(
  first: MdpTransition[],
  step2: (stateKey: string) => MdpTransition[] | null,
): MdpTransition[] | null {
  const acc = new Map<string, MdpTransition>();
  for (const t1 of first) {
    if (t1.to === "GOAL" || t1.to === "BRICK") {
      const prev = acc.get(t1.to);
      if (prev) {
        prev.prob += t1.prob;
        prev.loseCond = prev.loseCond || t1.loseCond;
        prev.loseProt = prev.loseProt || t1.loseProt;
        prev.brick = prev.brick || t1.brick;
      } else {
        acc.set(t1.to, { ...t1 });
      }
      continue;
    }
    const nexts = step2(t1.to);
    if (!nexts) return null;
    for (const t2 of nexts) {
      const p = t1.prob * t2.prob;
      if (p <= 1e-12) continue;
      const prev = acc.get(t2.to);
      if (prev) {
        prev.prob += p;
        prev.loseCond = prev.loseCond || t1.loseCond || t2.loseCond;
        prev.loseProt = prev.loseProt || t1.loseProt || t2.loseProt;
        prev.brick = prev.brick || t1.brick || t2.brick;
      } else {
        acc.set(t2.to, {
          to: t2.to,
          prob: p,
          loseCond: t1.loseCond || t2.loseCond,
          loseProt: t1.loseProt || t2.loseProt,
          brick: t1.brick || t2.brick,
        });
      }
    }
  }
  return [...acc.values()];
}

// Build single-removal abstract transitions (Annul / Chaos / Essence replace).
function removeSingleModTransitions(
  s: AbstractState,
  compiled: CompiledGoal,
  cap: { prefix: number; suffix: number },
  forcedSide?: Side,
  onlyDesecrated = false,
): MdpTransition[] | null {
  if (onlyDesecrated) {
    if (s.desJunkSide === 0) return null;
    const isP = s.desJunkSide === 1;
    const next: AbstractState = {
      ...s,
      jP: Math.max(0, s.jP - (isP ? 1 : 0)),
      jS: Math.max(0, s.jS - (isP ? 0 : 1)),
      desJunkSide: 0,
    };
    return [
      {
        to: isAbsGoal(next, compiled, cap) ? "GOAL" : encodeAbs(next),
        prob: 1,
      },
    ];
  }

  const candTP = !forcedSide || forcedSide === "prefix" ? s.tP : 0;
  const candJP = !forcedSide || forcedSide === "prefix" ? s.jP : 0;
  const candTS = !forcedSide || forcedSide === "suffix" ? s.tS : 0;
  const candJS = !forcedSide || forcedSide === "suffix" ? s.jS : 0;
  const totalRem = candTP + candJP + candTS + candJS;
  if (totalRem <= 0) return null;

  const out: MdpTransition[] = [];
  const push = (
    next: AbstractState,
    prob: number,
    loseCond: boolean,
    loseProt: boolean,
  ) => {
    const to = isAbsGoal(next, compiled, cap) ? "GOAL" : encodeAbs(next);
    const prev = out.find((x) => x.to === to);
    if (prev) {
      prev.prob += prob;
      prev.loseCond = prev.loseCond || loseCond;
      prev.loseProt = prev.loseProt || loseProt;
    } else {
      out.push({ to, prob, loseCond, loseProt });
    }
  };

  if (candJP > 0) {
    push(
      {
        ...s,
        jP: s.jP - 1,
        desJunkSide: s.desJunkSide === 1 && s.jP === 1 ? 0 : s.desJunkSide,
      },
      candJP / totalRem,
      false,
      false,
    );
  }
  if (candJS > 0) {
    push(
      {
        ...s,
        jS: s.jS - 1,
        desJunkSide: s.desJunkSide === 2 && s.jS === 1 ? 0 : s.desJunkSide,
      },
      candJS / totalRem,
      false,
      false,
    );
  }
  if (candTP > 0) {
    // Decrement one met prefix-bearing group hit.
    const nextHits = [...s.hits];
    let lostProt = false;
    for (const g of compiled.groups) {
      if (
        !g.openSlot &&
        nextHits[g.index] > 0 &&
        g.families.some((f) => f.side === "prefix")
      ) {
        if (g.protect && nextHits[g.index] >= g.need) lostProt = true;
        nextHits[g.index] = Math.max(0, nextHits[g.index] - 1);
        break;
      }
    }
    push(
      { ...s, tP: s.tP - 1, hits: nextHits },
      candTP / totalRem,
      true,
      lostProt,
    );
  }
  if (candTS > 0) {
    const nextHits = [...s.hits];
    let lostProt = false;
    for (const g of compiled.groups) {
      if (
        !g.openSlot &&
        nextHits[g.index] > 0 &&
        g.families.some((f) => f.side === "suffix")
      ) {
        if (g.protect && nextHits[g.index] >= g.need) lostProt = true;
        nextHits[g.index] = Math.max(0, nextHits[g.index] - 1);
        break;
      }
    }
    push(
      { ...s, tS: s.tS - 1, hits: nextHits },
      candTS / totalRem,
      true,
      lostProt,
    );
  }
  return out;
}

export function solveCraftMdp(
  r: Rules,
  startItem: ItemState,
  goal: Objective,
  sheet: PriceSheet,
  limits: {
    excludedConsumables: string[];
    consumableCaps: Record<string, number>;
    allowRestart: boolean;
    includeLegacyConsumables: boolean;
    allowIntervalWeights: boolean;
    budget?: number;
    maxDepth: number;
    maxNodes: number;
    timeoutMs: number;
  },
  isRedundantOmenFn: (
    r: Rules,
    item: ItemState,
    id: string,
    omens: string[],
  ) => boolean,
  actionLabelFn: (r: Rules, id: string, omens: string[]) => string,
  describeEffectFn: (r: Rules, id: string, omens: string[]) => string,
  shouldCancel?: () => boolean,
): { plans: MdpSolvedPlan[]; exploredStates: number } | null {
  if (!canCompileMdp(r, goal)) return null;
  if (startItem.hidden || startItem.forgemarks?.length) return null;

  const startedAt = Date.now();
  const compiled = compileGoal(r, startItem, goal);
  const rareCap = slotLimits(r, { ...startItem, rarity: "Rare" });
  const excluded = new Set(limits.excludedConsumables);
  const leagueMode = limits.includeLegacyConsumables ? "standard" : "league";
  const baseInfo = baseReplacementCost(r, sheet);
  const missSalvage = sheet.missSalvage ?? 0;
  const restartCost = Math.max(
    0,
    (baseInfo.complete ? baseInfo.knownCost : 0) - missSalvage,
  );

  const isConsumableAllowed = (ids: string[]) => {
    const counts = new Map<string, number>();
    for (const id of ids) {
      if (excluded.has(id)) return false;
      if (
        !limits.includeLegacyConsumables &&
        consumableAvailability(id).status !== "league"
      )
        return false;
      counts.set(id, (counts.get(id) ?? 0) + 1);
    }
    for (const [id, q] of counts) {
      if (
        Object.hasOwn(limits.consumableCaps, id) &&
        limits.consumableCaps[id] < q
      )
        return false;
    }
    return true;
  };

  // Precompute side weights for all relevant orb floors (0, 35, 44, 50, 70).
  const sideWeights = new Map<string, SideWeights | null>();
  for (const side of ["prefix", "suffix"] as const) {
    for (const floor of [0, 35, 44, 50, 70]) {
      if ((startItem.ilvl ?? 0) < floor) continue;
      sideWeights.set(
        `${side}@${floor}`,
        computeSidePoolWeights(
          r,
          startItem,
          compiled,
          side,
          floor,
          limits.allowIntervalWeights,
        ),
      );
    }
  }

  // Gather goal-relevant Essences / Alloys / Liquids.
  const relevantGuarantees: Array<{
    id: string;
    upgrade: boolean;
    side: Side;
    hitsGroups: number[];
    forcedFrac: boolean;
  }> = [];
  for (const [id, rule] of r.guaranteed) {
    if (!isConsumableAllowed([id])) continue;
    const hitMod = rule.mods.find((m) => compiled.allTargetMods.has(m));
    if (!hitMod) continue;
    const info = compiled.allTargetMods.get(hitMod)!;
    const desc = String(r.c.data.base_items[id]?.properties.description ?? "");
    relevantGuarantees.push({
      id,
      upgrade: rule.upgrade,
      side: info.side,
      hitsGroups: info.groupIndices,
      forcedFrac: desc.includes("[Fracture|Fractured]"),
    });
  }

  // Fresh base abstract state (for restart loop).
  const freshState: AbstractState = {
    rarity: 0,
    hits: compiled.groups.map(() => 0),
    tP: 0,
    tS: 0,
    jP: 0,
    jS: 0,
    fracP: 0,
    fracS: 0,
    fracTargetP: 0,
    fracTargetS: 0,
    craftedUsed: 0,
    desJunkSide: 0,
    hasFracTarget: false,
  };

  const startAbs = concreteToAbstract(r, startItem, goal, compiled);
  if (startAbs === "GOAL" || startAbs === "BRICK") return null;

  // 1. Expand concrete legal first actions from `startItem` (EXACT 1st step!).
  const startProg = goalProgress(r, startItem, goal)!;
  const hasProtectedMet = startProg.protectedMetGroups.some(Boolean);

  type ConcreteFirst = {
    key: string;
    id: string;
    omens: string[];
    consumables: string[];
    victimModId?: string;
    cost: CostBreakdown;
    transitions: MdpTransition[];
    stepChance: number;
    stepProgress: number;
    stepRisk: RiskMetrics;
    stepSource: OddsSource;
    stepExact: boolean;
    estimatedWeights: boolean;
    missingWeightMods: string[];
    weightBounds?: { low: number; high: number };
    victims: VictimOutcome[];
    concreteBranches: Array<{
      condition: string;
      probability: number;
      toKey: string;
      riskNote?: string;
    }>;
  };

  const concreteFirsts: ConcreteFirst[] = [];
  const rawAvail = availableActions(r, startItem, {
    includeLegacy: limits.includeLegacyConsumables,
  });

  // Candidate orb/essence/flux/forgemark specs for step 0.
  const step0Specs: Array<{
    id: string;
    omens: string[];
    victimModId?: string;
  }> = [];

  for (const { id } of rawAvail) {
    const fam = actionFamily(r, id);
    if (fam === "forgemark") {
      // Model normal replacement Forgemarks (not upgrade/bloodmark) per eligible junk victim!
      if (startItem.affixes.some((a) => a.fractured)) continue;
      const check = action(r, startItem, { id, omens: [], leagueMode });
      if (check.status !== "ready" || check.step !== "mark") continue;
      // Only consider marking non-protected affixes (prefer junk affixes).
      for (const victimModId of check.options) {
        const isTarget = compiled.allTargetMods.has(victimModId);
        if (isTarget) continue; // never intentionally destroy a target affix with a random Forgemark
        if (isConsumableAllowed([id])) {
          step0Specs.push({ id, omens: [], victimModId });
        }
      }
      continue;
    }

    if (
      ![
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
      ].includes(fam)
    ) {
      continue;
    }

    const guarantee = r.guaranteed.get(id);
    if (guarantee && !guarantee.mods.some((m) => compiled.allTargetMods.has(m)))
      continue;

    const omenSets =
      fam === "ModValues" || fam === "flux" || fam === "FractureRare"
        ? [[]]
        : [
            [],
            ...omenOptions(r, startItem, id, {
              includeLegacy: limits.includeLegacyConsumables,
            }),
          ];

    for (const omens of omenSets) {
      if (omens.includes(currency("OmenOnExaltConsumeQuality"))) continue;
      if (isRedundantOmenFn(r, startItem, id, omens)) continue;
      if (!isConsumableAllowed([id, ...omens])) continue;
      step0Specs.push({ id, omens });
    }
  }

  // Evaluate exact concrete step 0 -> abstract states!
  const discoveredStates = new Map<string, AbstractState>();
  const registerState = (s: AbstractState): string => {
    const k = encodeAbs(s);
    if (!discoveredStates.has(k)) discoveredStates.set(k, s);
    return k;
  };
  const freshKey = registerState(freshState);
  registerState(startAbs);

  for (const spec of step0Specs) {
    if (shouldCancel?.()) return null;
    if (Date.now() - startedAt > limits.timeoutMs * 0.5) break;

    const fam = actionFamily(r, spec.id);
    const consumables = [spec.id, ...spec.omens];
    const cost = actionCost(r, sheet, consumables);

    // Special handling for Forgemark: mark victim -> reforge_marks!
    if (fam === "forgemark" && spec.victimModId) {
      const marked = action(r, startItem, {
        id: spec.id,
        outcomes: [spec.victimModId],
        leagueMode,
      });
      if (marked.status !== "applied") continue;
      const missingSet = new Set<string>();
      const leaves = enumerateAction(
        r,
        marked.item,
        { id: "reforge_marks", omens: [], outcomes: [], inputs: [], leagueMode },
        1500,
        shouldCancel,
        {
          allowIntervalWeights: limits.allowIntervalWeights,
          missingWeightMods: missingSet,
        },
      );
      if (!Array.isArray(leaves) || !leaves.length) continue;

      const tAcc = new Map<string, MdpTransition>();
      let stepChance = 0,
        stepProgress = 0,
        brickP = 0,
        loseP = 0,
        loseProtP = 0;
      const victims = computeVictimBreakdown(
        r,
        startItem,
        goal,
        spec.id,
        [],
        leagueMode,
        spec.victimModId,
      );
      for (const leaf of leaves) {
        if (!leaf.item) continue;
        const filled = fillRolls(r, leaf.item).item;
        const prog = goalProgress(r, filled, goal);
        if (!prog) continue;
        const lost = startProg.metGroups.some((w, i) => w && !prog.metGroups[i]);
        const lostProt = startProg.protectedMetGroups.some(
          (w, i) => w && !prog.metGroups[i],
        );
        const abs = concreteToAbstract(r, filled, goal, compiled);
        const isBrick = abs === "BRICK";
        const to =
          typeof abs === "string" ? abs : registerState(abs);
        if (abs === "GOAL") stepChance += leaf.p;
        stepProgress += (leaf.p * prog.hits) / prog.need;
        if (isBrick) brickP += leaf.p;
        if (lost) loseP += leaf.p;
        if (lostProt) loseProtP += leaf.p;
        const prev = tAcc.get(to);
        if (prev) {
          prev.prob += leaf.p;
          prev.loseCond = prev.loseCond || lost;
          prev.loseProt = prev.loseProt || lostProt;
          prev.brick = prev.brick || isBrick;
        } else {
          tAcc.set(to, {
            to,
            prob: leaf.p,
            loseCond: lost,
            loseProt: lostProt,
            brick: isBrick,
          });
        }
      }
      if (hasProtectedMet && loseProtP > 0) continue;
      concreteFirsts.push({
        key: `${spec.id}@${spec.victimModId}`,
        id: spec.id,
        omens: [],
        consumables,
        victimModId: spec.victimModId,
        cost,
        transitions: [...tAcc.values()],
        stepChance,
        stepProgress,
        stepRisk: {
          loseCondition: loseP,
          loseProtected: loseProtP,
          brick: brickP,
          total: Math.min(1, Math.max(loseP, brickP)),
        },
        stepSource: missingSet.size ? "interval_weights" : "community_weights",
        stepExact: !missingSet.size,
        estimatedWeights: missingSet.size > 0,
        missingWeightMods: [...missingSet],
        victims,
        concreteBranches: summarizeFirstTransitions(
          [...tAcc.values()],
          discoveredStates,
          startAbs,
        ),
      });
      continue;
    }

    // Special handling for Orb of Alchemy: analytical 4-mod chain (no 100k leaf blowup!).
    if (fam === "UpgradeToRare") {
      const sideOmen: Side | undefined = spec.omens.some((o) =>
        o.endsWith("Prefixes"),
      )
        ? "prefix"
        : spec.omens.some((o) => o.endsWith("Suffixes"))
          ? "suffix"
          : undefined;
      let curTrans: MdpTransition[] = [
        { to: registerState({ ...freshState, rarity: 2 }), prob: 1 },
      ];
      let est = false;
      const miss = new Set<string>();
      const startHasMet = startProg.metGroups.some(Boolean);
      const startHasProt = startProg.protectedMetGroups.some(Boolean);
      if (hasProtectedMet && startHasProt) continue;
      let ok = true;
      for (let step = 0; step < 4; step++) {
        const chained = chainTransitions(curTrans, (sKey) => {
          const st = discoveredStates.get(sKey);
          if (!st) return null;
          const forced =
            sideOmen &&
            ((sideOmen === "prefix" && st.tP + st.jP + st.fracP < rareCap.prefix) ||
              (sideOmen === "suffix" && st.tS + st.jS + st.fracS < rareCap.suffix))
              ? sideOmen
              : undefined;
          const res = addSingleModTransitions(
            st,
            compiled,
            rareCap,
            sideWeights,
            0,
            forced,
            2,
          );
          if (!res) return null;
          if (res.estimated) est = true;
          res.missingMods.forEach((m) => miss.add(m));
          for (const tr of res.transitions) {
            if (tr.to !== "GOAL" && tr.to !== "BRICK") {
              // Ensure state is decoded & registered.
              if (!discoveredStates.has(tr.to)) {
                discoveredStates.set(tr.to, decodeAbs(tr.to));
              }
            }
          }
          return res.transitions;
        });
        if (!chained) {
          ok = false;
          break;
        }
        curTrans = chained;
      }
      if (!ok) continue;
      if (startHasMet) {
        curTrans = curTrans.map((t) => ({
          ...t,
          loseCond: t.to !== "GOAL",
        }));
      }
      const stepChance = curTrans
        .filter((t) => t.to === "GOAL")
        .reduce((s, t) => s + t.prob, 0);
      const stepProgress = curTrans.reduce((s, t) => {
        if (t.to === "GOAL") return s + t.prob;
        const st = discoveredStates.get(t.to);
        if (!st) return s;
        const got = st.hits.reduce((a, b) => a + b, 0);
        const tot = compiled.groups.reduce((a, g) => a + g.need, 0);
        return s + (tot > 0 ? (t.prob * got) / tot : 0);
      }, 0);
      concreteFirsts.push({
        key: consumables.join("+"),
        id: spec.id,
        omens: spec.omens,
        consumables,
        cost,
        transitions: curTrans,
        stepChance,
        stepProgress,
        stepRisk: {
          loseCondition: startHasMet ? 1 - stepChance : 0,
          loseProtected: 0,
          brick: 0,
          total: startHasMet ? 1 - stepChance : 0,
        },
        stepSource: est ? "interval_weights" : "community_weights",
        stepExact: !est,
        estimatedWeights: est,
        missingWeightMods: [...miss],
        victims: [],
        concreteBranches: summarizeFirstTransitions(
          curTrans,
          discoveredStates,
          startAbs,
        ),
      });
      continue;
    }

    // Standard concrete 1st step via exact enumeration (budget 2000 covers Exalt, Chaos, Annul, Fracture, Flux, Essence, Transmute, Augment, Regal!).
    const missingSet = new Set<string>();
    const leaves = enumerateAction(
      r,
      startItem,
      { id: spec.id, omens: spec.omens, outcomes: [], inputs: [], leagueMode },
      2500,
      shouldCancel,
      {
        allowIntervalWeights: limits.allowIntervalWeights,
        missingWeightMods: missingSet,
      },
    );
    if (leaves === "cancelled") return null;
    if (leaves === "large") {
      // Fallback for large 2-step concrete actions (e.g. Greater Exaltation = 50*50=2500+ leaves):
      // compose exact 1st add with abstract 2nd add!
      if (
        fam === "AddModToRare" &&
        spec.omens.includes(currency("OmenOnExaltAddTwoMods"))
      ) {
        const sideOmen: Side | undefined = spec.omens.some((o) =>
          o.endsWith("Prefixes"),
        )
          ? "prefix"
          : spec.omens.some((o) => o.endsWith("Suffixes"))
            ? "suffix"
            : undefined;
        const floor = spec.id.endsWith("3") ? 50 : spec.id.endsWith("2") ? 35 : 0;
        const step1 = addSingleModTransitions(
          startAbs,
          compiled,
          rareCap,
          sideWeights,
          floor,
          sideOmen,
        );
        if (!step1) continue;
        for (const tr of step1.transitions) {
          if (tr.to !== "GOAL" && tr.to !== "BRICK" && !discoveredStates.has(tr.to))
            discoveredStates.set(tr.to, decodeAbs(tr.to));
        }
        const miss = new Set(step1.missingMods);
        let est = step1.estimated;
        const step2 = chainTransitions(step1.transitions, (sKey) => {
          const st = discoveredStates.get(sKey);
          if (!st) return null;
          const res = addSingleModTransitions(
            st,
            compiled,
            rareCap,
            sideWeights,
            floor,
            sideOmen,
          );
          if (!res) return null;
          if (res.estimated) est = true;
          res.missingMods.forEach((m) => miss.add(m));
          for (const tr of res.transitions) {
            if (tr.to !== "GOAL" && tr.to !== "BRICK" && !discoveredStates.has(tr.to))
              discoveredStates.set(tr.to, decodeAbs(tr.to));
          }
          return res.transitions;
        });
        if (!step2) continue;
        const stepChance = step2
          .filter((t) => t.to === "GOAL")
          .reduce((s, t) => s + t.prob, 0);
        concreteFirsts.push({
          key: consumables.join("+"),
          id: spec.id,
          omens: spec.omens,
          consumables,
          cost,
          transitions: step2,
          stepChance,
          stepProgress: stepChance,
          stepRisk: { loseCondition: 0, loseProtected: 0, brick: 0, total: 0 },
          stepSource: est ? "interval_weights" : "community_weights",
          stepExact: !est,
          estimatedWeights: est,
          missingWeightMods: [...miss],
          victims: [],
          concreteBranches: summarizeFirstTransitions(
            step2,
            discoveredStates,
            startAbs,
          ),
        });
      }
      continue;
    }
    if (!Array.isArray(leaves) || !leaves.length) continue;

    // Also compute exact single-step odds (for roll minimums, risk, weightBounds).
    const odds = actionOdds(
      r,
      startItem,
      goal,
      { id: spec.id, omens: spec.omens, leagueMode },
      {
        budget: 2500,
        samples: 200,
        seed: 17,
        allowIntervalWeights: limits.allowIntervalWeights,
        shouldCancel,
      },
    );
    if ("reason" in odds) continue;
    if (hasProtectedMet && (odds.risk.loseProtected ?? 0) > 0) continue;

    // Group concrete leaves into exact abstract next states.
    const tAcc = new Map<string, MdpTransition>();
    let totalProb = 0;
    for (const leaf of leaves) {
      totalProb += leaf.p;
      if (!leaf.item) {
        const prev = tAcc.get("BRICK");
        if (prev) prev.prob += leaf.p;
        else
          tAcc.set("BRICK", {
            to: "BRICK",
            prob: leaf.p,
            brick: true,
            loseCond: startProg.metGroups.some(Boolean),
            loseProt: hasProtectedMet,
          });
        continue;
      }
      // Compute exact roll pass probability if the newly added/changed mod has a roll minimum!
      const plain = fillRolls(r, leaf.item).item;
      const newAffix = leaf.item.affixes.find((a) => !a.values);
      const targetInfo = newAffix
        ? compiled.allTargetMods.get(newAffix.modId)
        : undefined;
      const passFrac =
        targetInfo && targetInfo.passFrac < 1 && targetInfo.passFrac > 0
          ? targetInfo.passFrac
          : 1;

      const recordLeaf = (it: ItemState, p: number) => {
        if (p <= 1e-12) return;
        const prog = goalProgress(r, it, goal);
        const lost =
          !!prog &&
          startProg.metGroups.some((w, i) => w && !prog.metGroups[i]);
        const lostProt =
          !!prog &&
          startProg.protectedMetGroups.some((w, i) => w && !prog.metGroups[i]);
        const abs = concreteToAbstract(r, it, goal, compiled);
        const isBrick = abs === "BRICK";
        const to = typeof abs === "string" ? abs : registerState(abs);
        const prev = tAcc.get(to);
        if (prev) {
          prev.prob += p;
          prev.loseCond = prev.loseCond || lost;
          prev.loseProt = prev.loseProt || lostProt;
          prev.brick = prev.brick || isBrick;
        } else {
          tAcc.set(to, {
            to,
            prob: p,
            loseCond: lost,
            loseProt: lostProt,
            brick: isBrick,
          });
        }
      };

      if (passFrac < 1 && newAffix) {
        // Split cleanly into passing roll vs failing roll!
        const maxItem: ItemState = {
          ...leaf.item,
          affixes: leaf.item.affixes.map((a) =>
            a === newAffix
              ? { ...a, values: r.mods[a.modId].stats.map((s) => s.max) }
              : a.values
                ? a
                : { ...a, values: r.mods[a.modId].stats.map((s) => s.min) },
          ),
        };
        recordLeaf(maxItem, leaf.p * passFrac);
        recordLeaf(plain, leaf.p * (1 - passFrac));
      } else {
        recordLeaf(plain, leaf.p);
      }
    }

    if (totalProb <= 0) continue;
    const transitions = [...tAcc.values()].map((t) => ({
      ...t,
      prob: t.prob / totalProb,
    }));
    const victims = computeVictimBreakdown(
      r,
      startItem,
      goal,
      spec.id,
      spec.omens,
      leagueMode,
    );

    concreteFirsts.push({
      key: consumables.join("+"),
      id: spec.id,
      omens: spec.omens,
      consumables,
      cost,
      transitions,
      stepChance: odds.success,
      stepProgress: odds.progress,
      stepRisk: odds.risk,
      stepSource: odds.source,
      stepExact: odds.status === "exact",
      estimatedWeights: missingSet.size > 0 || odds.source === "interval_weights",
      missingWeightMods: odds.missingWeightMods ?? [...missingSet],
      weightBounds: odds.weightBounds,
      victims,
      concreteBranches: summarizeFirstTransitions(
        transitions,
        discoveredStates,
        startAbs,
      ),
    });
  }

  if (!concreteFirsts.length) return null;

  // 2. Build abstract state transition graph via BFS from all states reachable from step 0 + freshState!
  const MAX_ABS_STATES = Math.min(2400, Math.max(400, limits.maxNodes));
  const queue: string[] = [...discoveredStates.keys()];
  const stateActions = new Map<string, MdpActionSpec[]>();

  const buildAbsActions = (s: AbstractState): MdpActionSpec[] => {
    const acts: MdpActionSpec[] = [];
    const totalAff = s.tP + s.jP + s.fracP + s.tS + s.jS + s.fracS;
    const rCapP = s.rarity === 1 ? Math.min(1, rareCap.prefix) : rareCap.prefix;
    const rCapS = s.rarity === 1 ? Math.min(1, rareCap.suffix) : rareCap.suffix;
    const openP = rCapP - (s.tP + s.jP + s.fracP);
    const openS = rCapS - (s.tS + s.jS + s.fracS);
    const hasProtNow = compiled.protectedIndices.some(
      (gi) => s.hits[gi] >= compiled.groups[gi].need,
    );

    const addAct = (
      id: string,
      omens: string[],
      transitions: MdpTransition[] | null,
      estimatedWeights = false,
      missingWeightMods: string[] = [],
    ) => {
      if (!transitions || !transitions.length) return;
      if (hasProtNow && transitions.some((t) => t.loseProt)) return;
      const consumables = [id, ...omens];
      if (!isConsumableAllowed(consumables)) return;
      const costB = actionCost(r, sheet, consumables);
      // Do not pick unpriced consumables in continuation if priced ones exist? Keep costB.complete tracked!
      for (const tr of transitions) {
        if (tr.to !== "GOAL" && tr.to !== "BRICK" && !discoveredStates.has(tr.to)) {
          if (discoveredStates.size < MAX_ABS_STATES) {
            discoveredStates.set(tr.to, decodeAbs(tr.to));
            queue.push(tr.to);
          }
        }
      }
      acts.push({
        key: consumables.join("+"),
        id,
        omens,
        consumables,
        cost: costB.complete ? costB.knownCost : 1e6 + costB.knownCost,
        costBreakdown: costB,
        transitions,
        estimatedWeights,
        missingWeightMods,
      });
    };

    if (s.rarity === 0) {
      // Transmutation (Normal / Greater / Perfect)
      for (const [id, floor] of [
        [currency("CurrencyUpgradeToMagic"), 0],
        [currency("CurrencyUpgradeToMagic2"), 44],
        [currency("CurrencyUpgradeToMagic3"), 70],
      ] as const) {
        if ((startItem.ilvl ?? 0) < floor) continue;
        const res = addSingleModTransitions(
          s,
          compiled,
          rareCap,
          sideWeights,
          floor,
          undefined,
          1,
        );
        if (res) addAct(id, [], res.transitions, res.estimated, res.missingMods);
      }
      return acts;
    }

    if (s.rarity === 1) {
      // Augmentation (Normal / Greater / Perfect)
      if (openP > 0 || openS > 0) {
        for (const [id, floor] of [
          [currency("CurrencyAddModToMagic"), 0],
          [currency("CurrencyAddModToMagic2"), 44],
          [currency("CurrencyAddModToMagic3"), 70],
        ] as const) {
          if ((startItem.ilvl ?? 0) < floor) continue;
          const res = addSingleModTransitions(
            s,
            compiled,
            rareCap,
            sideWeights,
            floor,
            undefined,
            1,
          );
          if (res) addAct(id, [], res.transitions, res.estimated, res.missingMods);
        }
      }
      // Regal (Normal / Greater / Perfect)
      for (const [id, floor] of [
        [currency("CurrencyUpgradeMagicToRare"), 0],
        [currency("CurrencyUpgradeMagicToRare2"), 35],
        [currency("CurrencyUpgradeMagicToRare3"), 50],
      ] as const) {
        if ((startItem.ilvl ?? 0) < floor) continue;
        const res = addSingleModTransitions(
          s,
          compiled,
          rareCap,
          sideWeights,
          floor,
          undefined,
          2,
        );
        if (res) addAct(id, [], res.transitions, res.estimated, res.missingMods);
      }
      // Upgrade Essences (Magic -> Rare with guaranteed target mod)
      if (s.craftedUsed < rareCap.crafted) {
        for (const ess of relevantGuarantees) {
          if (!ess.upgrade) continue;
          const nextHits = [...s.hits];
          let gained = false;
          for (const gi of ess.hitsGroups) {
            if (nextHits[gi] < compiled.groups[gi].need) {
              nextHits[gi]++;
              gained = true;
            }
          }
          if (!gained) continue;
          const next: AbstractState = {
            ...s,
            rarity: 2,
            hits: nextHits,
            tP: s.tP + (ess.side === "prefix" ? 1 : 0),
            tS: s.tS + (ess.side === "suffix" ? 1 : 0),
            craftedUsed: s.craftedUsed + 1,
          };
          addAct(ess.id, [], [
            { to: isAbsGoal(next, compiled, rareCap) ? "GOAL" : encodeAbs(next), prob: 1 },
          ]);
        }
      }
      return acts;
    }

    // Rare actions:
    // 1. Exalt (Normal / Greater / Perfect) x {none, Sinistral, Dextral}
    if (openP > 0 || openS > 0) {
      const sideOpts: Array<{ omens: string[]; side?: Side }> = [{ omens: [] }];
      if (openP > 0 && openS > 0) {
        sideOpts.push({
          omens: [currency("OmenOnExaltAddPrefixes")],
          side: "prefix",
        });
        sideOpts.push({
          omens: [currency("OmenOnExaltAddSuffixes")],
          side: "suffix",
        });
      }
      for (const [id, floor] of [
        [currency("CurrencyAddModToRare"), 0],
        [currency("CurrencyAddModToRare2"), 35],
        [currency("CurrencyAddModToRare3"), 50],
      ] as const) {
        if ((startItem.ilvl ?? 0) < floor) continue;
        for (const opt of sideOpts) {
          const res = addSingleModTransitions(
            s,
            compiled,
            rareCap,
            sideWeights,
            floor,
            opt.side,
            2,
          );
          if (res)
            addAct(id, opt.omens, res.transitions, res.estimated, res.missingMods);
        }
      }
    }

    // 2. Annulment (Plain, Sinistral, Dextral, Omen of Light)
    const remP = s.tP + s.jP;
    const remS = s.tS + s.jS;
    if (remP + remS > 0) {
      const plainAnnul = removeSingleModTransitions(s, compiled, rareCap);
      addAct(currency("CurrencyRemoveMod"), [], plainAnnul);
      if (remP > 0 && remS > 0) {
        addAct(
          currency("CurrencyRemoveMod"),
          [currency("OmenOnAnnulRemovePrefixes")],
          removeSingleModTransitions(s, compiled, rareCap, "prefix"),
        );
        addAct(
          currency("CurrencyRemoveMod"),
          [currency("OmenOnAnnulRemoveSuffixes")],
          removeSingleModTransitions(s, compiled, rareCap, "suffix"),
        );
      }
      if (s.desJunkSide !== 0) {
        addAct(
          currency("CurrencyRemoveMod"),
          [currency("OmenOnAnnulRemoveAbyssMod")],
          removeSingleModTransitions(s, compiled, rareCap, undefined, true),
        );
      }
    }

    // 3. Chaos Orb (Normal / Greater / Perfect) x {none, Sinistral Erasure, Dextral Erasure}
    if (remP + remS > 0) {
      const remChoices: Array<{ omens: string[]; side?: Side }> = [{ omens: [] }];
      if (remP > 0 && remS > 0) {
        remChoices.push({
          omens: [currency("OmenOnChaosPrefix")],
          side: "prefix",
        });
        remChoices.push({
          omens: [currency("OmenOnChaosSuffix")],
          side: "suffix",
        });
      }
      for (const [id, floor] of [
        [currency("CurrencyRerollRare"), 0],
        [currency("CurrencyRerollRare2"), 35],
        [currency("CurrencyRerollRare3"), 50],
      ] as const) {
        if ((startItem.ilvl ?? 0) < floor) continue;
        for (const rc of remChoices) {
          const remT = removeSingleModTransitions(s, compiled, rareCap, rc.side);
          if (!remT) continue;
          let est = false;
          const miss = new Set<string>();
          const chained = chainTransitions(remT, (midKey) => {
            const mid =
              discoveredStates.get(midKey) ?? decodeAbs(midKey);
            const added = addSingleModTransitions(
              mid,
              compiled,
              rareCap,
              sideWeights,
              floor,
              undefined,
              2,
            );
            if (!added) return null;
            if (added.estimated) est = true;
            added.missingMods.forEach((m) => miss.add(m));
            return added.transitions;
          });
          addAct(id, rc.omens, chained, est, [...miss]);
        }
      }
    }

    // 4. Replace Essences / Alloys / Liquids (with optional Sinistral/Dextral Crystallisation)
    if (s.craftedUsed < rareCap.crafted && remP + remS > 0) {
      for (const ess of relevantGuarantees) {
        if (ess.upgrade) continue;
        if (ess.forcedFrac && s.fracP + s.fracS > 0) continue;
        const canGain = ess.hitsGroups.some(
          (gi) => s.hits[gi] < compiled.groups[gi].need,
        );
        if (!canGain) continue;
        const remChoices: Array<{ omens: string[]; side?: Side }> = [{ omens: [] }];
        if (remP > 0 && remS > 0) {
          remChoices.push({
            omens: [currency("OmenOnPerfectEssencePrefix")],
            side: "prefix",
          });
          remChoices.push({
            omens: [currency("OmenOnPerfectEssenceSuffix")],
            side: "suffix",
          });
        }
        for (const rc of remChoices) {
          const remT = removeSingleModTransitions(s, compiled, rareCap, rc.side);
          if (!remT) continue;
          const chained = chainTransitions(remT, (midKey) => {
            const mid = discoveredStates.get(midKey) ?? decodeAbs(midKey);
            const hasSpace =
              ess.side === "prefix"
                ? mid.tP + mid.jP + mid.fracP < rareCap.prefix
                : mid.tS + mid.jS + mid.fracS < rareCap.suffix;
            if (!hasSpace) return null;
            const nextHits = [...mid.hits];
            for (const gi of ess.hitsGroups) {
              if (nextHits[gi] < compiled.groups[gi].need) nextHits[gi]++;
            }
            const next: AbstractState = {
              ...mid,
              hits: nextHits,
              tP: mid.tP + (ess.side === "prefix" && !ess.forcedFrac ? 1 : 0),
              tS: mid.tS + (ess.side === "suffix" && !ess.forcedFrac ? 1 : 0),
              fracP: mid.fracP + (ess.side === "prefix" && ess.forcedFrac ? 1 : 0),
              fracS: mid.fracS + (ess.side === "suffix" && ess.forcedFrac ? 1 : 0),
              fracTargetP:
                mid.fracTargetP + (ess.side === "prefix" && ess.forcedFrac ? 1 : 0),
              fracTargetS:
                mid.fracTargetS + (ess.side === "suffix" && ess.forcedFrac ? 1 : 0),
              craftedUsed: mid.craftedUsed + 1,
              hasFracTarget: mid.hasFracTarget || ess.forcedFrac,
            };
            return [
              {
                to: isAbsGoal(next, compiled, rareCap) ? "GOAL" : encodeAbs(next),
                prob: 1,
              },
            ];
          });
          addAct(ess.id, rc.omens, chained);
        }
      }
    }

    // 5. Fracturing Orb (if Rare, no fracture yet, >= 4 fracturable affixes, and either needsFracture or has valuable target mod!)
    const fracturable = totalAff - (s.desJunkSide ? 1 : 0);
    if (
      s.fracP + s.fracS === 0 &&
      fracturable >= 4 &&
      (compiled.needsFracture || s.tP + s.tS > 0)
    ) {
      const fTrans: MdpTransition[] = [];
      const pushF = (next: AbstractState | "BRICK", p: number, brick = false) => {
        const to =
          next === "BRICK"
            ? "BRICK"
            : isAbsGoal(next, compiled, rareCap)
              ? "GOAL"
              : encodeAbs(next);
        const prev = fTrans.find((x) => x.to === to);
        if (prev) {
          prev.prob += p;
          prev.brick = prev.brick || brick;
        } else {
          fTrans.push({ to, prob: p, brick });
        }
      };
      if (s.tP > 0) {
        pushF(
          {
            ...s,
            tP: s.tP - 1,
            fracP: s.fracP + 1,
            fracTargetP: s.fracTargetP + 1,
            hasFracTarget: true,
          },
          s.tP / fracturable,
        );
      }
      if (s.tS > 0) {
        pushF(
          {
            ...s,
            tS: s.tS - 1,
            fracS: s.fracS + 1,
            fracTargetS: s.fracTargetS + 1,
            hasFracTarget: true,
          },
          s.tS / fracturable,
        );
      }
      const junkPFrac = s.jP - (s.desJunkSide === 1 ? 1 : 0);
      const junkSFrac = s.jS - (s.desJunkSide === 2 ? 1 : 0);
      if (junkPFrac > 0) {
        if (compiled.needsFracture) {
          pushF("BRICK", junkPFrac / fracturable, true);
        } else {
          pushF(
            { ...s, jP: s.jP - 1, fracP: s.fracP + 1 },
            junkPFrac / fracturable,
          );
        }
      }
      if (junkSFrac > 0) {
        if (compiled.needsFracture) {
          pushF("BRICK", junkSFrac / fracturable, true);
        } else {
          pushF(
            { ...s, jS: s.jS - 1, fracS: s.fracS + 1 },
            junkSFrac / fracturable,
          );
        }
      }
      if (fTrans.length) addAct(currency("CurrencyFractureRare"), [], fTrans);
    }

    return acts;
  };

  let qIdx = 0;
  while (qIdx < queue.length) {
    if (shouldCancel?.()) return null;
    if (Date.now() - startedAt > limits.timeoutMs * 0.75) break;
    const key = queue[qIdx++];
    if (stateActions.has(key)) continue;
    const s = discoveredStates.get(key)!;
    stateActions.set(key, buildAbsActions(s));
  }

  // 3. Solve SSP Value Iteration for:
  //    (a) Economical: min expected total cost to GOAL (with optional RESTART -> freshKey)
  //    (b) Max Chance: max probability of reaching GOAL within `H = maxDepth` steps without restarting
  //    (c) Safe: min cumulative risk of losing condition or bricking, maximizing progress among safe moves
  const stateKeys = [...discoveredStates.keys()];
  const INF = 1e12;

  // (a) Economical Value Iteration
  const V = new Map<string, number>();
  const piEcon = new Map<string, MdpActionSpec | "RESTART">();
  for (const k of stateKeys) V.set(k, INF);

  const valOf = (to: string): number => {
    if (to === "GOAL") return 0;
    if (to === "BRICK")
      return limits.allowRestart ? restartCost + (V.get(freshKey) ?? INF) : INF;
    return V.get(to) ?? INF;
  };

  // Seed finite upper bound via 1-step goal transitions, then iterate Bellman optimality!
  for (let iter = 0; iter < 160; iter++) {
    let maxDelta = 0;
    for (const k of stateKeys) {
      const acts = stateActions.get(k);
      if (!acts) continue;
      let bestVal = limits.allowRestart
        ? restartCost + (V.get(freshKey) ?? INF)
        : INF;
      let bestAct: MdpActionSpec | "RESTART" | undefined = limits.allowRestart
        ? "RESTART"
        : undefined;

      for (const a of acts) {
        let exp = a.cost;
        for (const tr of a.transitions) {
          exp += tr.prob * valOf(tr.to);
        }
        if (exp < bestVal - 1e-9) {
          bestVal = exp;
          bestAct = a;
        }
      }
      const prev = V.get(k) ?? INF;
      if (bestVal < INF * 0.5) {
        const diff = Math.abs(bestVal - prev);
        if (diff > maxDelta) maxDelta = diff;
        V.set(k, bestVal);
        if (bestAct) piEcon.set(k, bestAct);
      }
    }
    if (iter > 12 && maxDelta < 1e-4) break;
  }

  // (b) Exact finite-horizon Max-Chance DP (horizon H = limits.maxDepth - 1 for continuation after step 0)
  const H = Math.max(0, limits.maxDepth - 1);
  const P_chance: Array<Map<string, number>> = Array.from(
    { length: H + 1 },
    () => new Map(),
  );
  const piChance: Array<Map<string, MdpActionSpec>> = Array.from(
    { length: H + 1 },
    () => new Map(),
  );
  const C_chance: Array<Map<string, number>> = Array.from(
    { length: H + 1 },
    () => new Map(),
  );
  const R_chance: Array<Map<string, RiskMetrics>> = Array.from(
    { length: H + 1 },
    () => new Map(),
  );
  const S_chance: Array<Map<string, number>> = Array.from(
    { length: H + 1 },
    () => new Map(),
  );

  for (let d = 1; d <= H; d++) {
    for (const k of stateKeys) {
      const acts = stateActions.get(k);
      if (!acts?.length) continue;
      let bestP = -1;
      let bestCost = INF;
      let bestAct: MdpActionSpec | undefined;
      let bestRisk: RiskMetrics = { loseCondition: 0, loseProtected: 0, brick: 0, total: 0 };
      let bestSteps = 0;

      for (const a of acts) {
        let p = 0,
          c = a.costBreakdown.knownCost,
          lose = 0,
          loseProt = 0,
          brick = 0,
          totRisk = 0,
          steps = 1;
        for (const tr of a.transitions) {
          if (tr.to === "GOAL") {
            p += tr.prob;
          } else if (tr.to === "BRICK") {
            brick += tr.prob;
            totRisk += tr.prob;
            if (tr.loseCond) lose += tr.prob;
            if (tr.loseProt) loseProt += tr.prob;
          } else {
            p += tr.prob * (P_chance[d - 1].get(tr.to) ?? 0);
            c += tr.prob * (C_chance[d - 1].get(tr.to) ?? 0);
            steps += tr.prob * (S_chance[d - 1].get(tr.to) ?? 0);
            const subR = R_chance[d - 1].get(tr.to);
            lose += tr.prob * (tr.loseCond ? 1 : (subR?.loseCondition ?? 0));
            loseProt += tr.prob * (tr.loseProt ? 1 : (subR?.loseProtected ?? 0));
            brick += tr.prob * (tr.brick ? 1 : (subR?.brick ?? 0));
            totRisk +=
              tr.prob *
              (tr.loseCond || tr.brick ? 1 : (subR?.total ?? 0));
          }
        }
        if (p > bestP + 1e-12 || (Math.abs(p - bestP) <= 1e-12 && c < bestCost)) {
          bestP = p;
          bestCost = c;
          bestAct = a;
          bestRisk = {
            loseCondition: Math.min(1, lose),
            loseProtected: Math.min(1, loseProt),
            brick: Math.min(1, brick),
            total: Math.min(1, Math.max(totRisk, lose, brick)),
          };
          bestSteps = steps;
        }
      }
      if (bestAct && bestP >= 0) {
        P_chance[d].set(k, bestP);
        C_chance[d].set(k, bestCost);
        R_chance[d].set(k, bestRisk);
        S_chance[d].set(k, bestSteps);
        piChance[d].set(k, bestAct);
      }
    }
  }

  // (c) Safe policy DP (zero-risk continuation: only actions with zero loseCond and zero brick!)
  const P_safe: Array<Map<string, number>> = Array.from(
    { length: H + 1 },
    () => new Map(),
  );
  const C_safe: Array<Map<string, number>> = Array.from(
    { length: H + 1 },
    () => new Map(),
  );
  const S_safe: Array<Map<string, number>> = Array.from(
    { length: H + 1 },
    () => new Map(),
  );
  const piSafe: Array<Map<string, MdpActionSpec>> = Array.from(
    { length: H + 1 },
    () => new Map(),
  );

  for (let d = 1; d <= H; d++) {
    for (const k of stateKeys) {
      const acts = stateActions.get(k);
      if (!acts?.length) continue;
      let bestP = -1;
      let bestCost = INF;
      let bestSteps = 0;
      let bestAct: MdpActionSpec | undefined;

      for (const a of acts) {
        if (a.transitions.some((tr) => tr.loseCond || tr.brick)) continue;
        let p = 0,
          c = a.costBreakdown.knownCost,
          steps = 1;
        for (const tr of a.transitions) {
          if (tr.to === "GOAL") p += tr.prob;
          else if (tr.to !== "BRICK") {
            p += tr.prob * (P_safe[d - 1].get(tr.to) ?? 0);
            c += tr.prob * (C_safe[d - 1].get(tr.to) ?? 0);
            steps += tr.prob * (S_safe[d - 1].get(tr.to) ?? 0);
          }
        }
        if (p > bestP + 1e-12 || (Math.abs(p - bestP) <= 1e-12 && c < bestCost)) {
          bestP = p;
          bestCost = c;
          bestSteps = steps;
          bestAct = a;
        }
      }
      if (bestAct && bestP >= 0) {
        P_safe[d].set(k, bestP);
        C_safe[d].set(k, bestCost);
        S_safe[d].set(k, bestSteps);
        piSafe[d].set(k, bestAct);
      }
    }
  }

  // Also evaluate finite-horizon metrics under `piEcon` (for economical route reporting).
  const P_econ: Array<Map<string, number>> = Array.from(
    { length: H + 1 },
    () => new Map(),
  );
  const C_econ: Array<Map<string, number>> = Array.from(
    { length: H + 1 },
    () => new Map(),
  );
  const R_econ: Array<Map<string, RiskMetrics>> = Array.from(
    { length: H + 1 },
    () => new Map(),
  );
  const S_econ: Array<Map<string, number>> = Array.from(
    { length: H + 1 },
    () => new Map(),
  );
  const Missing_econ: Array<Map<string, Set<string>>> = Array.from(
    { length: H + 1 },
    () => new Map(),
  );

  for (let d = 1; d <= H; d++) {
    for (const k of stateKeys) {
      const pick = piEcon.get(k);
      if (!pick || pick === "RESTART") continue;
      let p = 0,
        c = pick.costBreakdown.knownCost,
        lose = 0,
        loseProt = 0,
        brick = 0,
        totRisk = 0,
        steps = 1;
      const miss = new Set(pick.costBreakdown.missingItems);
      for (const tr of pick.transitions) {
        if (tr.to === "GOAL") p += tr.prob;
        else if (tr.to === "BRICK") {
          brick += tr.prob;
          totRisk += tr.prob;
          if (tr.loseCond) lose += tr.prob;
          if (tr.loseProt) loseProt += tr.prob;
        } else {
          p += tr.prob * (P_econ[d - 1].get(tr.to) ?? 0);
          c += tr.prob * (C_econ[d - 1].get(tr.to) ?? 0);
          steps += tr.prob * (S_econ[d - 1].get(tr.to) ?? 0);
          const subR = R_econ[d - 1].get(tr.to);
          lose += tr.prob * (tr.loseCond ? 1 : (subR?.loseCondition ?? 0));
          loseProt += tr.prob * (tr.loseProt ? 1 : (subR?.loseProtected ?? 0));
          brick += tr.prob * (tr.brick ? 1 : (subR?.brick ?? 0));
          totRisk += tr.prob * (tr.loseCond || tr.brick ? 1 : (subR?.total ?? 0));
          for (const m of Missing_econ[d - 1].get(tr.to) ?? []) miss.add(m);
        }
      }
      P_econ[d].set(k, p);
      C_econ[d].set(k, c);
      R_econ[d].set(k, {
        loseCondition: Math.min(1, lose),
        loseProtected: Math.min(1, loseProt),
        brick: Math.min(1, brick),
        total: Math.min(1, Math.max(totRisk, lose, brick)),
      });
      S_econ[d].set(k, steps);
      Missing_econ[d].set(k, miss);
    }
  }

  // 4. Score every concrete first action under all 3 optimal policies (economical, max_chance, safe)!
  const plans: MdpSolvedPlan[] = [];
  const emittedKeys = new Set<string>();

  const buildTimeline = (
    first: ConcreteFirst,
    mode: "economical" | "max_chance" | "safe",
  ): StepTimelineEntry[] => {
    const line: StepTimelineEntry[] = [
      {
        step: first.victimModId
          ? `${actionLabelFn(r, first.id, first.omens)} (замена: ${plainText(r.mods[first.victimModId]?.name || first.victimModId)})`
          : actionLabelFn(r, first.id, first.omens),
        detail: describeEffectFn(r, first.id, first.omens),
        cost: first.cost.complete ? first.cost.knownCost : undefined,
        chance: first.stepChance,
      },
    ];
    // Trace the most probable non-terminal continuation path up to 3 further steps!
    let curTransitions = first.transitions;
    for (let depth = H; depth >= Math.max(1, H - 2); depth--) {
      const nonTerm = curTransitions
        .filter((t) => t.to !== "GOAL" && t.to !== "BRICK")
        .sort((a, b) => b.prob - a.prob)[0];
      if (!nonTerm) break;
      const nextAct =
        mode === "economical"
          ? piEcon.get(nonTerm.to)
          : mode === "max_chance"
            ? piChance[depth]?.get(nonTerm.to)
            : piSafe[depth]?.get(nonTerm.to);
      if (!nextAct) break;
      if (nextAct === "RESTART") {
        line.push({
          step: "Перезапуск на новой базе",
          detail: baseInfo.complete
            ? `При промахе выгоднее сменить базу (${restartCost.toFixed(1)} Ex с учётом выручки), чем дорабатывать.`
            : "При промахе выгоднее сменить базу.",
          cost: baseInfo.complete ? restartCost : undefined,
        });
        break;
      }
      line.push({
        step: actionLabelFn(r, nextAct.id, nextAct.omens),
        detail: describeEffectFn(r, nextAct.id, nextAct.omens),
        cost: nextAct.costBreakdown.complete
          ? nextAct.costBreakdown.knownCost
          : undefined,
      });
      curTransitions = nextAct.transitions;
    }
    return line;
  };

  for (const first of concreteFirsts) {
    for (const mode of ["economical", "max_chance", "safe"] as const) {
      let attemptSuccess = 0;
      let attemptCost = first.cost.knownCost;
      let expectedSteps = 1;
      let lose = 0,
        loseProt = 0,
        brick = 0,
        totRisk = 0;
      let totalValEcon = first.cost.knownCost;
      const missingItems = new Set<string>(first.cost.missingItems);
      const missingWeights = new Set<string>(first.missingWeightMods);
      let estWeights = first.estimatedWeights;

      for (const tr of first.transitions) {
        if (tr.to === "GOAL") {
          attemptSuccess += tr.prob;
        } else if (tr.to === "BRICK") {
          brick += tr.prob;
          totRisk += tr.prob;
          if (tr.loseCond) lose += tr.prob;
          if (tr.loseProt) loseProt += tr.prob;
          if (mode === "economical") totalValEcon += tr.prob * valOf("BRICK");
        } else {
          if (mode === "economical") {
            attemptSuccess += tr.prob * (P_econ[H].get(tr.to) ?? 0);
            attemptCost += tr.prob * (C_econ[H].get(tr.to) ?? 0);
            expectedSteps += tr.prob * (S_econ[H].get(tr.to) ?? 0);
            const subR = R_econ[H].get(tr.to);
            lose += tr.prob * (tr.loseCond ? 1 : (subR?.loseCondition ?? 0));
            loseProt += tr.prob * (tr.loseProt ? 1 : (subR?.loseProtected ?? 0));
            brick += tr.prob * (tr.brick ? 1 : (subR?.brick ?? 0));
            totRisk +=
              tr.prob * (tr.loseCond || tr.brick ? 1 : (subR?.total ?? 0));
            totalValEcon += tr.prob * valOf(tr.to);
            for (const m of Missing_econ[H].get(tr.to) ?? [])
              missingItems.add(m);
          } else if (mode === "max_chance") {
            attemptSuccess += tr.prob * (P_chance[H].get(tr.to) ?? 0);
            attemptCost += tr.prob * (C_chance[H].get(tr.to) ?? 0);
            expectedSteps += tr.prob * (S_chance[H].get(tr.to) ?? 0);
            const subR = R_chance[H].get(tr.to);
            lose += tr.prob * (tr.loseCond ? 1 : (subR?.loseCondition ?? 0));
            loseProt += tr.prob * (tr.loseProt ? 1 : (subR?.loseProtected ?? 0));
            brick += tr.prob * (tr.brick ? 1 : (subR?.brick ?? 0));
            totRisk +=
              tr.prob * (tr.loseCond || tr.brick ? 1 : (subR?.total ?? 0));
          } else {
            attemptSuccess += tr.prob * (P_safe[H].get(tr.to) ?? 0);
            attemptCost += tr.prob * (C_safe[H].get(tr.to) ?? 0);
            expectedSteps += tr.prob * (S_safe[H].get(tr.to) ?? 0);
            if (tr.loseCond) lose += tr.prob;
            if (tr.loseProt) loseProt += tr.prob;
            if (tr.brick) brick += tr.prob;
            if (tr.loseCond || tr.brick) totRisk += tr.prob;
          }
        }
      }

      const anyEstInGraph = [...sideWeights.values()].some((w) => w?.estimated);
      const allGraphMiss = [...sideWeights.values()].flatMap(
        (w) => w?.missingMods ?? [],
      );
      if (anyEstInGraph && first.stepChance < 1 - 1e-9) {
        estWeights = true;
        for (const m of allGraphMiss) missingWeights.add(m);
      }

      // Enforce P0-1 invariant: exact first-step brick & risk floor cannot vanish!
      const exactBrick = first.stepExact ? first.stepRisk.brick : 0;
      const exactLose = first.stepExact ? first.stepRisk.loseCondition : 0;
      const exactProt = first.stepExact ? (first.stepRisk.loseProtected ?? 0) : 0;
      const finalBrick = Math.min(1, Math.max(brick, exactBrick));
      const finalLose = Math.min(1, Math.max(lose, exactLose));
      const finalProt = Math.min(1, Math.max(loseProt, exactProt));
      const finalRisk: RiskMetrics = {
        loseCondition: finalLose,
        loseProtected: finalProt,
        brick: finalBrick,
        total: Math.min(
          1,
          Math.max(totRisk, finalBrick, finalLose, first.stepRisk.total),
        ),
      };

      const restartNeeded = attemptSuccess < 1 - 1e-9 && limits.allowRestart;
      if (restartNeeded && !baseInfo.complete) {
        for (const m of baseInfo.missingItems) missingItems.add(m);
      }

      let expectedTotalCost: number | null = null;
      if (attemptSuccess >= 1 - 1e-9) {
        expectedTotalCost = attemptCost;
      } else if (limits.allowRestart) {
        if (mode === "economical" && totalValEcon < INF * 0.1) {
          // True SSP MDP expected cost to reach GOAL!
          expectedTotalCost = Math.max(attemptCost, totalValEcon);
        } else if (attemptSuccess > 1e-12) {
          expectedTotalCost = expectedRepeatCost({
            baseCost: baseInfo.complete ? baseInfo.knownCost : 0,
            attemptCost,
            missSalvage,
            successRate: attemptSuccess,
            firstOwned: true,
          });
        }
      } else {
        // Non-restartable with p < 1 -> never fabricate total cost to goal!
        expectedTotalCost = null;
      }

      // Skip zero-progress dead plans (unless it's the only option for fracture/prep).
      if (
        attemptSuccess <= 1e-12 &&
        first.stepProgress <= 0 &&
        expectedTotalCost === null
      ) {
        continue;
      }

      // Deduplicate identical (firstAction + metrics) plans across modes.
      const dedupKey = `${first.key}|${attemptSuccess.toFixed(6)}|${(expectedTotalCost ?? -1).toFixed(2)}|${finalRisk.total.toFixed(4)}`;
      if (emittedKeys.has(dedupKey)) continue;
      emittedKeys.add(dedupKey);

      let budgetSummary: MdpSolvedPlan["budget"];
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
        budgetSummary = {
          budget: limits.budget,
          attempts: closed.attempts,
          budgetSuccess: closed.budgetSuccess,
          exhaustionChance: closed.exhaustionChance,
          successfulMeanCost: expectedTotalCost,
          successfulP50Cost: expectedTotalCost,
        };
      }

      // Map concrete branches with exact optimal continuation label!
      const branches = first.concreteBranches.map((br) => {
        if (br.toKey === "GOAL") {
          return {
            condition: br.condition,
            probability: br.probability,
            nextAction: "Остановиться",
            expectedEffect: "Обязательные условия выполнены без дальнейших шагов.",
          };
        }
        if (br.toKey === "BRICK") {
          return {
            condition: br.condition,
            probability: br.probability,
            nextAction: limits.allowRestart
              ? "Остановиться / продать или заменить базу"
              : "Остановиться и пересмотреть цель",
            expectedEffect: limits.allowRestart
              ? baseInfo.complete
                ? `Завершить ветвь: замена базы стоит ${baseInfo.knownCost} Ex.`
                : "Завершить ветвь и оценить продажу / новую заготовку."
              : "Из этого состояния цель недостижима.",
            riskNote: br.riskNote,
          };
        }
        const nextPolicy =
          mode === "economical"
            ? piEcon.get(br.toKey)
            : mode === "max_chance"
              ? piChance[H]?.get(br.toKey)
              : piSafe[H]?.get(br.toKey);
        if (nextPolicy === "RESTART") {
          return {
            condition: br.condition,
            probability: br.probability,
            nextAction: "Заменить базу (дешевле продолжения)",
            expectedEffect: baseInfo.complete
              ? `Оптимально по цене начать на новой базе (${restartCost.toFixed(1)} Ex с учётом выручки).`
              : "Оптимально начать на новой базе.",
            riskNote: br.riskNote,
          };
        }
        if (nextPolicy) {
          return {
            condition: br.condition,
            probability: br.probability,
            nextAction: actionLabelFn(r, nextPolicy.id, nextPolicy.omens),
            actionId: nextPolicy.id,
            omens: nextPolicy.omens,
            expectedEffect: describeEffectFn(r, nextPolicy.id, nextPolicy.omens),
            riskNote: br.riskNote,
          };
        }
        return {
          condition: br.condition,
          probability: br.probability,
          nextAction: limits.allowRestart
            ? "Пересчитать по результату / заменить базу"
            : "Пересчитать по фактическому результату",
          expectedEffect:
            "После шага обновите предмет для пересчёта оптимального продолжения.",
          riskNote: br.riskNote,
        };
      });

      plans.push({
        id: `${first.key}::mdp_${mode}`,
        firstAction: {
          id: first.id,
          omens: first.omens,
          consumables: first.consumables,
          victimModId: first.victimModId,
          cost: first.cost,
          stepChance: first.stepChance,
          stepProgress: first.stepProgress,
          stepRisk: first.stepRisk,
          stepSource: first.stepSource,
          victims: first.victims,
        },
        mode,
        attemptSuccess: Math.min(1, Math.max(0, attemptSuccess)),
        expectedTotalCost,
        attemptCost,
        expectedSteps,
        risk: finalRisk,
        ...(first.stepExact && first.stepRisk.brick > 0
          ? { exactFirstStepBrick: first.stepRisk.brick }
          : {}),
        completePricing: missingItems.size === 0,
        missingItems: [...missingItems],
        estimatedWeights: estWeights,
        missingWeightMods: [...missingWeights],
        weightBounds: first.weightBounds,
        timeline: buildTimeline(first, mode),
        branches,
        exploredStates: discoveredStates.size,
        ...(budgetSummary ? { budget: budgetSummary } : {}),
      });
    }
  }

  return plans.length
    ? { plans, exploredStates: discoveredStates.size }
    : null;
}

function decodeAbs(key: string): AbstractState {
  const parts = key.split("|");
  const rarity = Number(parts[0]) as 0 | 1 | 2;
  const hits = parts[1].split(",").map(Number);
  const [tP, tS, jP, jS] = parts[2].split(",").map(Number);
  const [fracP, fracS, fracTargetP, fracTargetS] = parts[3]
    .split(",")
    .map(Number);
  const craftedUsed = Number(parts[4]);
  const desJunkSide = Number(parts[5]) as 0 | 1 | 2;
  const hasFracTarget = parts[6] === "1";
  return {
    rarity,
    hits,
    tP,
    tS,
    jP,
    jS,
    fracP,
    fracS,
    fracTargetP,
    fracTargetS,
    craftedUsed,
    desJunkSide,
    hasFracTarget,
  };
}

function summarizeFirstTransitions(
  transitions: MdpTransition[],
  states: Map<string, AbstractState>,
  startAbs: AbstractState,
): Array<{
  condition: string;
  probability: number;
  toKey: string;
  riskNote?: string;
}> {
  const startHits = startAbs.hits.reduce((a, b) => a + b, 0);
  const buckets = new Map<
    string,
    { condition: string; probability: number; toKey: string; bestP: number; riskNote?: string }
  >();

  for (const tr of transitions) {
    if (tr.prob <= 1e-9) continue;
    let bKey: string, condition: string, riskNote: string | undefined;
    if (tr.to === "GOAL") {
      bKey = "GOAL";
      condition = "Цель достигнута сразу";
    } else if (tr.to === "BRICK") {
      bKey = "BRICK";
      condition =
        "Цель навсегда заблокирована (конфликт закрепления или состояния)";
      riskNote =
        "Исправить второй сферой или отменой нельзя — смените заготовку или цель.";
    } else if (tr.loseCond) {
      bKey = "LOST";
      condition = "Потеряно уже выполненное условие";
      riskNote = "Потребуется восстановление или новая заготовка.";
    } else {
      const st = states.get(tr.to);
      const hits = st ? st.hits.reduce((a, b) => a + b, 0) : startHits;
      if (st && st.fracTargetP + st.fracTargetS > startAbs.fracTargetP + startAbs.fracTargetS) {
        bKey = "FRAC_TARGET";
        condition = "Закреплено целевое свойство (защищено от дальнейших замен)";
      } else if (st && st.fracP + st.fracS > startAbs.fracP + startAbs.fracS) {
        bKey = "FRAC_OTHER";
        condition = "Закреплён другой мод (цель ещё достижима на оставшихся местах)";
      } else if (hits > startHits) {
        bKey = "PROGRESS";
        condition = "Выпало целевое свойство (прогресс к цели)";
      } else {
        bKey = "MISS";
        condition = "Промах (цель ещё достижима)";
      }
    }
    const prev = buckets.get(bKey);
    if (prev) {
      prev.probability += tr.prob;
      if (tr.prob > prev.bestP) {
        prev.bestP = tr.prob;
        prev.toKey = tr.to;
      }
    } else {
      buckets.set(bKey, {
        condition,
        probability: tr.prob,
        toKey: tr.to,
        bestP: tr.prob,
        riskNote,
      });
    }
  }
  return [...buckets.values()]
    .sort((a, b) => b.probability - a.probability)
    .map(({ condition, probability, toKey, riskNote }) => ({
      condition,
      probability,
      toKey,
      riskNote,
    }));
}
