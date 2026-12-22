import {
  action,
  actionFamily,
  actionValidated,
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
  type Leaf,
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
  reqLevel?: number;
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
  minReqLevel: number;
  fluxOrbId?: string;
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
  allTargetMods: Map<
    string,
    {
      groupIndices: number[];
      side: Side;
      passFrac: number;
      familyKey: string;
      viaOnly?: boolean;
    }
  >;
  allTargetGroups: Set<string>;
  fluxConvertibleMods: Map<string, { groupIndex: number; passFrac: number }>;
  openNeed: { prefix: number; suffix: number };
  needsFracture: boolean;
  fracGroupIndex: number;
  fracSide?: Side;
  protectedIndices: number[];
  wantedResGroups: Set<string>;
  whittleCut: number;
  startMetMask: number;
};

const RES_FIELD_TO_GROUP: Record<string, string> = {
  fire: "FireResistance",
  cold: "ColdResistance",
  lightning: "LightningResistance",
  chaos: "ChaosResistance",
};

const FLUX_BY_TARGET_RES: Record<
  string,
  { orbId: string; sourceGroups: string[]; toChaos?: boolean }
> = {
  FireResistance: {
    orbId: currency("CurrencyArcaneFluxFire"),
    sourceGroups: ["ColdResistance", "LightningResistance"],
  },
  ColdResistance: {
    orbId: currency("CurrencyArcaneFluxCold"),
    sourceGroups: ["FireResistance", "LightningResistance"],
  },
  LightningResistance: {
    orbId: currency("CurrencyArcaneFluxLightning"),
    sourceGroups: ["FireResistance", "ColdResistance"],
  },
  ChaosResistance: {
    orbId: currency("CurrencyArcaneFluxChaos"),
    sourceGroups: ["FireResistance", "ColdResistance", "LightningResistance"],
    toChaos: true,
  },
};

function mapFluxTargetMod(
  r: Rules,
  sourceModId: string,
  targetGroup: string,
  sourceGroups: string[],
  toChaos?: boolean,
): string | undefined {
  const srcMod = r.mods[sourceModId];
  if (!srcMod || srcMod.stats.length !== 1) return undefined;
  const targetTiers = r.b.normal
    .filter((t) => t.groups.includes(targetGroup) && t.stats.length === 1)
    .sort((a, b) => a.stats[0].min - b.stats[0].min);
  if (!targetTiers.length) return undefined;
  if (!toChaos) {
    return targetTiers.find(
      (t) =>
        t.stats[0].min === srcMod.stats[0].min &&
        t.stats[0].max === srcMod.stats[0].max,
    )?.modId;
  }
  const srcGroup = sourceGroups.find((g) => srcMod.groups.includes(g));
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

function compileGoal(
  r: Rules,
  item: ItemState,
  goal: Objective,
  isAllowedFn?: (id: string) => boolean,
): CompiledGoal {
  const groups: GroupSpec[] = [];
  const allTargetMods = new Map<
    string,
    {
      groupIndices: number[];
      side: Side;
      passFrac: number;
      familyKey: string;
      viaOnly?: boolean;
    }
  >();
  const allTargetGroups = new Set<string>();
  const openNeed = { prefix: 0, suffix: 0 };
  const wantedResGroups = new Set<string>();
  let needsFracture = false;
  const protectedIndices: number[] = [];
  const startProg = goalProgress(r, item, goal);
  let startMetMask = 0;

  let reqIdx = 0;
  for (const g of goal) {
    if (g.priority !== "required") continue;
    const idx = reqIdx++;
    if (startProg?.metGroups[idx]) startMetMask |= 1 << idx;
    if (g.protect) protectedIndices.push(idx);
    const famMap = new Map<
      string,
      {
        key: string;
        side: Side;
        modPass: Map<string, number>;
        groups: Set<string>;
        viaOnly?: boolean;
      }
    >();
    let requiresFracture = false;
    let openSlot: { side: Side; min: number } | undefined;
    let minReqLevel = Infinity;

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
          if (m.required_level > (item.ilvl ?? 100)) continue;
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
          if (m.required_level < minReqLevel) minReqLevel = m.required_level;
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
        !c.via && c.better && tier?.tierByLevel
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
      const fKey =
        "mod:" +
        m0.type +
        (c.fractured ? ":frac" : "") +
        (c.via ? ":via:" + c.via : "");
      const entry = famMap.get(fKey) ?? {
        key: fKey,
        side,
        modPass: new Map<string, number>(),
        groups: new Set<string>(m0.groups),
        viaOnly: !!c.via,
      };
      for (const id of ids) {
        const pass = modPassFraction(r, id, c.modId, c.minimum);
        if (pass <= 0) continue;
        entry.modPass.set(id, Math.max(entry.modPass.get(id) ?? 0, pass));
        const modObj = r.mods[id];
        if (modObj) {
          if (modObj.required_level < minReqLevel)
            minReqLevel = modObj.required_level;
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
          if (!fam.viaOnly) prev.viaOnly = false;
        } else {
          allTargetMods.set(modId, {
            groupIndices: [idx],
            side: fam.side,
            passFrac,
            familyKey: fam.key,
            viaOnly: fam.viaOnly,
          });
        }
      }
    }

    groups.push({
      index: idx,
      need: g.count,
      protect: !!g.protect,
      requiresFracture,
      minReqLevel: Number.isFinite(minReqLevel) ? minReqLevel : 0,
      openSlot,
      families: families.map(({ key, side, modPass, groups }) => ({
        key,
        side,
        modPass,
        groups,
      })),
    });
  }

  // Detect single-resistance groups eligible for Flux conversion (Fire/Cold/Lightning/Void Flux)
  // when sibling source resistance groups are not separately needed by any goal group.
  const fluxConvertibleMods = new Map<
    string,
    { groupIndex: number; passFrac: number }
  >();
  for (const g of groups) {
    if (g.openSlot || g.requiresFracture || g.need !== 1 || g.families.length !== 1)
      continue;
    const fam = g.families[0];
    if (fam.side !== "suffix" || fam.groups.size !== 1) continue;
    const resGroup = [...fam.groups][0];
    const spec = FLUX_BY_TARGET_RES[resGroup];
    if (!spec) continue;
    if (isAllowedFn && !isAllowedFn(spec.orbId)) continue;
    // Only use sibling Flux conversion when none of the source resistance groups is also required.
    if (spec.sourceGroups.some((sg) => wantedResGroups.has(sg))) continue;
    g.fluxOrbId = spec.orbId;
    for (const row of r.b.normal) {
      if (row.side !== "suffix" || allTargetMods.has(row.modId)) continue;
      const m = r.mods[row.modId];
      if (!m || m.required_level > (item.ilvl ?? 100)) continue;
      if (!m.groups.some((gr) => spec.sourceGroups.includes(gr))) continue;
      const mapped = mapFluxTargetMod(
        r,
        row.modId,
        resGroup,
        spec.sourceGroups,
        spec.toChaos,
      );
      const passFrac = mapped ? (fam.modPass.get(mapped) ?? 0) : 0;
      if (passFrac > 0 && !fluxConvertibleMods.has(row.modId)) {
        fluxConvertibleMods.set(row.modId, {
          groupIndex: g.index,
          passFrac,
        });
      }
    }
  }

  // Whittling cutoff: prefer high-end tier floor (>= 55) so Perfect Chaos/Exalt misses (50..cut-1)
  // are recognized as safely whittleable whenever all held unfractured targets satisfy minReqLevel >= whittleCut.
  const highReqLevels = groups
    .filter((g) => !g.openSlot && g.minReqLevel >= 55)
    .map((g) => g.minReqLevel);
  const anyReqLevels = groups
    .filter((g) => !g.openSlot && g.minReqLevel > 1)
    .map((g) => g.minReqLevel);
  const whittleAllowed =
    !isAllowedFn || isAllowedFn(currency("OmenOnChaosLowestLevelMod"));
  const whittleCut = !whittleAllowed
    ? 0
    : highReqLevels.length
      ? Math.min(...highReqLevels)
      : anyReqLevels.length
        ? Math.min(...anyReqLevels)
        : 0;

  const fracGroup = groups.find((g) => g.requiresFracture);
  return {
    groups,
    allTargetMods,
    allTargetGroups,
    fluxConvertibleMods,
    openNeed,
    needsFracture,
    fracGroupIndex: fracGroup ? fracGroup.index : -1,
    fracSide: fracGroup?.families[0]?.side,
    protectedIndices,
    wantedResGroups,
    whittleCut,
    startMetMask,
  };
}

// Abstract state representation for SSP MDP.
// Captures rarity, per-group hit counts, per-group fracture immunity mask, target & junk P/S counts,
// compact 2-bit Whittling low-level junk availability mask, fracture & crafted state, bad desecration,
// and Flux-convertible sibling resistance availability.
type AbstractState = {
  rarity: 0 | 1 | 2; // 0=Normal, 1=Magic, 2=Rare
  hits: number[]; // hits[g] in 0..groups[g].need
  fracMask: number; // bit g is 1 iff group g holds a permanently fractured hit
  tP: number; // removable target prefixes
  tS: number; // removable target suffixes
  jP: number; // removable junk prefixes
  jS: number; // removable junk suffixes
  whittleMask: number; // bit 0: has low-level junk prefix (< whittleCut); bit 1: has low-level junk suffix (< whittleCut)
  fracP: number; // fractured prefixes (total)
  fracS: number; // fractured suffixes (total)
  fracTargetP: number; // fractured target prefixes
  fracTargetS: number; // fractured target suffixes
  craftedUsed: number; // 0..cap.crafted
  desJunkSide: 0 | 1 | 2; // 0=none, 1=prefix, 2=suffix
  hasFracTarget: boolean; // whether fractured target requirement is satisfied
  fluxMask: number; // bit g is 1 iff a Flux-convertible sibling resistance is in removable junk suffixes
};

function encodeAbs(s: AbstractState): string {
  return `${s.rarity}|${s.hits.join(",")}|${s.fracMask}|${s.tP},${s.tS},${s.jP},${s.jS},${s.whittleMask}|${s.fracP},${s.fracS},${s.fracTargetP},${s.fracTargetS}|${s.craftedUsed}|${s.desJunkSide}|${s.hasFracTarget ? 1 : 0}|${s.fluxMask}`;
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
  let fracMask = 0,
    tP = 0,
    tS = 0,
    jP = 0,
    jS = 0,
    whittleMask = 0,
    fracP = 0,
    fracS = 0,
    fracTargetP = 0,
    fracTargetS = 0,
    craftedUsed = 0,
    fluxMask = 0;
  let desJunkSide: 0 | 1 | 2 = 0;
  let hasFracTarget = false;

  for (const a of item.affixes) {
    const m = r.mods[a.modId];
    if (!m) continue;
    const isP = m.generation_type === "prefix";
    if (a.crafted || a.via) craftedUsed++;

    let isTarget = false;
    const info = compiled.allTargetMods.get(a.modId);
    if (info && (!info.viaOnly || !!a.via)) {
      // Check if actual roll values satisfy at least one group's condition.
      for (const gi of info.groupIndices) {
        const gSpec = compiled.groups[gi];
        const fam = gSpec.families.find((f) => f.modPass.has(a.modId));
        if (fam) {
          const hit = !a.values || checkConcreteModMatch(r, goal, gi, a);
          if (hit) {
            isTarget = true;
            if (!hitFamilyKeysPerGroup[gi].has(fam.key)) {
              hitFamilyKeysPerGroup[gi].add(fam.key);
              hits[gi] = Math.min(gSpec.need, hits[gi] + 1);
            }
            if (a.fractured) {
              fracMask |= 1 << gi;
              if (gSpec.requiresFracture) hasFracTarget = true;
            }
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
      const isLow =
        compiled.whittleCut > 0 && m.required_level < compiled.whittleCut;
      if (isP) {
        jP++;
        if (isLow) whittleMask |= 1;
      } else {
        jS++;
        if (isLow) whittleMask |= 2;
        const fluxInfo = compiled.fluxConvertibleMods.get(a.modId);
        if (fluxInfo) {
          fluxMask |= 1 << fluxInfo.groupIndex;
        }
      }
      if (a.desecrated || r.desecrated.has(a.modId)) {
        desJunkSide = isP ? 1 : 2;
      }
    }
  }
  // Clear fluxMask bits for groups already satisfied directly.
  for (const g of compiled.groups) {
    if (hits[g.index] >= g.need) fluxMask &= ~(1 << g.index);
  }

  return {
    rarity,
    hits,
    fracMask,
    tP,
    tS,
    jP,
    jS,
    whittleMask,
    fracP,
    fracS,
    fracTargetP,
    fracTargetS,
    craftedUsed,
    desJunkSide,
    hasFracTarget,
    fluxMask,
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

    results.push({
      modId,
      label,
      side,
      reqLevel: m.required_level,
      chance,
      verdict,
    });
  }

  return results;
}

// Precomputed pool weights for a given item ilvl and currency minimum floor,
// including full mod-family weights for exact size-biased family-blocking renormalization,
// low- vs high-level junk split for Omen of Whittling, and sibling Flux-conversion weights.
type SideWeights = {
  total: number;
  byGroupHit: number[]; // effective hitting weight for each unmet group on this side
  byGroupFamilyWeight: number[]; // total family weight (across all tiers >= floor) blocked once group g is held
  byGroupFluxHit: number[]; // weight of Flux-convertible sibling resistance mods for group g
  lowJunkWeight: number; // junk mod weight strictly below compiled.whittleCut
  highJunkWeight: number; // junk mod weight >= compiled.whittleCut
  avgJunkFamilyWeight: number; // size-biased expected blocked family weight E[W_f] = sum(W_f^2) / sum(W_f)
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
  let lowJunkWeight = 0;
  let highJunkWeight = 0;
  const byGroupHit = compiled.groups.map(() => 0);
  const byGroupFamilyWeight = compiled.groups.map(() => 0);
  const byGroupFluxHit = compiled.groups.map(() => 0);
  const junkFamilyWeights = new Map<string, number>();

  for (const id of ids) {
    const rawW = weightOf(r, id);
    const w = rawW && rawW > 0 ? rawW : range.mid;
    total += w;
    const m = r.mods[id];
    const isLow =
      compiled.whittleCut > 0 && (m?.required_level ?? 0) < compiled.whittleCut;

    let hitShareForMod = 0;
    let belongsToTargetFamily = false;

    for (const g of compiled.groups) {
      if (g.openSlot) continue;
      let inGroupFam = false;
      for (const fam of g.families) {
        if (fam.side !== side) continue;
        if (m?.groups.some((grp) => fam.groups.has(grp))) {
          inGroupFam = true;
        }
        const pass = fam.modPass.get(id);
        if (pass && pass > 0 && !compiled.allTargetMods.get(id)?.viaOnly) {
          byGroupHit[g.index] += w * pass;
          hitShareForMod = Math.max(hitShareForMod, pass);
        }
      }
      if (inGroupFam) {
        byGroupFamilyWeight[g.index] += w;
        belongsToTargetFamily = true;
      }
    }

    const fluxInfo =
      side === "suffix" ? compiled.fluxConvertibleMods.get(id) : undefined;
    if (fluxInfo) {
      byGroupFluxHit[fluxInfo.groupIndex] += w * fluxInfo.passFrac;
    }

    const junkW = w * Math.max(0, 1 - hitShareForMod);
    if (junkW > 0) {
      if (isLow) lowJunkWeight += junkW;
      else highJunkWeight += junkW;
    }
    if (!belongsToTargetFamily && m) {
      const famKey = m.groups[0] ?? m.type;
      junkFamilyWeights.set(famKey, (junkFamilyWeights.get(famKey) ?? 0) + w);
    }
  }
  if (total <= 0) return null;

  let junkSum = 0;
  let junkSqSum = 0;
  for (const wf of junkFamilyWeights.values()) {
    junkSum += wf;
    junkSqSum += wf * wf;
  }
  const avgJunkFamilyWeight = junkSum > 0 ? junkSqSum / junkSum : total * 0.06;

  return {
    total,
    byGroupHit,
    byGroupFamilyWeight,
    byGroupFluxHit,
    lowJunkWeight,
    highJunkWeight,
    avgJunkFamilyWeight,
    estimated: dist.estimated,
    missingMods: dist.missingMods,
  };
}

export type MdpTransition = {
  to: string; // encoded AbstractState | "GOAL" | "BRICK" | "RESTART"
  prob: number;
  loseCond?: boolean;
  loseAnyTarget?: boolean;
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

function availSideWeight(
  s: AbstractState,
  compiled: CompiledGoal,
  side: Side,
  sw: SideWeights,
): number {
  const isP = side === "prefix";
  let blockedTargetW = 0;
  for (const g of compiled.groups) {
    if (g.openSlot || s.hits[g.index] <= 0) continue;
    const famsOnSide = g.families.filter((f) => f.side === side).length;
    if (famsOnSide <= 0) continue;
    const heldShare = Math.min(1, s.hits[g.index] / famsOnSide);
    blockedTargetW += sw.byGroupFamilyWeight[g.index] * heldShare;
  }
  const junkOcc = isP
    ? s.jP + Math.max(0, s.fracP - s.fracTargetP)
    : s.jS + Math.max(0, s.fracS - s.fracTargetS);
  const rawRem = sw.total - blockedTargetW - junkOcc * sw.avgJunkFamilyWeight;
  return Math.max(sw.total * 0.15, rawRem);
}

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

  const availP = wp ? availSideWeight(s, compiled, "prefix", wp) : 0;
  const availS = ws ? availSideWeight(s, compiled, "suffix", ws) : 0;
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

  const applySide = (
    side: Side,
    sw: SideWeights,
    availW: number,
    sideShare: number,
  ) => {
    const isP = side === "prefix";
    const groupHits: Array<{ gi: number; w: number }> = [];
    const fluxHits: Array<{ gi: number; w: number }> = [];
    let rawHitSum = 0;

    for (const g of compiled.groups) {
      if (g.openSlot) continue;
      if (s.hits[g.index] >= g.need) continue;
      const rawHitW = sw.byGroupHit[g.index];
      if (rawHitW > 0) {
        const totalFamsOnSide = g.families.filter((f) => f.side === side).length;
        if (totalFamsOnSide > 0) {
          const remainingFrac = Math.max(
            0,
            (totalFamsOnSide - s.hits[g.index]) / totalFamsOnSide,
          );
          const effW = rawHitW * remainingFrac;
          if (effW > 0) {
            groupHits.push({ gi: g.index, w: effW });
            rawHitSum += effW;
          }
        }
      }
      if (!isP && g.fluxOrbId && (s.fluxMask & (1 << g.index)) === 0) {
        const fW = sw.byGroupFluxHit[g.index];
        if (fW > 0) {
          fluxHits.push({ gi: g.index, w: fW });
          rawHitSum += fW;
        }
      }
    }

    const denom = Math.max(availW, rawHitSum * 1.02);
    const junkTotalW = sw.lowJunkWeight + sw.highJunkWeight;
    const lowShare =
      compiled.whittleCut > 0 && junkTotalW > 0
        ? sw.lowJunkWeight / junkTotalW
        : 0;
    let usedShare = 0;

    for (const { gi, w } of groupHits) {
      const pHit = sideShare * (w / denom);
      if (pHit <= 1e-12) continue;
      usedShare += pHit;
      const nextHits = [...s.hits];
      nextHits[gi] = Math.min(compiled.groups[gi].need, nextHits[gi] + 1);
      const next: AbstractState = {
        ...s,
        rarity,
        hits: nextHits,
        tP: s.tP + (isP ? 1 : 0),
        tS: s.tS + (isP ? 0 : 1),
        fluxMask: s.fluxMask & ~(1 << gi),
      };
      addT(next, pHit);
    }

    for (const { gi, w } of fluxHits) {
      const pFlux = sideShare * (w / denom);
      if (pFlux <= 1e-12) continue;
      usedShare += pFlux;
      const isFluxLow =
        compiled.whittleCut > 0 &&
        compiled.groups[gi].minReqLevel < compiled.whittleCut;
      const next: AbstractState = {
        ...s,
        rarity,
        jS: s.jS + 1,
        whittleMask: isFluxLow ? s.whittleMask | 2 : s.whittleMask,
        fluxMask: s.fluxMask | (1 << gi),
      };
      addT(next, pFlux);
    }

    const pJunk = Math.max(0, sideShare - usedShare);
    if (pJunk > 1e-12) {
      const bit = isP ? 1 : 2;
      const pLow = pJunk * lowShare;
      const pHigh = pJunk - pLow;
      if (pLow > 1e-12) {
        addT(
          {
            ...s,
            rarity,
            jP: s.jP + (isP ? 1 : 0),
            jS: s.jS + (isP ? 0 : 1),
            whittleMask: s.whittleMask | bit,
          },
          pLow,
        );
      }
      if (pHigh > 1e-12) {
        addT(
          {
            ...s,
            rarity,
            jP: s.jP + (isP ? 1 : 0),
            jS: s.jS + (isP ? 0 : 1),
          },
          pHigh,
        );
      }
    }
  };

  if (wp && availP > 0) applySide("prefix", wp, availP, availP / totalW);
  if (ws && availS > 0) applySide("suffix", ws, availS, availS / totalW);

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
        prev.loseAnyTarget = prev.loseAnyTarget || t1.loseAnyTarget;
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
        prev.loseAnyTarget =
          prev.loseAnyTarget || t1.loseAnyTarget || t2.loseAnyTarget;
        prev.loseProt = prev.loseProt || t1.loseProt || t2.loseProt;
        prev.brick = prev.brick || t1.brick || t2.brick;
      } else {
        acc.set(t2.to, {
          to: t2.to,
          prob: p,
          loseCond: t1.loseCond || t2.loseCond,
          loseAnyTarget: t1.loseAnyTarget || t2.loseAnyTarget,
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
    const nextJP = isP ? Math.max(0, s.jP - 1) : s.jP;
    const nextJS = isP ? s.jS : Math.max(0, s.jS - 1);
    let nextW = s.whittleMask;
    if (nextJP === 0) nextW &= ~1;
    if (nextJS === 0) nextW &= ~2;
    const next: AbstractState = {
      ...s,
      jP: nextJP,
      jS: nextJS,
      whittleMask: nextW,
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
    loseAnyTarget = false,
  ) => {
    if (prob <= 1e-12) return;
    const to = isAbsGoal(next, compiled, cap) ? "GOAL" : encodeAbs(next);
    const prev = out.find((x) => x.to === to);
    if (prev) {
      prev.prob += prob;
      prev.loseCond = prev.loseCond || loseCond;
      prev.loseAnyTarget = prev.loseAnyTarget || loseAnyTarget;
      prev.loseProt = prev.loseProt || loseProt;
    } else {
      out.push({ to, prob, loseCond, loseAnyTarget, loseProt });
    }
  };

  if (candJP > 0) {
    const desClear = s.desJunkSide === 1 && s.jP === 1 ? 0 : s.desJunkSide;
    const pJP = candJP / totalRem;
    const nextJP = s.jP - 1;
    if ((s.whittleMask & 1) === 0 || nextJP === 0) {
      push(
        {
          ...s,
          jP: nextJP,
          whittleMask: nextJP === 0 ? s.whittleMask & ~1 : s.whittleMask,
          desJunkSide: desClear,
        },
        pJP,
        false,
        false,
      );
    } else {
      const pClearW = 1 / s.jP;
      push(
        {
          ...s,
          jP: nextJP,
          whittleMask: s.whittleMask & ~1,
          desJunkSide: desClear,
        },
        pJP * pClearW,
        false,
        false,
      );
      push(
        { ...s, jP: nextJP, desJunkSide: desClear },
        pJP * (1 - pClearW),
        false,
        false,
      );
    }
  }
  if (candJS > 0) {
    const desClear = s.desJunkSide === 2 && s.jS === 1 ? 0 : s.desJunkSide;
    const pJS = candJS / totalRem;
    const nextJS = s.jS - 1;
    const clearAuxProb = s.jS <= 1 ? 1 : 1 / s.jS;
    if (s.fluxMask === 0 && (s.whittleMask & 2) === 0) {
      push({ ...s, jS: nextJS, desJunkSide: desClear }, pJS, false, false);
    } else if (nextJS === 0) {
      push(
        {
          ...s,
          jS: 0,
          whittleMask: s.whittleMask & ~2,
          fluxMask: 0,
          desJunkSide: desClear,
        },
        pJS,
        false,
        false,
      );
    } else {
      push(
        {
          ...s,
          jS: nextJS,
          whittleMask: s.whittleMask & ~2,
          fluxMask: 0,
          desJunkSide: desClear,
        },
        pJS * clearAuxProb,
        false,
        false,
      );
      push(
        { ...s, jS: nextJS, desJunkSide: desClear },
        pJS * (1 - clearAuxProb),
        false,
        false,
      );
    }
  }
  if (candTP > 0) {
    // Fractured group hits (`(s.fracMask >> g.index) & 1`) are permanently immune to removal!
    const remGroupsP = compiled.groups.filter(
      (g) =>
        !g.openSlot &&
        s.hits[g.index] > ((s.fracMask >> g.index) & 1) &&
        !(g.requiresFracture && s.hasFracTarget) &&
        g.families.some((f) => f.side === "prefix"),
    );
    if (remGroupsP.length > 0) {
      const share = candTP / totalRem / remGroupsP.length;
      for (const g of remGroupsP) {
        const nextHits = [...s.hits];
        const lostProt = g.protect && nextHits[g.index] >= g.need;
        nextHits[g.index] = Math.max(
          (s.fracMask >> g.index) & 1,
          nextHits[g.index] - 1,
        );
        const lostStartCond =
          (compiled.startMetMask & (1 << g.index)) !== 0 &&
          nextHits[g.index] < g.need;
        push(
          { ...s, tP: s.tP - 1, hits: nextHits },
          share,
          lostStartCond,
          lostProt,
          true,
        );
      }
    } else {
      push({ ...s, tP: s.tP - 1 }, candTP / totalRem, false, false, true);
    }
  }
  if (candTS > 0) {
    const remGroupsS = compiled.groups.filter(
      (g) =>
        !g.openSlot &&
        s.hits[g.index] > ((s.fracMask >> g.index) & 1) &&
        !(g.requiresFracture && s.hasFracTarget) &&
        g.families.some((f) => f.side === "suffix"),
    );
    if (remGroupsS.length > 0) {
      const share = candTS / totalRem / remGroupsS.length;
      for (const g of remGroupsS) {
        const nextHits = [...s.hits];
        const lostProt = g.protect && nextHits[g.index] >= g.need;
        nextHits[g.index] = Math.max(
          (s.fracMask >> g.index) & 1,
          nextHits[g.index] - 1,
        );
        const lostStartCond =
          (compiled.startMetMask & (1 << g.index)) !== 0 &&
          nextHits[g.index] < g.need;
        push(
          { ...s, tS: s.tS - 1, hits: nextHits },
          share,
          lostStartCond,
          lostProt,
          true,
        );
      }
    } else {
      push({ ...s, tS: s.tS - 1 }, candTS / totalRem, false, false, true);
    }
  }
  return out;
}

// Fast exact 2-mod Omen of Greater Exaltation concrete step-0 expander preserving
// target hits, low/high Whittling junk tiers, Flux-convertible resistance flags, and interval weight bounds.
function enumerateTwoModExaltMdpLeaves(
  r: Rules,
  startItem: ItemState,
  id: string,
  omens: string[],
  leagueMode: "league" | "standard",
  compiled: CompiledGoal,
  allowIntervalWeights: boolean,
  missingSet: Set<string>,
  shouldCancel?: () => boolean,
): Leaf[] | "cancelled" | null {
  const res1 = actionValidated(r, startItem, {
    id,
    omens,
    outcomes: [],
    inputs: [],
    leagueMode,
  });
  if (res1.status !== "ready" || res1.step !== "add") return null;
  const dist1 = distributionWithBounds(
    r,
    "add",
    res1.options,
    allowIntervalWeights,
  );
  if ("status" in dist1) return null;
  if (dist1.estimated) {
    for (const m of dist1.missingMods) missingSet.add(m);
  }

  const floor = id.endsWith("3") ? 50 : id.endsWith("2") ? 35 : 0;
  const sideOmen: Side | undefined = omens.some((o) => o.endsWith("Prefixes"))
    ? "prefix"
    : omens.some((o) => o.endsWith("Suffixes"))
      ? "suffix"
      : undefined;
  const normalIds = effectiveNormalIds(r, startItem);
  const leaves: Leaf[] = [];

  const probBounds = (
    dist: Extract<ReturnType<typeof distributionWithBounds>, { weights: number[] }>,
    idx: number,
  ) => {
    const p = dist.weights[idx];
    if (!dist.estimated || !dist.rawWeights || !dist.range) {
      return { p, pLo: p, pHi: p };
    }
    const { lo, hi } = dist.range;
    const knownSum = dist.rawWeights.reduce<number>(
      (s, w) => s + (w && w > 0 ? w : 0),
      0,
    );
    const missCnt = dist.rawWeights.filter((w) => !w || w <= 0).length;
    const w = dist.rawWeights[idx];
    const isMiss = !w || w <= 0;
    const ownLo = isMiss ? lo : w;
    const ownHi = isMiss ? hi : w;
    const otherMiss = isMiss ? missCnt - 1 : missCnt;
    const otherKnown = isMiss ? knownSum : knownSum - w;
    return {
      p,
      pLo: ownLo / (ownLo + otherKnown + otherMiss * hi),
      pHi: ownHi / (ownHi + otherKnown + otherMiss * lo),
    };
  };

  for (let i = 0; i < res1.options.length; i++) {
    if (shouldCancel?.()) return "cancelled";
    const m1 = res1.options[i];
    const b1 = probBounds(dist1, i);
    const item1: ItemState = {
      ...startItem,
      affixes: [...startItem.affixes, { modId: m1 }],
    };
    const pool2 = pool(r, item1, normalIds, floor, sideOmen);
    if (!pool2.length) continue;
    const dist2 = distributionWithBounds(
      r,
      "add",
      pool2,
      allowIntervalWeights,
    );
    if ("status" in dist2) return null;
    if (dist2.estimated) {
      for (const m of dist2.missingMods) missingSet.add(m);
    }
    const est = dist1.estimated || dist2.estimated;

    // Coalesce pure non-target, non-Flux 2nd draws into 4 exact abstract equivalence classes:
    // 0 = prefix low, 1 = prefix high, 2 = suffix low, 3 = suffix high.
    const bucketP = [0, 0, 0, 0];
    const bucketLo = [0, 0, 0, 0];
    const bucketHi = [0, 0, 0, 0];
    const bucketRep: Array<string | undefined> = [
      undefined,
      undefined,
      undefined,
      undefined,
    ];

    for (let j = 0; j < pool2.length; j++) {
      const m2 = pool2[j];
      const b2 = probBounds(dist2, j);
      const p = b1.p * b2.p;
      const pLo = b1.pLo * b2.pLo;
      const pHi = b1.pHi * b2.pHi;
      if (
        !compiled.allTargetMods.has(m2) &&
        !compiled.fluxConvertibleMods.has(m2)
      ) {
        const mod2 = r.mods[m2];
        const isP = mod2?.generation_type === "prefix";
        const isLow =
          compiled.whittleCut > 0 &&
          (mod2?.required_level ?? 0) < compiled.whittleCut;
        const bIdx = (isP ? 0 : 2) + (isLow ? 0 : 1);
        bucketP[bIdx] += p;
        bucketLo[bIdx] += pLo;
        bucketHi[bIdx] += pHi;
        bucketRep[bIdx] ??= m2;
        continue;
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

    for (let bIdx = 0; bIdx < 4; bIdx++) {
      const rep = bucketRep[bIdx];
      if (rep && bucketP[bIdx] > 0) {
        leaves.push({
          p: bucketP[bIdx],
          ...(est
            ? { pLo: bucketLo[bIdx], pHi: bucketHi[bIdx], estimated: true }
            : {}),
          item: {
            ...item1,
            affixes: [...item1.affixes, { modId: rep }],
          },
        });
      }
    }
  }
  return leaves;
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
  const compiled = compileGoal(r, startItem, goal, (id) =>
    isConsumableAllowed([id]),
  );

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

  // Gather goal-relevant Essences / Alloys / Liquids (including random multi-option essences and roll pass fractions).
  const relevantGuarantees: Array<{
    id: string;
    upgrade: boolean;
    side: Side;
    hitsGroups: number[];
    hitProb: number;
    isLowMiss: boolean;
    forcedFrac: boolean;
  }> = [];
  for (const [id, rule] of r.guaranteed) {
    if (!isConsumableAllowed([id])) continue;
    const hitMods = rule.mods.filter((m) => compiled.allTargetMods.has(m));
    if (!hitMods.length) continue;
    const info = compiled.allTargetMods.get(hitMods[0])!;
    const avgPass =
      hitMods.reduce(
        (sum, m) => sum + (compiled.allTargetMods.get(m)?.passFrac ?? 1),
        0,
      ) / Math.max(1, rule.mods.length);
    if (avgPass <= 0) continue;
    const reqLvl = r.mods[hitMods[0]]?.required_level ?? 0;
    const desc = String(r.c.data.base_items[id]?.properties.description ?? "");
    relevantGuarantees.push({
      id,
      upgrade: rule.upgrade,
      side: info.side,
      hitsGroups: info.groupIndices,
      hitProb: Math.min(1, avgPass),
      isLowMiss: compiled.whittleCut > 0 && reqLvl < compiled.whittleCut,
      forcedFrac: desc.includes("[Fracture|Fractured]"),
    });
  }

  // Fresh base abstract state (for restart loop).
  const freshState: AbstractState = {
    rarity: 0,
    hits: compiled.groups.map(() => 0),
    fracMask: 0,
    tP: 0,
    tS: 0,
    jP: 0,
    jS: 0,
    whittleMask: 0,
    fracP: 0,
    fracS: 0,
    fracTargetP: 0,
    fracTargetS: 0,
    craftedUsed: 0,
    desJunkSide: 0,
    hasFracTarget: false,
    fluxMask: 0,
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
      if (startItem.affixes.some((a) => a.fractured)) continue;
      const check = actionValidated(r, startItem, {
        id,
        omens: [],
        outcomes: [],
        inputs: [],
        leagueMode,
      });
      if (check.status !== "ready" || check.step !== "mark") continue;
      for (const victimModId of check.options) {
        const isTarget = compiled.allTargetMods.has(victimModId);
        if (isTarget) continue;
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
    if (Date.now() - startedAt > limits.timeoutMs * 0.65) break;

    const fam = actionFamily(r, spec.id);
    const consumables = [spec.id, ...spec.omens];
    const cost = actionCost(r, sheet, consumables);

    // Special handling for Forgemark: mark victim -> reforge_marks!
    if (fam === "forgemark" && spec.victimModId) {
      const marked = actionValidated(r, startItem, {
        id: spec.id,
        omens: [],
        outcomes: [spec.victimModId],
        inputs: [],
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
        const to = typeof abs === "string" ? abs : registerState(abs);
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

    // Divine Orb (`ModValues`) rerolls integer stat values within tiers: delegate to `actionOdds`.
    if (fam === "ModValues") {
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
      if (odds.success <= 0) continue;
      const transitions: MdpTransition[] = [];
      if (odds.success > 0) transitions.push({ to: "GOAL", prob: odds.success });
      if (1 - odds.success > 1e-12) {
        transitions.push({
          to: encodeAbs(startAbs),
          prob: 1 - odds.success,
          loseCond: odds.risk.loseCondition > 0,
        });
      }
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
        estimatedWeights: odds.source === "interval_weights",
        missingWeightMods: odds.missingWeightMods ?? [],
        weightBounds: odds.weightBounds,
        victims: [],
        concreteBranches: summarizeFirstTransitions(
          transitions,
          discoveredStates,
          startAbs,
        ),
      });
      continue;
    }

    // Exact concrete 1st step: use fast exact 2-mod combiner for Greater Exaltation,
    // and single-pass `enumerateAction` for all 1-mod / removal / Flux / Fracture / Essence steps!
    const missingSet = new Set<string>();
    const isGreaterExalt =
      fam === "AddModToRare" &&
      spec.omens.includes(currency("OmenOnExaltAddTwoMods"));
    const leaves = isGreaterExalt
      ? enumerateTwoModExaltMdpLeaves(
          r,
          startItem,
          spec.id,
          spec.omens,
          leagueMode,
          compiled,
          limits.allowIntervalWeights,
          missingSet,
          shouldCancel,
        )
      : enumerateAction(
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
    if (!Array.isArray(leaves) || !leaves.length) continue;

    // Single-pass exact aggregation of abstract transitions, stepChance, stepProgress, stepRisk, and weightBounds!
    const tAcc = new Map<string, MdpTransition>();
    let totalProb = 0;
    let stepChance = 0,
      stepChanceLo = 0,
      stepChanceHi = 0,
      stepProgress = 0,
      loseP = 0,
      loseProtP = 0,
      brickP = 0,
      lossTotalP = 0;

    for (const leaf of leaves) {
      totalProb += leaf.p;
      const pLoBase = leaf.pLo ?? leaf.p;
      const pHiBase = leaf.pHi ?? leaf.p;
      if (!leaf.item) {
        const hadMet = startProg.metGroups.some(Boolean);
        if (hadMet) loseP += leaf.p;
        if (hasProtectedMet) loseProtP += leaf.p;
        brickP += leaf.p;
        lossTotalP += leaf.p;
        const prev = tAcc.get("BRICK");
        if (prev) prev.prob += leaf.p;
        else
          tAcc.set("BRICK", {
            to: "BRICK",
            prob: leaf.p,
            brick: true,
            loseCond: hadMet,
            loseProt: hasProtectedMet,
          });
        continue;
      }

      // Split open newly-added affixes (1 or 2 for Greater Exaltation) cleanly by exact roll passFrac!
      const openIndices: Array<{ idx: number; pass: number }> = [];
      leaf.item.affixes.forEach((a, idx) => {
        if (a.values) return;
        const info = compiled.allTargetMods.get(a.modId);
        const pass =
          info && info.passFrac < 1 && info.passFrac > 0 ? info.passFrac : 1;
        if (pass < 1) openIndices.push({ idx, pass });
      });

      const recordLeaf = (
        it: ItemState,
        p: number,
        pLo: number,
        pHi: number,
      ) => {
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
        const isGoal = abs === "GOAL";
        if (isGoal) {
          stepChance += p;
          stepChanceLo += pLo;
          stepChanceHi += pHi;
        }
        if (prog && prog.need > 0) {
          stepProgress += (p * prog.hits) / prog.need;
        }
        if (lost) loseP += p;
        if (lostProt) loseProtP += p;
        if (isBrick) brickP += p;
        if (lost || isBrick) lossTotalP += p;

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

      if (openIndices.length === 0) {
        recordLeaf(fillRolls(r, leaf.item).item, leaf.p, pLoBase, pHiBase);
      } else {
        const combos = 1 << openIndices.length;
        for (let mask = 0; mask < combos; mask++) {
          let frac = 1;
          const passIdxSet = new Set<number>();
          for (let bit = 0; bit < openIndices.length; bit++) {
            const { idx, pass } = openIndices[bit];
            if ((mask & (1 << bit)) !== 0) {
              frac *= pass;
              passIdxSet.add(idx);
            } else {
              frac *= 1 - pass;
            }
          }
          if (frac <= 1e-12) continue;
          const variant: ItemState = {
            ...leaf.item,
            affixes: leaf.item.affixes.map((a, idx) =>
              a.values
                ? a
                : {
                    ...a,
                    values: r.mods[a.modId].stats.map((s) =>
                      passIdxSet.has(idx) ? s.max : s.min,
                    ),
                  },
            ),
          };
          recordLeaf(
            fillRolls(r, variant).item,
            leaf.p * frac,
            pLoBase * frac,
            pHiBase * frac,
          );
        }
      }
    }

    if (totalProb <= 0) continue;
    const invP = 1 / totalProb;
    stepChance = Math.min(1, Math.max(0, stepChance * invP));
    stepProgress = Math.min(1, Math.max(0, stepProgress * invP));
    loseP = Math.min(1, Math.max(0, loseP * invP));
    loseProtP = Math.min(1, Math.max(0, loseProtP * invP));
    brickP = Math.min(1, Math.max(0, brickP * invP));
    lossTotalP = Math.min(1, Math.max(0, lossTotalP * invP));

    if (hasProtectedMet && loseProtP > 0) continue;

    // Skip counterproductive/no-op Flux conversions that neither advance goal groups nor set up progress.
    const startProgressFrac =
      startProg.need > 0 ? startProg.hits / startProg.need : 0;
    if (
      fam === "flux" &&
      stepChance <= 0 &&
      stepProgress <= startProgressFrac + 1e-9
    ) {
      continue;
    }

    const transitions = [...tAcc.values()].map((t) => ({
      ...t,
      prob: t.prob * invP,
    }));
    const victims = computeVictimBreakdown(
      r,
      startItem,
      goal,
      spec.id,
      spec.omens,
      leagueMode,
    );
    const isEst = missingSet.size > 0;
    const stepSource: OddsSource = isEst
      ? "interval_weights"
      : leaves.length === 1 && stepChance >= 1 - 1e-9
        ? "guaranteed"
        : "community_weights";

    concreteFirsts.push({
      key: consumables.join("+"),
      id: spec.id,
      omens: spec.omens,
      consumables,
      cost,
      transitions,
      stepChance,
      stepProgress,
      stepRisk: {
        loseCondition: loseP,
        loseProtected: loseProtP,
        brick: brickP,
        total: Math.min(1, Math.max(lossTotalP, loseP, brickP)),
      },
      stepSource,
      stepExact: !isEst,
      estimatedWeights: isEst,
      missingWeightMods: [...missingSet],
      ...(isEst
        ? {
            weightBounds: {
              low: Math.min(stepChance, Math.max(0, stepChanceLo * invP)),
              high: Math.max(stepChance, Math.min(1, stepChanceHi * invP)),
            },
          }
        : {}),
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
  const MAX_ABS_STATES =
    limits.maxNodes < 500
      ? limits.maxNodes
      : Math.min(1800, Math.max(900, limits.maxNodes));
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

    // 0. Flux Resistance Conversion (valid on BOTH Magic and Rare items!)
    if (s.rarity >= 1 && s.fluxMask !== 0 && s.jS > 0) {
      for (const g of compiled.groups) {
        if (!g.fluxOrbId || (s.fluxMask & (1 << g.index)) === 0) continue;
        if (s.hits[g.index] >= g.need) continue;
        // When s.jS === 1, the convertible resistance is the sole junk suffix (100% deterministic!).
        // When s.jS >= 2, account for small chance (~20% per extra junk suffix) another lower-tier elemental res is picked.
        const pConvert = s.jS === 1 ? 1 : 1 / (1 + 0.2 * (s.jS - 1));
        const nextJS = s.jS - 1;
        const nextHits = [...s.hits];
        nextHits[g.index] = Math.min(g.need, nextHits[g.index] + 1);
        const hitState: AbstractState = {
          ...s,
          hits: nextHits,
          tS: s.tS + 1,
          jS: nextJS,
          whittleMask: nextJS === 0 ? s.whittleMask & ~2 : s.whittleMask,
          fluxMask: s.fluxMask & ~(1 << g.index),
        };
        const fluxTrans: MdpTransition[] = [
          {
            to: isAbsGoal(hitState, compiled, rareCap)
              ? "GOAL"
              : encodeAbs(hitState),
            prob: pConvert,
          },
        ];
        if (pConvert < 1) {
          const missState: AbstractState = {
            ...s,
            fluxMask: s.fluxMask & ~(1 << g.index),
          };
          fluxTrans.push({
            to: encodeAbs(missState),
            prob: 1 - pConvert,
          });
        }
        addAct(g.fluxOrbId, [], fluxTrans);
      }
    }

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
      // Orb of Alchemy (Normal -> Rare with 4 random mods) x {none, Sinistral, Dextral}
      const alchOpts: Array<{ omens: string[]; side?: Side }> = [
        { omens: [] },
        { omens: [currency("OmenOnAlchemyMaximumPrefixes")], side: "prefix" },
        { omens: [currency("OmenOnAlchemyMaximumSuffixes")], side: "suffix" },
      ];
      for (const opt of alchOpts) {
        const alchId = currency("CurrencyUpgradeToRare");
        if (!isConsumableAllowed([alchId, ...opt.omens])) continue;
        let curT: MdpTransition[] = [
          { to: encodeAbs({ ...s, rarity: 2 }), prob: 1 },
        ];
        let est = false;
        const miss = new Set<string>();
        let ok = true;
        for (let step = 0; step < 4; step++) {
          const chained = chainTransitions(curT, (sKey) => {
            const st = discoveredStates.get(sKey) ?? decodeAbs(sKey);
            const forced =
              opt.side &&
              ((opt.side === "prefix" && st.tP + st.jP + st.fracP < rareCap.prefix) ||
                (opt.side === "suffix" && st.tS + st.jS + st.fracS < rareCap.suffix))
                ? opt.side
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
            return res.transitions;
          });
          if (!chained) {
            ok = false;
            break;
          }
          curT = chained;
        }
        if (ok) addAct(alchId, opt.omens, curT, est, [...miss]);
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
      // Annulment on Magic
      if (s.tP + s.jP + s.tS + s.jS > 0) {
        addAct(
          currency("CurrencyRemoveMod"),
          [],
          removeSingleModTransitions(s, compiled, rareCap),
        );
      }
      // Regal (Normal / Greater / Perfect) x {none, Sinistral, Dextral}
      const regalSideOpts: Array<{ omens: string[]; side?: Side }> = [{ omens: [] }];
      const rareOpenP = rareCap.prefix - (s.tP + s.jP + s.fracP);
      const rareOpenS = rareCap.suffix - (s.tS + s.jS + s.fracS);
      if (rareOpenP > 0 && rareOpenS > 0) {
        regalSideOpts.push({ omens: [currency("OmenOnRegalPrefix")], side: "prefix" });
        regalSideOpts.push({ omens: [currency("OmenOnRegalSuffix")], side: "suffix" });
      }
      for (const [id, floor] of [
        [currency("CurrencyUpgradeMagicToRare"), 0],
        [currency("CurrencyUpgradeMagicToRare2"), 35],
        [currency("CurrencyUpgradeMagicToRare3"), 50],
      ] as const) {
        if ((startItem.ilvl ?? 0) < floor) continue;
        for (const opt of regalSideOpts) {
          const res = addSingleModTransitions(
            s,
            compiled,
            rareCap,
            sideWeights,
            floor,
            opt.side,
            2,
          );
          if (res) addAct(id, opt.omens, res.transitions, res.estimated, res.missingMods);
        }
      }
      // Upgrade Essences (Magic -> Rare with guaranteed target mod)
      if (s.craftedUsed < rareCap.crafted) {
        for (const ess of relevantGuarantees) {
          if (!ess.upgrade) continue;
          const hasSideSpace =
            ess.side === "prefix" ? rareOpenP > 0 : rareOpenS > 0;
          if (!hasSideSpace) continue;
          const nextHits = [...s.hits];
          let gained = false;
          for (const gi of ess.hitsGroups) {
            if (nextHits[gi] < compiled.groups[gi].need) {
              nextHits[gi]++;
              gained = true;
            }
          }
          if (!gained) continue;
          const hitNext: AbstractState = {
            ...s,
            rarity: 2,
            hits: nextHits,
            tP: s.tP + (ess.side === "prefix" ? 1 : 0),
            tS: s.tS + (ess.side === "suffix" ? 1 : 0),
            craftedUsed: s.craftedUsed + 1,
          };
          const essTrans: MdpTransition[] = [
            {
              to: isAbsGoal(hitNext, compiled, rareCap)
                ? "GOAL"
                : encodeAbs(hitNext),
              prob: ess.hitProb,
            },
          ];
          if (ess.hitProb < 1 - 1e-12) {
            const missNext: AbstractState = {
              ...s,
              rarity: 2,
              jP: s.jP + (ess.side === "prefix" ? 1 : 0),
              jS: s.jS + (ess.side === "suffix" ? 1 : 0),
              whittleMask:
                ess.isLowMiss
                  ? s.whittleMask | (ess.side === "prefix" ? 1 : 2)
                  : s.whittleMask,
              craftedUsed: s.craftedUsed + 1,
            };
            essTrans.push({
              to: encodeAbs(missNext),
              prob: 1 - ess.hitProb,
            });
          }
          addAct(ess.id, [], essTrans);
        }
      }
      return acts;
    }

    // Rare actions:
    // 1. Exalt (Normal / Greater / Perfect) x {none, Sinistral, Dextral} x {single, Greater Exaltation}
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
      const greaterExaltOmen = currency("OmenOnExaltAddTwoMods");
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
          if (!res) continue;
          addAct(id, opt.omens, res.transitions, res.estimated, res.missingMods);

          // Greater Exaltation (+2 mods at once) when >= 2 open slots on target side(s)
          const canAddTwo =
            opt.side === "prefix"
              ? openP >= 2
              : opt.side === "suffix"
                ? openS >= 2
                : openP + openS >= 2;
          if (canAddTwo && isConsumableAllowed([id, greaterExaltOmen, ...opt.omens])) {
            let est2 = res.estimated;
            const miss2 = new Set<string>(res.missingMods);
            const chained2 = chainTransitions(res.transitions, (midKey) => {
              const mid = discoveredStates.get(midKey) ?? decodeAbs(midKey);
              const res2 = addSingleModTransitions(
                mid,
                compiled,
                rareCap,
                sideWeights,
                floor,
                opt.side,
                2,
              );
              if (!res2) return null;
              if (res2.estimated) est2 = true;
              res2.missingMods.forEach((m) => miss2.add(m));
              return res2.transitions;
            });
            if (chained2) {
              addAct(id, [greaterExaltOmen, ...opt.omens], chained2, est2, [...miss2]);
            }
          }
        }
      }
    }

    // 2. Annulment (Plain, Sinistral, Dextral, Greater Annulment, Omen of Light)
    const remP = s.tP + s.jP;
    const remS = s.tS + s.jS;
    if (remP + remS > 0) {
      const annulId = currency("CurrencyRemoveMod");
      const plainAnnul = removeSingleModTransitions(s, compiled, rareCap);
      addAct(annulId, [], plainAnnul);
      if (remP > 0 && remS > 0) {
        addAct(
          annulId,
          [currency("OmenOnAnnulRemovePrefixes")],
          removeSingleModTransitions(s, compiled, rareCap, "prefix"),
        );
        addAct(
          annulId,
          [currency("OmenOnAnnulRemoveSuffixes")],
          removeSingleModTransitions(s, compiled, rareCap, "suffix"),
        );
      }
      // Omen of Greater Annulment (remove 2 mods in 1 click)
      const greaterAnnul = currency("OmenOnAnnulRemoveTwoMods");
      if (remP + remS >= 2 && plainAnnul && isConsumableAllowed([annulId, greaterAnnul])) {
        const twoPlain = chainTransitions(plainAnnul, (midKey) => {
          const mid = discoveredStates.get(midKey) ?? decodeAbs(midKey);
          return removeSingleModTransitions(mid, compiled, rareCap);
        });
        addAct(annulId, [greaterAnnul], twoPlain);
      }
      if (remP >= 2 && remS > 0 && isConsumableAllowed([annulId, greaterAnnul, currency("OmenOnAnnulRemovePrefixes")])) {
        const p1 = removeSingleModTransitions(s, compiled, rareCap, "prefix");
        if (p1) {
          const twoP = chainTransitions(p1, (midKey) => {
            const mid = discoveredStates.get(midKey) ?? decodeAbs(midKey);
            return removeSingleModTransitions(mid, compiled, rareCap, "prefix");
          });
          addAct(annulId, [greaterAnnul, currency("OmenOnAnnulRemovePrefixes")], twoP);
        }
      }
      if (remS >= 2 && remP > 0 && isConsumableAllowed([annulId, greaterAnnul, currency("OmenOnAnnulRemoveSuffixes")])) {
        const s1 = removeSingleModTransitions(s, compiled, rareCap, "suffix");
        if (s1) {
          const twoS = chainTransitions(s1, (midKey) => {
            const mid = discoveredStates.get(midKey) ?? decodeAbs(midKey);
            return removeSingleModTransitions(mid, compiled, rareCap, "suffix");
          });
          addAct(annulId, [greaterAnnul, currency("OmenOnAnnulRemoveSuffixes")], twoS);
        }
      }
      if (s.desJunkSide !== 0 && remP + remS >= 2) {
        addAct(
          annulId,
          [currency("OmenOnAnnulRemoveAbyssMod")],
          removeSingleModTransitions(s, compiled, rareCap, undefined, true),
        );
      }
    }

    // 3. Chaos Orb (Normal / Greater / Perfect) x {none, Sinistral Erasure, Dextral Erasure, Whittling, Whittling + Erasure}
    if (remP + remS > 0) {
      const remVariantSpecs: Array<{ omens: string[]; remT: MdpTransition[] | null }> = [
        { omens: [], remT: removeSingleModTransitions(s, compiled, rareCap) },
      ];
      if (remP > 0 && remS > 0) {
        remVariantSpecs.push({
          omens: [currency("OmenOnChaosPrefix")],
          remT: removeSingleModTransitions(s, compiled, rareCap, "prefix"),
        });
        remVariantSpecs.push({
          omens: [currency("OmenOnChaosSuffix")],
          remT: removeSingleModTransitions(s, compiled, rareCap, "suffix"),
        });
      }

      // Surgical Omen of Whittling (`OmenOnChaosLowestLevelMod`) transitions:
      // Guaranteed 0% risk to any held unfractured target group whose minReqLevel >= compiled.whittleCut!
      const hasLowP = (s.whittleMask & 1) !== 0 && s.jP > 0;
      const hasLowS = (s.whittleMask & 2) !== 0 && s.jS > 0;
      if (remP + remS >= 2 && compiled.whittleCut > 0 && (hasLowP || hasLowS)) {
        const whittleOmen = currency("OmenOnChaosLowestLevelMod");
        const allHeldAboveCut = compiled.groups.every(
          (g) =>
            g.openSlot ||
            s.hits[g.index] <= ((s.fracMask >> g.index) & 1) ||
            g.minReqLevel >= compiled.whittleCut,
        );
        const prefixHeldAboveCut = compiled.groups.every(
          (g) =>
            g.openSlot ||
            !g.families.some((f) => f.side === "prefix") ||
            s.hits[g.index] <= ((s.fracMask >> g.index) & 1) ||
            g.minReqLevel >= compiled.whittleCut,
        );
        const suffixHeldAboveCut = compiled.groups.every(
          (g) =>
            g.openSlot ||
            !g.families.some((f) => f.side === "suffix") ||
            s.hits[g.index] <= ((s.fracMask >> g.index) & 1) ||
            g.minReqLevel >= compiled.whittleCut,
        );

        const buildLowJunkRemoval = (useP: boolean, useS: boolean): MdpTransition[] | null => {
          const lp = useP && hasLowP ? 1 : 0;
          const ls = useS && hasLowS ? 1 : 0;
          const tot = lp + ls;
          if (tot <= 0) return null;
          const out: MdpTransition[] = [];
          if (lp > 0) {
            const nextJP = s.jP - 1;
            const pClearW = nextJP === 0 ? 1 : 0.65;
            const baseNextP: AbstractState = {
              ...s,
              jP: nextJP,
              whittleMask: s.whittleMask & ~1,
              desJunkSide: s.desJunkSide === 1 && s.jP === 1 ? 0 : s.desJunkSide,
            };
            out.push({
              to: isAbsGoal(baseNextP, compiled, rareCap) ? "GOAL" : encodeAbs(baseNextP),
              prob: (lp / tot) * pClearW,
            });
            if (pClearW < 1) {
              const keepWNextP: AbstractState = {
                ...baseNextP,
                whittleMask: s.whittleMask,
              };
              out.push({
                to: isAbsGoal(keepWNextP, compiled, rareCap) ? "GOAL" : encodeAbs(keepWNextP),
                prob: (lp / tot) * (1 - pClearW),
              });
            }
          }
          if (ls > 0) {
            const nextJS = s.jS - 1;
            const pClearW = nextJS === 0 ? 1 : 0.65;
            const clearFlux = s.jS <= 1 ? 0 : s.fluxMask;
            const baseNextS: AbstractState = {
              ...s,
              jS: nextJS,
              whittleMask: s.whittleMask & ~2,
              desJunkSide: s.desJunkSide === 2 && s.jS === 1 ? 0 : s.desJunkSide,
              fluxMask: clearFlux,
            };
            out.push({
              to: isAbsGoal(baseNextS, compiled, rareCap) ? "GOAL" : encodeAbs(baseNextS),
              prob: (ls / tot) * pClearW,
            });
            if (pClearW < 1) {
              const keepWNextS: AbstractState = {
                ...baseNextS,
                whittleMask: s.whittleMask,
              };
              out.push({
                to: isAbsGoal(keepWNextS, compiled, rareCap) ? "GOAL" : encodeAbs(keepWNextS),
                prob: (ls / tot) * (1 - pClearW),
              });
            }
          }
          return out;
        };

        const nonLowCount =
          s.tP + s.tS + (hasLowP ? s.jP - 1 : s.jP) + (hasLowS ? s.jS - 1 : s.jS);
        // Undirected Whittling (saves directional Erasure omen whenever all held targets are >= whittleCut!)
        if (allHeldAboveCut && nonLowCount > 0) {
          remVariantSpecs.push({
            omens: [whittleOmen],
            remT: buildLowJunkRemoval(true, true),
          });
        }
        // Directional Whittling + Sinistral Erasure (useful when suffixes hold a lower-level target or hasLowS)
        if (
          remP >= 2 &&
          remS > 0 &&
          hasLowP &&
          prefixHeldAboveCut &&
          s.tP + (s.jP - 1) > 0 &&
          (!allHeldAboveCut || hasLowS)
        ) {
          remVariantSpecs.push({
            omens: [whittleOmen, currency("OmenOnChaosPrefix")],
            remT: buildLowJunkRemoval(true, false),
          });
        }
        // Directional Whittling + Dextral Erasure
        if (
          remS >= 2 &&
          remP > 0 &&
          hasLowS &&
          suffixHeldAboveCut &&
          s.tS + (s.jS - 1) > 0 &&
          (!allHeldAboveCut || hasLowP)
        ) {
          remVariantSpecs.push({
            omens: [whittleOmen, currency("OmenOnChaosSuffix")],
            remT: buildLowJunkRemoval(false, true),
          });
        }
      }

      for (const [id, floor] of [
        [currency("CurrencyRerollRare"), 0],
        [currency("CurrencyRerollRare2"), 35],
        [currency("CurrencyRerollRare3"), 50],
      ] as const) {
        if ((startItem.ilvl ?? 0) < floor) continue;
        for (const rc of remVariantSpecs) {
          if (!rc.remT) continue;
          let est = false;
          const miss = new Set<string>();
          const chained = chainTransitions(rc.remT, (midKey) => {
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
            let nextFracMask = mid.fracMask;
            for (const gi of ess.hitsGroups) {
              if (nextHits[gi] < compiled.groups[gi].need) nextHits[gi]++;
              if (ess.forcedFrac) nextFracMask |= 1 << gi;
            }
            const next: AbstractState = {
              ...mid,
              hits: nextHits,
              fracMask: nextFracMask,
              tP: mid.tP + (ess.side === "prefix" && !ess.forcedFrac ? 1 : 0),
              tS: mid.tS + (ess.side === "suffix" && !ess.forcedFrac ? 1 : 0),
              fracP: mid.fracP + (ess.side === "prefix" && ess.forcedFrac ? 1 : 0),
              fracS: mid.fracS + (ess.side === "suffix" && ess.forcedFrac ? 1 : 0),
              fracTargetP:
                mid.fracTargetP + (ess.side === "prefix" && ess.forcedFrac ? 1 : 0),
              fracTargetS:
                mid.fracTargetS + (ess.side === "suffix" && ess.forcedFrac ? 1 : 0),
              craftedUsed: mid.craftedUsed + 1,
              hasFracTarget:
                mid.hasFracTarget ||
                (ess.forcedFrac &&
                  ess.hitsGroups.includes(compiled.fracGroupIndex)),
            };
            const out: MdpTransition[] = [
              {
                to: isAbsGoal(next, compiled, rareCap) ? "GOAL" : encodeAbs(next),
                prob: ess.hitProb,
              },
            ];
            if (ess.hitProb < 1 - 1e-12) {
              const missNext: AbstractState = {
                ...mid,
                jP: mid.jP + (ess.side === "prefix" && !ess.forcedFrac ? 1 : 0),
                jS: mid.jS + (ess.side === "suffix" && !ess.forcedFrac ? 1 : 0),
                whittleMask:
                  !ess.forcedFrac && ess.isLowMiss
                    ? mid.whittleMask | (ess.side === "prefix" ? 1 : 2)
                    : mid.whittleMask,
                fracP: mid.fracP + (ess.side === "prefix" && ess.forcedFrac ? 1 : 0),
                fracS: mid.fracS + (ess.side === "suffix" && ess.forcedFrac ? 1 : 0),
                craftedUsed: mid.craftedUsed + 1,
              };
              out.push({
                to: encodeAbs(missNext),
                prob: 1 - ess.hitProb,
              });
            }
            return out;
          });
          addAct(ess.id, rc.omens, chained);
        }
      }
    }

    // 5. Fracturing Orb (if Rare, no fracture yet, >= 4 fracturable affixes)
    const fracturable = totalAff - (s.desJunkSide ? 1 : 0);
    if (s.fracP + s.fracS === 0 && fracturable >= 4) {
      const fTrans: MdpTransition[] = [];
      const pushF = (
        next: AbstractState | "BRICK",
        p: number,
        brick = false,
        loseCond = false,
      ) => {
        if (p <= 1e-12) return;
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
          prev.loseCond = prev.loseCond || loseCond;
        } else {
          fTrans.push({ to, prob: p, brick, loseCond });
        }
      };

      if (compiled.needsFracture && compiled.fracGroupIndex >= 0) {
        // Strict rule: ONLY fracturing the specific required-fracture mod succeeds;
        // fracturing ANY other affix (even another non-fracture target mod!) is a 100% BRICK.
        const hasFracReqMod =
          !s.hasFracTarget && s.hits[compiled.fracGroupIndex] >= 1;
        if (hasFracReqMod) {
          const isP = compiled.fracSide === "prefix";
          pushF(
            {
              ...s,
              fracMask: s.fracMask | (1 << compiled.fracGroupIndex),
              tP: Math.max(0, s.tP - (isP ? 1 : 0)),
              tS: Math.max(0, s.tS - (isP ? 0 : 1)),
              fracP: s.fracP + (isP ? 1 : 0),
              fracS: s.fracS + (isP ? 0 : 1),
              fracTargetP: s.fracTargetP + (isP ? 1 : 0),
              fracTargetS: s.fracTargetS + (isP ? 0 : 1),
              hasFracTarget: true,
            },
            1 / fracturable,
          );
          pushF(
            "BRICK",
            (fracturable - 1) / fracturable,
            true,
            compiled.startMetMask !== 0,
          );
        }
      } else if (s.tP + s.tS > 0) {
        // Optional fracture: each unfractured target group hit gets its own `fracMask` immunity bit!
        // Thus pre-slamming (e.g. Omen of Greater Exaltation + Perfect Exalt) to land a 2nd desired mod
        // BEFORE Fracturing Orb gives multiple winning fracture targets AND preserves both mods on miss!
        const unmetNeedP = compiled.groups.reduce(
          (sum, g) =>
            !g.openSlot && g.families.every((f) => f.side === "prefix")
              ? sum + Math.max(0, g.need - s.hits[g.index])
              : sum,
          0,
        );
        const unmetNeedS = compiled.groups.reduce(
          (sum, g) =>
            !g.openSlot && g.families.every((f) => f.side === "suffix")
              ? sum + Math.max(0, g.need - s.hits[g.index])
              : sum,
          0,
        );
        if (s.tP > 0) {
          const heldGroupsP = compiled.groups.filter(
            (g) =>
              !g.openSlot &&
              s.hits[g.index] > ((s.fracMask >> g.index) & 1) &&
              g.families.some((f) => f.side === "prefix"),
          );
          if (heldGroupsP.length > 0) {
            const share = s.tP / fracturable / heldGroupsP.length;
            for (const g of heldGroupsP) {
              pushF(
                {
                  ...s,
                  fracMask: s.fracMask | (1 << g.index),
                  tP: s.tP - 1,
                  fracP: s.fracP + 1,
                  fracTargetP: s.fracTargetP + 1,
                },
                share,
              );
            }
          } else {
            pushF(
              {
                ...s,
                tP: s.tP - 1,
                fracP: s.fracP + 1,
                fracTargetP: s.fracTargetP + 1,
              },
              s.tP / fracturable,
            );
          }
        }
        if (s.tS > 0) {
          const heldGroupsS = compiled.groups.filter(
            (g) =>
              !g.openSlot &&
              s.hits[g.index] > ((s.fracMask >> g.index) & 1) &&
              g.families.some((f) => f.side === "suffix"),
          );
          if (heldGroupsS.length > 0) {
            const share = s.tS / fracturable / heldGroupsS.length;
            for (const g of heldGroupsS) {
              pushF(
                {
                  ...s,
                  fracMask: s.fracMask | (1 << g.index),
                  tS: s.tS - 1,
                  fracS: s.fracS + 1,
                  fracTargetS: s.fracTargetS + 1,
                },
                share,
              );
            }
          } else {
            pushF(
              {
                ...s,
                tS: s.tS - 1,
                fracS: s.fracS + 1,
                fracTargetS: s.fracTargetS + 1,
              },
              s.tS / fracturable,
            );
          }
        }
        const junkPFrac = s.jP - (s.desJunkSide === 1 ? 1 : 0);
        const junkSFrac = s.jS - (s.desJunkSide === 2 ? 1 : 0);
        if (junkPFrac > 0) {
          const freeAfterP = rareCap.prefix - (s.fracP + 1) - s.tP;
          if (freeAfterP < unmetNeedP + compiled.openNeed.prefix) {
            pushF(
              "BRICK",
              junkPFrac / fracturable,
              true,
              compiled.startMetMask !== 0,
            );
          } else {
            const nextJP = s.jP - 1;
            pushF(
              {
                ...s,
                jP: nextJP,
                whittleMask: nextJP === 0 ? s.whittleMask & ~1 : s.whittleMask,
                fracP: s.fracP + 1,
              },
              junkPFrac / fracturable,
            );
          }
        }
        if (junkSFrac > 0) {
          const freeAfterS = rareCap.suffix - (s.fracS + 1) - s.tS;
          if (freeAfterS < unmetNeedS + compiled.openNeed.suffix) {
            pushF(
              "BRICK",
              junkSFrac / fracturable,
              true,
              compiled.startMetMask !== 0,
            );
          } else {
            const nextJS = s.jS - 1;
            const clearFlux = s.jS <= 1 ? 0 : s.fluxMask;
            pushF(
              {
                ...s,
                jS: nextJS,
                whittleMask: nextJS === 0 ? s.whittleMask & ~2 : s.whittleMask,
                fracS: s.fracS + 1,
                fluxMask: clearFlux,
              },
              junkSFrac / fracturable,
            );
          }
        }
      }
      if (fTrans.length) addAct(currency("CurrencyFractureRare"), [], fTrans);
    }

    return acts;
  };

  let qIdx = 0;
  while (qIdx < queue.length) {
    if (shouldCancel?.()) return null;
    if (Date.now() - startedAt > limits.timeoutMs * 0.8) break;
    const key = queue[qIdx++];
    if (stateActions.has(key)) continue;
    const s = discoveredStates.get(key)!;
    stateActions.set(key, buildAbsActions(s));
  }

  // 3. Solve exact SSP MDP policies via Policy Iteration (Tarjan SCC + Block Gaussian Elimination):
  //    (a) Economical (`piEcon`): min infinite-horizon expected total cost to GOAL
  //    (b) Max Chance (`piNoRestart` when maxDepth > 1, else finite-horizon `P_chance[H]`): max single-base success
  //    (c) Safe (`safeSsp` infinite-horizon zero-risk SSP, with finite-horizon `P_safe[H]` fallback)
  const stateKeys = [...discoveredStates.keys()];
  const INF = 1e12;
  const H = Math.max(0, limits.maxDepth - 1);

  const canVoluntaryRestart = limits.allowRestart && baseInfo.complete;
  let econSsp: SspSolution = { pi: new Map(), V: new Map() };
  let noRestartSsp: SspSolution = { pi: new Map(), V: new Map() };
  let safeSsp: SspSolution = { pi: new Map(), V: new Map() };
  let econAbs: AbsorptionMetrics | null = null;
  let noRestartAbs: AbsorptionMetrics | null = null;
  let safeAbs: AbsorptionMetrics | null = null;

  if (H > 0) {
    econSsp = solveSspPolicyIteration(
      stateKeys,
      stateActions,
      freshKey,
      restartCost,
      limits.allowRestart,
      canVoluntaryRestart,
    );
    if (!limits.allowRestart && econSsp.pi.size === 0) {
      econSsp = solveSspPolicyIteration(
        stateKeys,
        stateActions,
        freshKey,
        1e7,
        true,
        false,
      );
    }
    noRestartSsp = canVoluntaryRestart
      ? solveSspPolicyIteration(
          stateKeys,
          stateActions,
          freshKey,
          restartCost,
          limits.allowRestart,
          false,
        )
      : econSsp;

    // Zero-risk infinite-horizon Safe SSP when startItem already holds met conditions to protect:
    // never removes ANY target mod once hit, never loses starting/protected conditions, never bricks!
    if (compiled.startMetMask !== 0) {
      const safeActions = new Map<string, MdpActionSpec[]>();
      for (const [k, acts] of stateActions) {
        safeActions.set(
          k,
          acts.filter(
            (a) =>
              a.costBreakdown.complete &&
              !a.transitions.some(
                (tr) =>
                  tr.loseAnyTarget ||
                  tr.loseCond ||
                  tr.loseProt ||
                  tr.brick ||
                  tr.to === "BRICK",
              ),
          ),
        );
      }
      safeSsp = solveSspPolicyIteration(
        stateKeys,
        safeActions,
        freshKey,
        0,
        false,
        false,
      );
    }

    if (econSsp.pi.size > 0) {
      econAbs = evaluatePolicyAbsorption(stateKeys, econSsp.pi);
    }
    if (noRestartSsp.pi.size > 0) {
      noRestartAbs =
        noRestartSsp === econSsp
          ? econAbs
          : evaluatePolicyAbsorption(stateKeys, noRestartSsp.pi);
    }
    if (safeSsp.pi.size > 0) {
      safeAbs = evaluatePolicyAbsorption(stateKeys, safeSsp.pi);
    }
  }

  const piEcon = econSsp.pi;
  const V = econSsp.V;
  const valOf = (to: string): number => {
    if (to === "GOAL") return 0;
    if (to === "BRICK")
      return limits.allowRestart ? restartCost + (V.get(freshKey) ?? INF) : INF;
    return V.get(to) ?? INF;
  };

  // (b) Exact finite-horizon Max-Chance DP (used for maxDepth === 1 or fallback when no infinite policy exists)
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

  // (c) Safe policy DP (finite-horizon zero-risk fallback when no 100%-convergent safe SSP loop exists)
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
        if (
          a.transitions.some(
            (tr) => tr.loseAnyTarget || tr.loseCond || tr.loseProt || tr.brick,
          )
        )
          continue;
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

  // 4. Score every concrete first action under all 3 optimal policies (economical, max_chance, safe)!
  const plans: MdpSolvedPlan[] = [];
  const emittedKeys = new Set<string>();

  const stateProgressRank = (key: string): number => {
    if (key === "GOAL") return 1e6;
    if (key === "BRICK") return -1;
    const st = discoveredStates.get(key);
    if (!st) return 0;
    const hitSum = st.hits.reduce((a, b) => a + b, 0);
    const totalAff =
      st.tP + st.jP + st.fracP + st.tS + st.jS + st.fracS;
    const fracBits = st.fracMask ? 500 : 0;
    const fracPriority =
      compiled.needsFracture && compiled.fracGroupIndex >= 0
        ? st.hasFracTarget
          ? 10000
          : st.hits[compiled.fracGroupIndex] > 0
            ? 1000 + totalAff * 10
            : 0
        : fracBits;
    return fracPriority + hitSum * 100 + (st.fluxMask ? 40 : 0) + st.rarity * 10;
  };

  const purelyAdditiveFamilies = new Set([
    "UpgradeToMagic",
    "AddModToMagic",
    "UpgradeMagicToRare",
    "AddModToRare",
    "upgrade",
    "FractureRare",
  ]);

  const buildPolicyTimeline = (
    first: ConcreteFirst,
    policy: Map<string, MdpActionSpec | "RESTART">,
    abs: AbsorptionMetrics | null,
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
    if (first.stepChance >= 1 - 1e-9) return line;

    // Pick initial post-step-0 state (preferring highest-probability non-terminal state).
    let curKey = first.transitions
      .filter((t) => t.to !== "GOAL" && t.to !== "BRICK")
      .sort((a, b) => b.prob - a.prob)[0]?.to;

    const visitedStages = new Set<string>();
    for (let stage = 0; stage < 6 && curKey; stage++) {
      if (visitedStages.has(curKey)) break;
      visitedStages.add(curKey);
      const act = policy.get(curKey);
      if (!act) break;
      if (act === "RESTART") {
        line.push({
          step: "Перезапуск на новой базе",
          detail: baseInfo.complete
            ? `При промахе выгоднее сменить базу (${restartCost.toFixed(1)} Ex с учётом выручки), чем дорабатывать.`
            : "При промахе выгоднее сменить базу.",
          cost: baseInfo.complete ? restartCost : undefined,
        });
        break;
      }

      const curRank = stateProgressRank(curKey);
      const actFam = actionFamily(r, act.id);
      const actLabel = actionLabelFn(r, act.id, act.omens);
      const sameActionKey = act.key;

      // Measure whether this action repeats in a genuine cyclic loop (e.g. Chaos / Whittling spam until hitting a target mod).
      // Purely additive slot-filling actions (Exalt, Augment, Regal) strictly increase affix count and NEVER loop in-place!
      const needFracFirst =
        compiled.needsFracture &&
        compiled.fracGroupIndex >= 0 &&
        (() => {
          const st = discoveredStates.get(curKey);
          return !!st && !st.hasFracTarget && st.hits[compiled.fracGroupIndex] === 0;
        })();
      const progressTransitions = act.transitions.filter((t) => {
        if (t.to === "GOAL") return true;
        if (needFracFirst) {
          const st = discoveredStates.get(t.to);
          return !!st && (st.hasFracTarget || st.hits[compiled.fracGroupIndex] > 0);
        }
        return stateProgressRank(t.to) > curRank;
      });
      const pProgress = progressTransitions.reduce((s, t) => s + t.prob, 0);
      const isCyclicAction =
        !purelyAdditiveFamilies.has(actFam) &&
        act.transitions.some(
          (t) =>
            t.to !== "GOAL" &&
            t.to !== "BRICK" &&
            !progressTransitions.includes(t) &&
            (t.to === curKey ||
              (() => {
                const nxt = policy.get(t.to);
                return nxt && nxt !== "RESTART" && nxt.key === sameActionKey;
              })()),
        );

      if (isCyclicAction && pProgress > 1e-12 && pProgress < 0.5) {
        const expectedTries = Math.round(1 / pProgress);
        const estStageCost = act.costBreakdown.complete
          ? act.costBreakdown.knownCost / pProgress
          : undefined;
        line.push({
          step: `${actLabel} (повторять ~${expectedTries}×)`,
          detail: `${describeEffectFn(r, act.id, act.omens)} Повторять до выпадения нужного свойства (шанс за шаг ${(pProgress * 100).toFixed(pProgress < 0.01 ? 2 : 1)}%).`,
          cost: estStageCost,
          chance: pProgress,
        });
        const bestProg = progressTransitions.sort((a, b) => {
          const rDiff = stateProgressRank(b.to) - stateProgressRank(a.to);
          return rDiff !== 0 ? rDiff : b.prob - a.prob;
        })[0];
        if (!bestProg || bestProg.to === "GOAL") break;
        curKey = bestProg.to;
      } else {
        // Check if consecutive steps use the exact same filling action (e.g. Exalt x3 up to 4 mods).
        let repeatCount = 1;
        let nextKey = act.transitions
          .filter((t) => t.to !== "GOAL" && t.to !== "BRICK")
          .sort((a, b) => {
            if (actFam === "FractureRare") {
              return stateProgressRank(b.to) - stateProgressRank(a.to);
            }
            return b.prob - a.prob;
          })[0]?.to;
        const pGoalOrFrac =
          actFam === "FractureRare"
            ? act.transitions
                .filter((t) => t.to !== "BRICK")
                .reduce((s, t) => s + t.prob, 0)
            : act.transitions
                .filter((t) => t.to === "GOAL")
                .reduce((s, t) => s + t.prob, 0);

        while (
          nextKey &&
          repeatCount < 4 &&
          actFam !== "FractureRare" &&
          !visitedStages.has(nextKey)
        ) {
          const nxtAct = policy.get(nextKey);
          if (!nxtAct || nxtAct === "RESTART" || nxtAct.key !== sameActionKey)
            break;
          const nxtFam = actionFamily(r, nxtAct.id);
          if (!purelyAdditiveFamilies.has(nxtFam)) {
            const nxtRank = stateProgressRank(nextKey);
            const nxtProg = nxtAct.transitions
              .filter((t) => t.to === "GOAL" || stateProgressRank(t.to) > nxtRank)
              .reduce((s, t) => s + t.prob, 0);
            if (nxtProg > 0 && nxtProg < 0.2 && stateProgressRank(nextKey) === curRank)
              break;
          }
          visitedStages.add(nextKey);
          repeatCount++;
          nextKey = nxtAct.transitions
            .filter((t) => t.to !== "GOAL" && t.to !== "BRICK")
            .sort((a, b) => b.prob - a.prob)[0]?.to;
        }

        line.push({
          step: repeatCount > 1 ? `${actLabel} ×${repeatCount}` : actLabel,
          detail:
            actFam === "FractureRare"
              ? `Попытка закрепить целевое свойство (успешное продолжение ${(pGoalOrFrac * 100).toFixed(0)}%).`
              : describeEffectFn(r, act.id, act.omens),
          cost: act.costBreakdown.complete
            ? act.costBreakdown.knownCost * repeatCount
            : undefined,
          ...(pGoalOrFrac > 0 ? { chance: pGoalOrFrac } : {}),
        });
        if (!nextKey || (abs && (abs.P.get(nextKey) ?? 0) <= 0)) break;
        curKey = nextKey;
      }
    }
    return line;
  };

  const buildTimeline = (
    first: ConcreteFirst,
    mode: "economical" | "max_chance" | "safe",
    useSafeInf: boolean,
  ): StepTimelineEntry[] => {
    if (mode === "economical" && piEcon.size > 0) {
      return buildPolicyTimeline(first, piEcon, econAbs);
    }
    if (mode === "max_chance" && noRestartSsp.pi.size > 0 && H > 0) {
      return buildPolicyTimeline(first, noRestartSsp.pi, noRestartAbs);
    }
    if (mode === "safe" && useSafeInf && safeSsp.pi.size > 0) {
      return buildPolicyTimeline(first, safeSsp.pi, safeAbs);
    }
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
    let curTransitions = first.transitions;
    for (let depth = H; depth >= Math.max(1, H - 2); depth--) {
      const nonTerm = curTransitions
        .filter((t) => t.to !== "GOAL" && t.to !== "BRICK")
        .sort((a, b) => b.prob - a.prob)[0];
      if (!nonTerm) break;
      const nextAct =
        mode === "max_chance"
          ? piChance[depth]?.get(nonTerm.to)
          : piSafe[depth]?.get(nonTerm.to);
      if (!nextAct) break;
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
      const useEconInf = mode === "economical" && H > 0 && econAbs !== null;
      const useMaxInf = mode === "max_chance" && H > 0 && noRestartAbs !== null;
      // Use infinite-horizon Safe SSP whenever it matches or beats finite-horizon safe success!
      const safeInfChance =
        mode === "safe" && H > 0 && safeAbs
          ? first.transitions.reduce(
              (sum, tr) =>
                sum +
                (tr.to === "GOAL"
                  ? tr.prob
                  : tr.to === "BRICK"
                    ? 0
                    : tr.prob * (safeAbs.P.get(tr.to) ?? 0)),
              0,
            )
          : -1;
      const safeFinChance =
        mode === "safe"
          ? first.transitions.reduce(
              (sum, tr) =>
                sum +
                (tr.to === "GOAL"
                  ? tr.prob
                  : tr.to === "BRICK"
                    ? 0
                    : tr.prob * (P_safe[H].get(tr.to) ?? 0)),
              0,
            )
          : -1;
      const useSafeInf =
        mode === "safe" &&
        compiled.startMetMask !== 0 &&
        H > 0 &&
        safeAbs !== null &&
        safeInfChance >= safeFinChance - 1e-9 &&
        safeInfChance > 0;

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
          if (useEconInf) totalValEcon += tr.prob * valOf("BRICK");
        } else {
          if (useEconInf && econAbs) {
            attemptSuccess += tr.prob * (econAbs.P.get(tr.to) ?? 0);
            attemptCost += tr.prob * (econAbs.C.get(tr.to) ?? 0);
            expectedSteps += tr.prob * (econAbs.S.get(tr.to) ?? 0);
            lose +=
              tr.prob * (tr.loseCond ? 1 : (econAbs.L.get(tr.to) ?? 0));
            loseProt +=
              tr.prob * (tr.loseProt ? 1 : (econAbs.LProt.get(tr.to) ?? 0));
            brick +=
              tr.prob * (tr.brick ? 1 : (econAbs.B.get(tr.to) ?? 0));
            totRisk +=
              tr.prob *
              (tr.loseCond || tr.brick ? 1 : (econAbs.TotRisk.get(tr.to) ?? 0));
            totalValEcon += tr.prob * valOf(tr.to);
            for (const m of econAbs.Missing.get(tr.to) ?? [])
              missingItems.add(m);
          } else if (useMaxInf && noRestartAbs) {
            attemptSuccess += tr.prob * (noRestartAbs.P.get(tr.to) ?? 0);
            attemptCost += tr.prob * (noRestartAbs.C.get(tr.to) ?? 0);
            expectedSteps += tr.prob * (noRestartAbs.S.get(tr.to) ?? 0);
            lose +=
              tr.prob * (tr.loseCond ? 1 : (noRestartAbs.L.get(tr.to) ?? 0));
            loseProt +=
              tr.prob *
              (tr.loseProt ? 1 : (noRestartAbs.LProt.get(tr.to) ?? 0));
            brick +=
              tr.prob * (tr.brick ? 1 : (noRestartAbs.B.get(tr.to) ?? 0));
            totRisk +=
              tr.prob *
              (tr.loseCond || tr.brick
                ? 1
                : (noRestartAbs.TotRisk.get(tr.to) ?? 0));
            for (const m of noRestartAbs.Missing.get(tr.to) ?? [])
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
          } else if (useSafeInf && safeAbs) {
            attemptSuccess += tr.prob * (safeAbs.P.get(tr.to) ?? 0);
            attemptCost += tr.prob * (safeAbs.C.get(tr.to) ?? 0);
            expectedSteps += tr.prob * (safeAbs.S.get(tr.to) ?? 0);
            if (tr.loseCond) lose += tr.prob;
            if (tr.loseProt) loseProt += tr.prob;
            if (tr.brick) brick += tr.prob;
            if (tr.loseCond || tr.brick) totRisk += tr.prob;
            for (const m of safeAbs.Missing.get(tr.to) ?? [])
              missingItems.add(m);
          } else if (mode === "safe") {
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

      const startHasMetCondition = startProg.metGroups.some(Boolean);
      const exactBrick = first.stepExact ? first.stepRisk.brick : 0;
      const exactLose = first.stepExact ? first.stepRisk.loseCondition : 0;
      const exactProt = first.stepExact ? (first.stepRisk.loseProtected ?? 0) : 0;
      const finalBrick = Math.min(1, Math.max(brick, exactBrick));
      const finalLose = startHasMetCondition
        ? Math.min(1, Math.max(lose, exactLose))
        : 0;
      const finalProt = hasProtectedMet
        ? Math.min(1, Math.max(loseProt, exactProt))
        : 0;
      const finalRisk: RiskMetrics = {
        loseCondition: finalLose,
        loseProtected: finalProt,
        brick: finalBrick,
        total: Math.min(
          1,
          Math.max(
            startHasMetCondition ? totRisk : finalBrick,
            finalBrick,
            finalLose,
            first.stepRisk.total,
          ),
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
        if (useEconInf && totalValEcon < INF * 0.1) {
          expectedTotalCost = Math.max(attemptCost, totalValEcon);
        } else if (useMaxInf && noRestartSsp.V.size > 0) {
          let totMax = first.cost.knownCost;
          let validMax = true;
          for (const tr of first.transitions) {
            if (tr.to === "GOAL") continue;
            const vNext =
              tr.to === "BRICK"
                ? restartCost + (noRestartSsp.V.get(freshKey) ?? INF)
                : (noRestartSsp.V.get(tr.to) ?? INF);
            if (vNext >= INF * 0.1) {
              validMax = false;
              break;
            }
            totMax += tr.prob * vNext;
          }
          expectedTotalCost = validMax
            ? Math.max(attemptCost, totMax)
            : attemptSuccess > 1e-12
              ? expectedRepeatCost({
                  baseCost: baseInfo.complete ? baseInfo.knownCost : 0,
                  attemptCost,
                  missSalvage,
                  successRate: attemptSuccess,
                  firstOwned: true,
                })
              : null;
        } else if (useSafeInf && safeSsp.V.size > 0) {
          let totSafe = first.cost.knownCost;
          let validSafe = true;
          for (const tr of first.transitions) {
            if (tr.to === "GOAL") continue;
            const vNext = safeSsp.V.get(tr.to) ?? INF;
            if (vNext >= INF * 0.1) {
              validSafe = false;
              break;
            }
            totSafe += tr.prob * vNext;
          }
          expectedTotalCost = validSafe
            ? Math.max(attemptCost, totSafe)
            : attemptSuccess > 1e-12
              ? expectedRepeatCost({
                  baseCost: baseInfo.complete ? baseInfo.knownCost : 0,
                  attemptCost,
                  missSalvage,
                  successRate: attemptSuccess,
                  firstOwned: true,
                })
              : null;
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
        expectedTotalCost = null;
      }

      if (
        attemptSuccess <= 1e-12 &&
        first.stepProgress <= 0 &&
        expectedTotalCost === null
      ) {
        continue;
      }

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
              ? useMaxInf
                ? noRestartSsp.pi.get(br.toKey)
                : piChance[H]?.get(br.toKey)
              : useSafeInf
                ? safeSsp.pi.get(br.toKey)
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
        timeline: buildTimeline(first, mode, useSafeInf),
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
  const fracMask = Number(parts[2]);
  const [tP, tS, jP, jS, whittleMask] = parts[3].split(",").map(Number);
  const [fracP, fracS, fracTargetP, fracTargetS] = parts[4]
    .split(",")
    .map(Number);
  const craftedUsed = Number(parts[5]);
  const desJunkSide = Number(parts[6]) as 0 | 1 | 2;
  const hasFracTarget = parts[7] === "1";
  const fluxMask = Number(parts[8] ?? 0);
  return {
    rarity,
    hits,
    fracMask,
    tP,
    tS,
    jP,
    jS,
    whittleMask,
    fracP,
    fracS,
    fracTargetP,
    fracTargetS,
    craftedUsed,
    desJunkSide,
    hasFracTarget,
    fluxMask,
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


// ---- Exact SSP Policy Iteration & Single-Base Absorption (Tarjan SCC + Block Linear Solver) ----

type SspSolution = {
  pi: Map<string, MdpActionSpec | "RESTART">;
  V: Map<string, number>;
};

type AbsorptionMetrics = {
  P: Map<string, number>;
  C: Map<string, number>;
  S: Map<string, number>;
  B: Map<string, number>;
  L: Map<string, number>;
  LProt: Map<string, number>;
  TotRisk: Map<string, number>;
  Missing: Map<string, Set<string>>;
};

// Solve A * X = B where A is n x n (row-major) and B is n x cols (row-major).
// Mutates A and B in place; returns B as solution or null if singular.
function solveLinearMultiRhs(
  n: number,
  A: Float64Array,
  B: Float64Array,
  cols: number,
): Float64Array | null {
  for (let i = 0; i < n; i++) {
    let pivotRow = i;
    let maxAbs = Math.abs(A[i * n + i]);
    for (let r = i + 1; r < n; r++) {
      const v = Math.abs(A[r * n + i]);
      if (v > maxAbs) {
        maxAbs = v;
        pivotRow = r;
      }
    }
    if (maxAbs < 1e-14) return null;
    if (pivotRow !== i) {
      for (let c = i; c < n; c++) {
        const tmp = A[i * n + c];
        A[i * n + c] = A[pivotRow * n + c];
        A[pivotRow * n + c] = tmp;
      }
      for (let k = 0; k < cols; k++) {
        const tmp = B[i * cols + k];
        B[i * cols + k] = B[pivotRow * cols + k];
        B[pivotRow * cols + k] = tmp;
      }
    }
    const piv = A[i * n + i];
    for (let r = i + 1; r < n; r++) {
      const factor = A[r * n + i] / piv;
      if (Math.abs(factor) < 1e-18) continue;
      A[r * n + i] = 0;
      for (let c = i + 1; c < n; c++) {
        A[r * n + c] -= factor * A[i * n + c];
      }
      for (let k = 0; k < cols; k++) {
        B[r * cols + k] -= factor * B[i * cols + k];
      }
    }
  }
  for (let i = n - 1; i >= 0; i--) {
    const piv = A[i * n + i];
    for (let k = 0; k < cols; k++) {
      let sum = B[i * cols + k];
      for (let c = i + 1; c < n; c++) {
        sum -= A[i * n + c] * B[c * cols + k];
      }
      B[i * cols + k] = sum / piv;
    }
  }
  return B;
}

// Iterative Tarjan SCC on integer nodes 0..n-1. Returns SCCs in reverse topological order (sinks first).
function tarjanScc(n: number, adj: number[][]): number[][] {
  const index = new Int32Array(n).fill(-1);
  const lowlink = new Int32Array(n);
  const onStack = new Uint8Array(n);
  const stack: number[] = [];
  const sccs: number[][] = [];
  let curIndex = 0;

  // Iterative DFS frame stack: [node, nextEdgeIdx]
  const dfsNode: number[] = [];
  const dfsEdge: number[] = [];

  for (let start = 0; start < n; start++) {
    if (index[start] !== -1) continue;
    index[start] = lowlink[start] = curIndex++;
    stack.push(start);
    onStack[start] = 1;
    dfsNode.push(start);
    dfsEdge.push(0);

    while (dfsNode.length > 0) {
      const top = dfsNode.length - 1;
      const v = dfsNode[top];
      const ei = dfsEdge[top];
      const edges = adj[v];
      if (ei < edges.length) {
        dfsEdge[top] = ei + 1;
        const w = edges[ei];
        if (index[w] === -1) {
          index[w] = lowlink[w] = curIndex++;
          stack.push(w);
          onStack[w] = 1;
          dfsNode.push(w);
          dfsEdge.push(0);
        } else if (onStack[w]) {
          if (index[w] < lowlink[v]) lowlink[v] = index[w];
        }
      } else {
        dfsNode.pop();
        dfsEdge.pop();
        if (lowlink[v] === index[v]) {
          const comp: number[] = [];
          while (true) {
            const w = stack.pop()!;
            onStack[w] = 0;
            comp.push(w);
            if (w === v) break;
          }
          sccs.push(comp);
        }
        if (dfsNode.length > 0) {
          const parent = dfsNode[dfsNode.length - 1];
          if (lowlink[v] < lowlink[parent]) lowlink[parent] = lowlink[v];
        }
      }
    }
  }
  return sccs;
}

function solveSspPolicyIteration(
  stateKeys: string[],
  stateActions: Map<string, MdpActionSpec[]>,
  freshKey: string,
  restartCost: number,
  canRestartOnBrick: boolean,
  canVoluntaryRestart: boolean,
): SspSolution {
  const INF = 1e12;
  const keyToIdx = new Map<string, number>();
  stateKeys.forEach((k, i) => keyToIdx.set(k, i));

  // Filter legal actions for each state (if !canRestartOnBrick, actions that can BRICK cannot guarantee P(GOAL)=1).
  const legalActs: MdpActionSpec[][] = stateKeys.map((k) => {
    const raw = stateActions.get(k) ?? [];
    if (canRestartOnBrick) return raw;
    return raw.filter((a) => !a.transitions.some((tr) => tr.to === "BRICK"));
  });

  // 1. Reverse BFS from GOAL to find all states with a proper policy to GOAL and build initial proper policy pi_0!
  const revAdj = new Map<string, Array<{ from: string; act: MdpActionSpec | "RESTART" }>>();
  const pushRev = (to: string, from: string, act: MdpActionSpec | "RESTART") => {
    let arr = revAdj.get(to);
    if (!arr) {
      arr = [];
      revAdj.set(to, arr);
    }
    arr.push({ from, act });
  };

  for (let i = 0; i < stateKeys.length; i++) {
    const k = stateKeys[i];
    for (const a of legalActs[i]) {
      for (const tr of a.transitions) {
        if (tr.prob <= 1e-12) continue;
        if (tr.to === "GOAL") {
          pushRev("GOAL", k, a);
        } else if (tr.to === "BRICK") {
          if (canRestartOnBrick) pushRev(freshKey, k, a);
        } else {
          pushRev(tr.to, k, a);
        }
      }
    }
    if (canVoluntaryRestart && k !== freshKey) {
      pushRev(freshKey, k, "RESTART");
    }
  }

  const pi = new Map<string, MdpActionSpec | "RESTART">();
  const reachSet = new Set<string>();
  const bfsQueue: string[] = ["GOAL"];
  let bHead = 0;
  while (bHead < bfsQueue.length) {
    const target = bfsQueue[bHead++];
    const incoming = revAdj.get(target);
    if (!incoming) continue;
    for (const edge of incoming) {
      if (reachSet.has(edge.from)) continue;
      reachSet.add(edge.from);
      pi.set(edge.from, edge.act);
      bfsQueue.push(edge.from);
    }
  }

  const reachKeys = [...reachSet];
  const n = reachKeys.length;
  if (n === 0) return { pi: new Map(), V: new Map() };
  const rIdx = new Map<string, number>();
  reachKeys.forEach((k, i) => rIdx.set(k, i));
  const freshR = rIdx.get(freshKey);

  // Filter legal actions to those whose non-terminal successors all stay within reachSet.
  const validActsFor: MdpActionSpec[][] = reachKeys.map((k) => {
    const origIdx = keyToIdx.get(k)!;
    return legalActs[origIdx].filter((a) =>
      a.transitions.every(
        (tr) =>
          tr.prob <= 1e-12 ||
          tr.to === "GOAL" ||
          (tr.to === "BRICK" ? canRestartOnBrick && freshR !== undefined : rIdx.has(tr.to)),
      ),
    );
  });

  // 2. Exact Policy Evaluation via Tarjan SCC + Block Gaussian Elimination (m <= 64) / Sparse Gauss-Seidel (m > 64)
  const evalValues = (warmV?: Float64Array): Float64Array | null => {
    const adj: number[][] = Array.from({ length: n }, () => []);
    const rowCost = new Float64Array(n);
    const rowEdges: Array<Array<{ to: number; p: number }>> = Array.from(
      { length: n },
      () => [],
    );

    for (let i = 0; i < n; i++) {
      const k = reachKeys[i];
      const pick = pi.get(k);
      if (!pick) return null;
      if (pick === "RESTART") {
        if (freshR === undefined) return null;
        rowCost[i] = Math.max(1e-6, restartCost);
        rowEdges[i].push({ to: freshR, p: 1 });
        adj[i].push(freshR);
      } else {
        let c = Math.max(1e-6, pick.cost);
        const merged = new Map<number, number>();
        for (const tr of pick.transitions) {
          if (tr.prob <= 1e-12 || tr.to === "GOAL") continue;
          if (tr.to === "BRICK") {
            if (!canRestartOnBrick || freshR === undefined) return null;
            c += tr.prob * restartCost;
            merged.set(freshR, (merged.get(freshR) ?? 0) + tr.prob);
          } else {
            const j = rIdx.get(tr.to);
            if (j === undefined) return null;
            merged.set(j, (merged.get(j) ?? 0) + tr.prob);
          }
        }
        rowCost[i] = c;
        for (const [to, p] of merged) {
          rowEdges[i].push({ to, p });
          adj[i].push(to);
        }
      }
    }

    const sccs = tarjanScc(n, adj);
    const Varr = new Float64Array(n).fill(INF);
    const inComp = new Int32Array(n).fill(-1);

    for (const comp of sccs) {
      const m = comp.length;
      if (m === 1) {
        const u = comp[0];
        let pSelf = 0;
        let rhs = rowCost[u];
        for (const e of rowEdges[u]) {
          if (e.to === u) pSelf += e.p;
          else rhs += e.p * Varr[e.to];
        }
        if (1 - pSelf <= 1e-14) return null;
        Varr[u] = rhs / (1 - pSelf);
      } else if (m <= 64) {
        for (let li = 0; li < m; li++) inComp[comp[li]] = li;
        const A = new Float64Array(m * m);
        const B = new Float64Array(m);
        for (let li = 0; li < m; li++) {
          const u = comp[li];
          A[li * m + li] = 1;
          let rhs = rowCost[u];
          for (const e of rowEdges[u]) {
            const lj = inComp[e.to];
            if (lj !== -1) {
              A[li * m + lj] -= e.p;
            } else {
              rhs += e.p * Varr[e.to];
            }
          }
          B[li] = rhs;
        }
        for (let li = 0; li < m; li++) inComp[comp[li]] = -1;
        const sol = solveLinearMultiRhs(m, A, B, 1);
        if (!sol) return null;
        for (let li = 0; li < m; li++) Varr[comp[li]] = sol[li];
      } else {
        for (let li = 0; li < m; li++) inComp[comp[li]] = li;
        let nnz = 0;
        for (let li = 0; li < m; li++) {
          const u = comp[li];
          for (const e of rowEdges[u]) {
            if (e.to !== u && inComp[e.to] !== -1) nnz++;
          }
        }
        const edgeStart = new Int32Array(m + 1);
        const edgeTo = new Int32Array(nnz);
        const edgeProb = new Float64Array(nnz);
        const invDiag = new Float64Array(m);
        const constRhs = new Float64Array(m);
        const x = new Float64Array(m);
        let curE = 0;

        for (let li = 0; li < m; li++) {
          const u = comp[li];
          edgeStart[li] = curE;
          let pSelf = 0;
          let rhs = rowCost[u];
          for (const e of rowEdges[u]) {
            if (e.to === u) {
              pSelf += e.p;
            } else {
              const lj = inComp[e.to];
              if (lj !== -1) {
                edgeTo[curE] = lj;
                edgeProb[curE] = e.p;
                curE++;
              } else {
                rhs += e.p * Varr[e.to];
              }
            }
          }
          if (1 - pSelf <= 1e-14) {
            for (let k = 0; k < m; k++) inComp[comp[k]] = -1;
            return null;
          }
          invDiag[li] = 1 / (1 - pSelf);
          constRhs[li] = rhs;
          x[li] =
            warmV && Number.isFinite(warmV[u]) && warmV[u] < INF * 0.5
              ? warmV[u]
              : rhs * invDiag[li];
        }
        edgeStart[m] = curE;
        for (let li = 0; li < m; li++) inComp[comp[li]] = -1;

        for (let sweep = 0; sweep < 2500; sweep++) {
          let maxRel = 0;
          for (let li = 0; li < m; li++) {
            let sum = constRhs[li];
            const end = edgeStart[li + 1];
            for (let ei = edgeStart[li]; ei < end; ei++) {
              sum += edgeProb[ei] * x[edgeTo[ei]];
            }
            const nextVal = sum * invDiag[li];
            const diff = Math.abs(nextVal - x[li]);
            x[li] = nextVal;
            const rel = diff / Math.max(1e-6, Math.abs(nextVal));
            if (rel > maxRel) maxRel = rel;
          }
          if (maxRel < 1e-9) break;
        }
        for (let li = 0; li < m; li++) {
          if (!Number.isFinite(x[li])) return null;
          Varr[comp[li]] = x[li];
        }
      }
    }
    return Varr;
  };

  let Varr = evalValues();
  if (!Varr) return { pi: new Map(), V: new Map() };

  // 3. Howard's Policy Iteration (converges to exact global optimum in ~5-15 iterations)
  for (let iter = 0; iter < 32; iter++) {
    let changed = false;
    const prevPi = new Map(pi);

    for (let i = 0; i < n; i++) {
      const k = reachKeys[i];
      let bestVal = Varr[i];
      let bestAct = pi.get(k)!;
      const tol = 1e-7 * Math.max(1, bestVal);

      if (canVoluntaryRestart && k !== freshKey && freshR !== undefined) {
        const qRestart = Math.max(1e-6, restartCost) + Varr[freshR];
        if (qRestart < bestVal - tol) {
          bestVal = qRestart;
          bestAct = "RESTART";
        }
      }

      for (const a of validActsFor[i]) {
        let q = Math.max(1e-6, a.cost);
        let ok = true;
        for (const tr of a.transitions) {
          if (tr.prob <= 1e-12 || tr.to === "GOAL") continue;
          if (tr.to === "BRICK") {
            if (!canRestartOnBrick || freshR === undefined) {
              ok = false;
              break;
            }
            q += tr.prob * (restartCost + Varr[freshR]);
          } else {
            const j = rIdx.get(tr.to);
            if (j === undefined) {
              ok = false;
              break;
            }
            q += tr.prob * Varr[j];
          }
        }
        if (ok && q < bestVal - tol) {
          bestVal = q;
          bestAct = a;
        }
      }

      if (bestAct !== pi.get(k)) {
        pi.set(k, bestAct);
        changed = true;
      }
    }

    if (!changed) break;
    const nextV = evalValues(Varr);
    if (!nextV) {
      // Revert if numerical singularity occurred
      pi.clear();
      for (const [k, v] of prevPi) pi.set(k, v);
      break;
    }
    Varr = nextV;
  }

  const V = new Map<string, number>();
  for (let i = 0; i < n; i++) {
    if (Number.isFinite(Varr[i]) && Varr[i] < INF * 0.5) {
      V.set(reachKeys[i], Varr[i]);
    }
  }
  return { pi, V };
}

// Compute exact infinite-horizon single-base absorption metrics under fixed policy `pi`
// (stopping on GOAL, BRICK, or RESTART without restarting onto a fresh base).
function evaluatePolicyAbsorption(
  stateKeys: string[],
  pi: Map<string, MdpActionSpec | "RESTART">,
): AbsorptionMetrics {
  const activeKeys = stateKeys.filter((k) => {
    const a = pi.get(k);
    return a !== undefined && a !== "RESTART";
  });
  const n = activeKeys.length;
  const P = new Map<string, number>();
  const C = new Map<string, number>();
  const S = new Map<string, number>();
  const B = new Map<string, number>();
  const L = new Map<string, number>();
  const LProt = new Map<string, number>();
  const TotRisk = new Map<string, number>();
  const Missing = new Map<string, Set<string>>();
  if (n === 0) return { P, C, S, B, L, LProt, TotRisk, Missing };

  const idx = new Map<string, number>();
  activeKeys.forEach((k, i) => idx.set(k, i));

  const adj: number[][] = Array.from({ length: n }, () => []);
  const specs: MdpActionSpec[] = activeKeys.map((k) => pi.get(k) as MdpActionSpec);

  for (let i = 0; i < n; i++) {
    const seen = new Set<number>();
    for (const tr of specs[i].transitions) {
      if (tr.prob <= 1e-12) continue;
      const j = idx.get(tr.to);
      if (j !== undefined && !seen.has(j)) {
        seen.add(j);
        adj[i].push(j);
      }
    }
  }

  const sccs = tarjanScc(n, adj);
  const pArr = new Float64Array(n);
  const cArr = new Float64Array(n);
  const sArr = new Float64Array(n);
  const bArr = new Float64Array(n);
  const lArr = new Float64Array(n);
  const lpArr = new Float64Array(n);
  const trArr = new Float64Array(n);
  const missArr: Array<Set<string>> = Array.from({ length: n }, () => new Set());
  const inComp = new Int32Array(n).fill(-1);

  const solveRiskColumn = (
    comp: number[],
    outArr: Float64Array,
    triggersEvent: (tr: MdpTransition) => boolean,
  ) => {
    const m = comp.length;
    if (m === 1) {
      const u = comp[0];
      let pSelf = 0;
      let rhs = 0;
      for (const tr of specs[u].transitions) {
        if (tr.prob <= 1e-12) continue;
        if (triggersEvent(tr)) {
          rhs += tr.prob;
        } else {
          const j = idx.get(tr.to);
          if (j === u) pSelf += tr.prob;
          else if (j !== undefined) rhs += tr.prob * outArr[j];
        }
      }
      outArr[u] = 1 - pSelf > 1e-14 ? Math.min(1, Math.max(0, rhs / (1 - pSelf))) : 0;
      return;
    }
    if (m <= 64) {
      for (let li = 0; li < m; li++) inComp[comp[li]] = li;
      const A = new Float64Array(m * m);
      const Bvec = new Float64Array(m);
      for (let li = 0; li < m; li++) {
        const u = comp[li];
        A[li * m + li] = 1;
        let rhs = 0;
        for (const tr of specs[u].transitions) {
          if (tr.prob <= 1e-12) continue;
          if (triggersEvent(tr)) {
            rhs += tr.prob;
          } else {
            const j = idx.get(tr.to);
            if (j === undefined) continue;
            const lj = inComp[j];
            if (lj !== -1) A[li * m + lj] -= tr.prob;
            else rhs += tr.prob * outArr[j];
          }
        }
        Bvec[li] = rhs;
      }
      for (let li = 0; li < m; li++) inComp[comp[li]] = -1;
      const sol = solveLinearMultiRhs(m, A, Bvec, 1);
      if (sol) {
        for (let li = 0; li < m; li++) {
          outArr[comp[li]] = Math.min(1, Math.max(0, sol[li]));
        }
      }
      return;
    }

    for (let li = 0; li < m; li++) inComp[comp[li]] = li;
    const invDiag = new Float64Array(m);
    const constRhs = new Float64Array(m);
    const edges: Array<Array<{ to: number; p: number }>> = Array.from(
      { length: m },
      () => [],
    );
    const x = new Float64Array(m);
    for (let li = 0; li < m; li++) {
      const u = comp[li];
      let pSelf = 0;
      let rhs = 0;
      for (const tr of specs[u].transitions) {
        if (tr.prob <= 1e-12) continue;
        if (triggersEvent(tr)) {
          rhs += tr.prob;
        } else {
          const j = idx.get(tr.to);
          if (j === undefined) continue;
          if (j === u) pSelf += tr.prob;
          else {
            const lj = inComp[j];
            if (lj !== -1) edges[li].push({ to: lj, p: tr.prob });
            else rhs += tr.prob * outArr[j];
          }
        }
      }
      invDiag[li] = 1 - pSelf > 1e-14 ? 1 / (1 - pSelf) : 0;
      constRhs[li] = rhs;
      x[li] = Math.min(1, Math.max(0, rhs * invDiag[li]));
    }
    for (let li = 0; li < m; li++) inComp[comp[li]] = -1;
    for (let sweep = 0; sweep < 2000; sweep++) {
      let maxDiff = 0;
      for (let li = 0; li < m; li++) {
        let sum = constRhs[li];
        for (const e of edges[li]) sum += e.p * x[e.to];
        const nextVal = Math.min(1, Math.max(0, sum * invDiag[li]));
        const diff = Math.abs(nextVal - x[li]);
        x[li] = nextVal;
        if (diff > maxDiff) maxDiff = diff;
      }
      if (maxDiff < 1e-9) break;
    }
    for (let li = 0; li < m; li++) outArr[comp[li]] = x[li];
  };

  for (const comp of sccs) {
    const m = comp.length;
    for (let li = 0; li < m; li++) inComp[comp[li]] = li;
    // Collect missing price items across SCC + outgoing resolved states.
    const compMiss = new Set<string>();
    for (const u of comp) {
      for (const mi of specs[u].costBreakdown.missingItems) compMiss.add(mi);
      for (const tr of specs[u].transitions) {
        if (tr.prob <= 1e-12) continue;
        const j = idx.get(tr.to);
        if (j !== undefined && inComp[j] === -1) {
          for (const mi of missArr[j]) compMiss.add(mi);
        }
      }
    }
    for (let li = 0; li < m; li++) inComp[comp[li]] = -1;
    for (const u of comp) missArr[u] = compMiss;

    if (m === 1) {
      const u = comp[0];
      const spec = specs[u];
      let pSelf = 0;
      let rhsP = 0,
        rhsC = spec.costBreakdown.knownCost,
        rhsS = 1,
        rhsB = 0;
      for (const tr of spec.transitions) {
        if (tr.prob <= 1e-12) continue;
        if (tr.to === "GOAL") rhsP += tr.prob;
        else if (tr.to === "BRICK") rhsB += tr.prob;
        else {
          const j = idx.get(tr.to);
          if (j === u) pSelf += tr.prob;
          else if (j !== undefined) {
            rhsP += tr.prob * pArr[j];
            rhsC += tr.prob * cArr[j];
            rhsS += tr.prob * sArr[j];
            rhsB += tr.prob * bArr[j];
          }
        }
      }
      if (1 - pSelf > 1e-14) {
        const inv = 1 / (1 - pSelf);
        pArr[u] = Math.min(1, Math.max(0, rhsP * inv));
        cArr[u] = Math.max(0, rhsC * inv);
        sArr[u] = Math.max(1, rhsS * inv);
        bArr[u] = Math.min(1, Math.max(0, rhsB * inv));
      }
    } else if (m <= 64) {
      for (let li = 0; li < m; li++) inComp[comp[li]] = li;
      const A = new Float64Array(m * m);
      const Bmat = new Float64Array(m * 4);
      for (let li = 0; li < m; li++) {
        const u = comp[li];
        const spec = specs[u];
        A[li * m + li] = 1;
        let rhsP = 0,
          rhsC = spec.costBreakdown.knownCost,
          rhsS = 1,
          rhsB = 0;
        for (const tr of spec.transitions) {
          if (tr.prob <= 1e-12) continue;
          if (tr.to === "GOAL") rhsP += tr.prob;
          else if (tr.to === "BRICK") rhsB += tr.prob;
          else {
            const j = idx.get(tr.to);
            if (j === undefined) continue;
            const lj = inComp[j];
            if (lj !== -1) {
              A[li * m + lj] -= tr.prob;
            } else {
              rhsP += tr.prob * pArr[j];
              rhsC += tr.prob * cArr[j];
              rhsS += tr.prob * sArr[j];
              rhsB += tr.prob * bArr[j];
            }
          }
        }
        Bmat[li * 4 + 0] = rhsP;
        Bmat[li * 4 + 1] = rhsC;
        Bmat[li * 4 + 2] = rhsS;
        Bmat[li * 4 + 3] = rhsB;
      }
      for (let li = 0; li < m; li++) inComp[comp[li]] = -1;
      const sol = solveLinearMultiRhs(m, A, Bmat, 4);
      if (sol) {
        for (let li = 0; li < m; li++) {
          const u = comp[li];
          pArr[u] = Math.min(1, Math.max(0, sol[li * 4 + 0]));
          cArr[u] = Math.max(0, sol[li * 4 + 1]);
          sArr[u] = Math.max(1, sol[li * 4 + 2]);
          bArr[u] = Math.min(1, Math.max(0, sol[li * 4 + 3]));
        }
      }
    } else {
      for (let li = 0; li < m; li++) inComp[comp[li]] = li;
      const invDiag = new Float64Array(m);
      const rhsMat = new Float64Array(m * 4);
      const xMat = new Float64Array(m * 4);
      const edges: Array<Array<{ to: number; p: number }>> = Array.from(
        { length: m },
        () => [],
      );
      for (let li = 0; li < m; li++) {
        const u = comp[li];
        const spec = specs[u];
        let pSelf = 0;
        let rhsP = 0,
          rhsC = spec.costBreakdown.knownCost,
          rhsS = 1,
          rhsB = 0;
        for (const tr of spec.transitions) {
          if (tr.prob <= 1e-12) continue;
          if (tr.to === "GOAL") rhsP += tr.prob;
          else if (tr.to === "BRICK") rhsB += tr.prob;
          else {
            const j = idx.get(tr.to);
            if (j === undefined) continue;
            if (j === u) pSelf += tr.prob;
            else {
              const lj = inComp[j];
              if (lj !== -1) edges[li].push({ to: lj, p: tr.prob });
              else {
                rhsP += tr.prob * pArr[j];
                rhsC += tr.prob * cArr[j];
                rhsS += tr.prob * sArr[j];
                rhsB += tr.prob * bArr[j];
              }
            }
          }
        }
        const inv = 1 - pSelf > 1e-14 ? 1 / (1 - pSelf) : 0;
        invDiag[li] = inv;
        rhsMat[li * 4 + 0] = rhsP;
        rhsMat[li * 4 + 1] = rhsC;
        rhsMat[li * 4 + 2] = rhsS;
        rhsMat[li * 4 + 3] = rhsB;
        xMat[li * 4 + 0] = Math.min(1, Math.max(0, rhsP * inv));
        xMat[li * 4 + 1] = Math.max(0, rhsC * inv);
        xMat[li * 4 + 2] = Math.max(1, rhsS * inv);
        xMat[li * 4 + 3] = Math.min(1, Math.max(0, rhsB * inv));
      }
      for (let li = 0; li < m; li++) inComp[comp[li]] = -1;

      for (let sweep = 0; sweep < 2500; sweep++) {
        let maxRel = 0;
        for (let li = 0; li < m; li++) {
          let s0 = rhsMat[li * 4 + 0],
            s1 = rhsMat[li * 4 + 1],
            s2 = rhsMat[li * 4 + 2],
            s3 = rhsMat[li * 4 + 3];
          for (const e of edges[li]) {
            const b = e.to * 4;
            s0 += e.p * xMat[b + 0];
            s1 += e.p * xMat[b + 1];
            s2 += e.p * xMat[b + 2];
            s3 += e.p * xMat[b + 3];
          }
          const inv = invDiag[li];
          const base = li * 4;
          const n0 = Math.min(1, Math.max(0, s0 * inv));
          const n1 = Math.max(0, s1 * inv);
          const n2 = Math.max(1, s2 * inv);
          const n3 = Math.min(1, Math.max(0, s3 * inv));
          const r0 = Math.abs(n0 - xMat[base + 0]);
          const r1 = Math.abs(n1 - xMat[base + 1]) / Math.max(1e-4, n1);
          const r2 = Math.abs(n2 - xMat[base + 2]) / Math.max(1, n2);
          const r3 = Math.abs(n3 - xMat[base + 3]);
          xMat[base + 0] = n0;
          xMat[base + 1] = n1;
          xMat[base + 2] = n2;
          xMat[base + 3] = n3;
          const locMax = Math.max(r0, r1, r2, r3);
          if (locMax > maxRel) maxRel = locMax;
        }
        if (maxRel < 1e-9) break;
      }
      for (let li = 0; li < m; li++) {
        const u = comp[li];
        const base = li * 4;
        pArr[u] = xMat[base + 0];
        cArr[u] = xMat[base + 1];
        sArr[u] = xMat[base + 2];
        bArr[u] = xMat[base + 3];
      }
    }

    solveRiskColumn(comp, lArr, (tr) => !!tr.loseCond);
    solveRiskColumn(comp, lpArr, (tr) => !!tr.loseProt);
    solveRiskColumn(
      comp,
      trArr,
      (tr) => !!tr.loseCond || !!tr.brick || tr.to === "BRICK",
    );
  }

  for (let i = 0; i < n; i++) {
    const k = activeKeys[i];
    P.set(k, pArr[i]);
    C.set(k, cArr[i]);
    S.set(k, sArr[i]);
    B.set(k, bArr[i]);
    L.set(k, lArr[i]);
    LProt.set(k, lpArr[i]);
    TotRisk.set(k, trArr[i]);
    Missing.set(k, missArr[i]);
  }
  return { P, C, S, B, L, LProt, TotRisk, Missing };
}
