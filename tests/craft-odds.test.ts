import { beforeAll, expect, test } from "vitest";
import { loadCatalog } from "../src/craft/store.mts";
import { currency, itemState, rulesFor, type ItemState } from "../src/craft/rules.mts";
import type { Condition, Objective } from "../src/craft/objective.mts";
import {
  actionOdds,
  budgetAttemptOdds,
  distribution,
  evaluateBranchTree,
  expectedRepeatCost,
  formatZeroSuccesses,
  oddsTable,
  simulateBranchTree,
  simulateBudgetTree,
  unfinishedBounds,
  weightedStepOdds,
  wilsonInterval,
  type ChanceTreeNode,
} from "../src/craft/odds.mts";

let snapshot: ReturnType<typeof loadCatalog>;
beforeAll(() => {
  snapshot = loadCatalog("data/craft");
}, 20000);

function findBase(name: string) {
  const bases = snapshot.catalog.data.base_items;
  const id = Object.keys(bases).find((k) => bases[k].name === name);
  if (!id) throw Error("Base not found: " + name);
  return id;
}

function makeItem(name: string, fields: Partial<ItemState> = {}) {
  return itemState.parse({
    baseId: findBase(name),
    rarity: "Rare",
    ilvl: 82,
    ...fields,
  });
}

function mod(
  modId: string,
  minimum: (number | null)[] = [null],
  better = true,
): Condition {
  return { kind: "mod", modId, minimum, better };
}

function total(field: string, min: number): Condition {
  return { kind: "total", field, min };
}

function reqGroup(choices: Condition[], count = 1): Objective[number] {
  return { priority: "required", count, choices };
}

test("weighted step control example: 30% with weights 3:1 and 40% after exclusion", () => {
  const base = [
    {
      id: "target",
      weight: 3,
      rollRanges: [[31, 35] as [number, number]],
      passes: (v?: number[]) => (v?.[0] ?? 0) >= 34,
    },
    {
      id: "other",
      weight: 1,
      passes: () => false,
    },
  ];
  const full = weightedStepOdds(base);
  expect(full.status).toBe("exact");
  if (full.status !== "exact") return;
  expect(full.success).toBeCloseTo(0.3, 10);
  expect(full.totalProbability).toBeCloseTo(1.0, 10);

  const excluded = weightedStepOdds([
    base[0],
    { ...base[1], excluded: true },
  ]);
  expect(excluded.status).toBe("exact");
  if (excluded.status !== "exact") return;
  expect(excluded.success).toBeCloseTo(0.4, 10);
  expect(excluded.totalProbability).toBeCloseTo(1.0, 10);

  // Missing weight must return unknown and never normalize incomplete pool.
  const gap = weightedStepOdds([
    base[0],
    { id: "missing", weight: null, passes: () => false },
  ]);
  expect(gap.status).toBe("unknown");
});

test("branching attempt tree: 50% success and 3.5 Ex expected cost match Monte Carlo", () => {
  const tree: ChanceTreeNode = {
    kind: "step",
    label: "Первый шаг",
    cost: 2,
    branches: [
      { label: "Успех сразу", probability: 0.3, next: { kind: "success" } },
      {
        label: "Доработка",
        probability: 0.5,
        next: {
          kind: "step",
          label: "Исправление",
          cost: 3,
          branches: [
            { label: "Исправлено", probability: 0.4, next: { kind: "success" } },
            { label: "Неудача", probability: 0.6, next: { kind: "fail" } },
          ],
        },
      },
      { label: "Сброс", probability: 0.2, next: { kind: "fail" } },
    ],
  };

  const exact = evaluateBranchTree(tree);
  expect(exact.status).toBe("exact");
  if (exact.status !== "exact") return;
  expect(exact.success).toBeCloseTo(0.5, 10);
  expect(exact.expectedCost).toBeCloseTo(3.5, 10);
  expect(exact.totalProbability).toBeCloseTo(1.0, 10);

  // Deterministic independent Monte Carlo reproduction.
  const sim1 = simulateBranchTree(tree, { runs: 10000, seed: 2026 });
  const sim2 = simulateBranchTree(tree, { runs: 10000, seed: 2026 });
  expect(sim1.successes).toBe(sim2.successes);
  expect(sim1.completed).toBe(10000);
  expect(sim1.unfinished).toBe(0);
  expect(sim1.success).toBeGreaterThan(0.48);
  expect(sim1.success).toBeLessThan(0.52);
  expect(sim1.ci.low).toBeLessThanOrEqual(0.5);
  expect(sim1.ci.high).toBeGreaterThanOrEqual(0.5);
  expect(sim1.expectedCost).toBeGreaterThan(3.4);
  expect(sim1.expectedCost).toBeLessThan(3.6);
});

test("zero hits in 10,000 runs is not proven 0% and unfinished runs report separate bounds", () => {
  const ci = wilsonInterval(0, 10000);
  expect(ci.low).toBe(0);
  expect(ci.high).toBeGreaterThan(0.0003);
  expect(ci.high).toBeLessThan(0.0005);
  const label = formatZeroSuccesses(10000, ci);
  expect(label).toContain("0 из");
  expect(label).toContain("10");

  // Unfinished runs bounds [k/N, (k+u)/N].
  const bounds = unfinishedBounds(20, 10, 100);
  expect(bounds).toEqual({ low: 0.2, high: 0.3 });

  // Simulate tree that exceeds maxDepth to produce unfinished runs.
  const deep: ChanceTreeNode = {
    kind: "step",
    label: "Step 1",
    cost: 1,
    branches: [
      {
        label: "Continue",
        probability: 1,
        next: {
          kind: "step",
          label: "Step 2",
          cost: 1,
          branches: [{ label: "Win", probability: 1, next: { kind: "success" } }],
        },
      },
    ],
  };
  const cut = simulateBranchTree(deep, { runs: 100, maxDepth: 1, seed: 7 });
  expect(cut.unfinished).toBe(100);
  expect(cut.unfinishedBounds).toEqual({ low: 0, high: 1 });

  // Progress & cancellation support.
  let ticks = 0;
  const cancelled = simulateBranchTree(deep, {
    runs: 5000,
    maxDepth: 5,
    onProgress: () => ticks++,
    shouldCancel: () => ticks >= 2,
  });
  expect(cancelled.aborted).toBe(true);
  expect(cancelled.runs).toBeLessThan(5000);
});

test("deferred budget mode: 100 Ex control example (67.232% vs 64.0%) and variable-cost sim", () => {
  const routeA = budgetAttemptOdds(0.2, 20, 100);
  const routeB = budgetAttemptOdds(0.4, 50, 100);
  expect(routeA.attempts).toBe(5);
  expect(routeA.budgetSuccess).toBeCloseTo(0.67232, 5);
  expect(routeB.attempts).toBe(2);
  expect(routeB.budgetSuccess).toBeCloseTo(0.64, 5);
  expect(routeA.budgetSuccess).toBeGreaterThan(routeB.budgetSuccess);

  const tree: ChanceTreeNode = {
    kind: "step",
    label: "Attempt",
    cost: 20,
    branches: [
      { label: "Hit", probability: 0.2, next: { kind: "success" } },
      { label: "Miss", probability: 0.8, next: { kind: "fail" } },
    ],
  };
  const sim = simulateBudgetTree(tree, 100, { runs: 6000, seed: 99 });
  expect(sim.budgetSuccess).toBeGreaterThan(0.65);
  expect(sim.budgetSuccess).toBeLessThan(0.695);
  expect(sim.exhaustionChance).toBeCloseTo(1 - sim.budgetSuccess, 10);
  expect(sim.successfulCost.mean).not.toBeNull();
  expect(sim.successfulCost.mean!).toBeLessThan(sim.expectedSpent + 100);
});

test("cross-class single-step odds on real PoE 2 catalog without UI", () => {
  // 1. Boots: Magic with 1 suffix -> Augmentation adds prefix (exact weights sum to 100%).
  const boots = makeItem("Rawhide Boots", {
    rarity: "Magic",
    affixes: [{ modId: "FireResist6", values: [34] }],
  });
  const bootsRules = rulesFor(snapshot.catalog, boots.baseId);
  const bootsGoal: Objective = [reqGroup([mod("MovementVelocity5")])];
  const aug = actionOdds(bootsRules, boots, bootsGoal, {
    id: currency("CurrencyAddModToMagic"),
  });
  expect(aug.status).toBe("exact");
  if (aug.status === "exact" || aug.status === "estimate") {
    expect(aug.source).toBe("community_weights");
    expect(aug.success).toBeGreaterThan(0);
    expect(aug.success).toBeLessThan(1);
    expect(aug.risk.loseCondition).toBe(0);
  }

  // Exact value threshold on boots movement speed / fire resist via Chaos/Augment.
  const bootsRollGoal: Objective = [
    reqGroup([mod("FireResist6", [34], false)]),
  ];
  const bootsEmpty = makeItem("Rawhide Boots", {
    rarity: "Magic",
    affixes: [{ modId: "MovementVelocity5", values: [30] }],
  });
  const augFull = actionOdds(bootsRules, bootsEmpty, [reqGroup([mod("FireResist6", [null], false)])], {
    id: currency("CurrencyAddModToMagic"),
  });
  const augHighRoll = actionOdds(bootsRules, bootsEmpty, bootsRollGoal, {
    id: currency("CurrencyAddModToMagic"),
  });
  expect(augFull.status).toBe("exact");
  expect(augHighRoll.status).toBe("exact");
  if ("success" in augFull && "success" in augHighRoll) {
    // FireResist6 is 31..35 (5 rolls); >= 34 is 2/5 of the tier hit probability.
    expect(augHighRoll.success).toBeCloseTo(augFull.success * (2 / 5), 10);
  }

  // 2. Ring: missing suffix weights must NOT be normalized (returns unknown),
  // whereas Annul (uniform removal) and prefix-only Exalt work with exact odds.
  const ring = itemState.parse({
    baseId: "Metadata/Items/Rings/FourRing3",
    ilvl: 82,
    rarity: "Rare",
    implicitValues: { RingImplicitFireResistance1: [25] },
    affixes: [
      { modId: "FireResist6", values: [34] },
      { modId: "ColdResist6", values: [34] },
    ],
  });
  const ringRules = rulesFor(snapshot.catalog, ring.baseId);
  const twoOfThree: Objective = [
    reqGroup([total("fire", 30), total("cold", 30), total("lightning", 30)], 2),
  ];
  const exaltRingAll = actionOdds(ringRules, ring, twoOfThree, {
    id: currency("CurrencyAddModToRare"),
  });
  expect(exaltRingAll.status).toBe("unknown");
  if ("reason" in exaltRingAll) {
    expect(exaltRingAll.reason).toContain("Нет веса выпадения");
  }
  // Annul removes 1 of 2 affixes -> 100% chance to drop below 2 of 3 (fire implicit is 25 < 30).
  const annulRing = actionOdds(ringRules, ring, twoOfThree, {
    id: currency("CurrencyRemoveMod"),
  });
  expect(annulRing.status).toBe("exact");
  if ("success" in annulRing) {
    expect(annulRing.risk.loseCondition).toBeCloseTo(1, 10);
  }
  // Boots with complete weights: Exalt on Fire+Cold can roll Lightning too (3 of 3) and counts 2-of-3 once (100%).
  const bootsRes = makeItem("Rawhide Boots", {
    rarity: "Rare",
    affixes: [
      { modId: "FireResist6", values: [34] },
      { modId: "ColdResist6", values: [34] },
    ],
  });
  const exaltBoots = actionOdds(bootsRules, bootsRes, twoOfThree, {
    id: currency("CurrencyAddModToRare"),
  });
  expect(exaltBoots.status).toBe("exact");
  if ("success" in exaltBoots) {
    expect(exaltBoots.success).toBeCloseTo(1, 10);
    expect(exaltBoots.risk.loseCondition).toBe(0);
  }

  // 3. Bow: oddsTable across Rare Dualstring Bow returns ranked modelled actions and surfaces unmodelled gaps.
  const bow = makeItem("Dualstring Bow", {
    rarity: "Rare",
    affixes: [{ modId: "LocalAddedPhysicalDamage9", values: [30, 60] }],
  });
  const bowRules = rulesFor(snapshot.catalog, bow.baseId);
  const bowGoal: Objective = [
    reqGroup([mod("LocalIncreasedPhysicalDamagePercent7")]),
  ];
  const table = oddsTable(bowRules, bow, bowGoal, { includeUnmodelled: true });
  expect(table.rows.some((row) => row.modelled && "success" in row)).toBe(true);
  expect(table.rows.some((row) => !row.modelled && row.source === "gap")).toBe(
    true,
  );

  // Verify distribution sums to 100% on Shield class as well.
  const shield = makeItem("Splintered Tower Shield", {
    rarity: "Magic",
    affixes: [{ modId: "FireResist6", values: [32] }],
  });
  const shieldRules = rulesFor(snapshot.catalog, shield.baseId);
  const dist = distribution(shieldRules, "remove", ["FireResist6"]);
  expect(Array.isArray(dist)).toBe(true);
  if (Array.isArray(dist)) {
    expect(dist.reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
  }
});

test("Catalysing Exaltation returns unknown gap (never fake unweighted odds); Flux is exact; owned-base budget & salvage R match audit formulas", () => {
  // 1. Catalysing Exaltation gap check.
  const ring = makeItem("Breach Ring", {
    rarity: "Rare",
    quality: 20,
    catalyst: currency("CurrencyJewelleryQualityLife"),
    affixes: [{ modId: "FireResist6", values: [34] }],
  });
  const ringRules = rulesFor(snapshot.catalog, ring.baseId);
  const catOdds = actionOdds(
    ringRules,
    ring,
    [reqGroup([mod("IncreasedLife8")])],
    {
      id: currency("CurrencyAddModToRare"),
      omens: [currency("OmenOnExaltConsumeQuality")],
    },
  );
  expect(catOdds.status).toBe("unknown");

  // 2. Repro D boots: Exalted (44) vs Greater (21) vs Perfect (12) vs Hysteria (3) + protect risk!
  const boots = makeItem("Rawhide Boots", {
    rarity: "Rare",
    affixes: [
      { modId: "FireResist1", values: [6] },
      { modId: "ColdResist1", values: [6] },
      { modId: "Dexterity1", values: [5] },
    ],
  });
  const r = rulesFor(snapshot.catalog, boots.baseId);
  const goal30: Objective = [
    reqGroup([mod("MovementVelocity5")]),
    { ...reqGroup([mod("FireResist1")]), protect: true },
    { ...reqGroup([mod("ColdResist1")]), protect: true },
  ];
  const ex = actionOdds(r, boots, goal30, { id: currency("CurrencyAddModToRare") });
  const gr = actionOdds(r, boots, goal30, { id: currency("CurrencyAddModToRare2") });
  const pf = actionOdds(r, boots, goal30, { id: currency("CurrencyAddModToRare3") });
  const hy = actionOdds(r, boots, goal30, { id: currency("CurrencyCorruptedEssenceHysteria") });
  expect(ex.status === "exact" && ex.success).toBeCloseTo(2 / 44, 6);
  expect(gr.status === "exact" && gr.success).toBeCloseTo(2 / 21, 6);
  expect(pf.status === "exact" && pf.success).toBeCloseTo(2 / 12, 6);
  expect(hy.status === "exact" && hy.success).toBeCloseTo(1 / 3, 6);
  expect(hy.status === "exact" && hy.risk.loseProtected).toBeCloseTo(2 / 3, 6);

  // 3. Deterministic Flux odds = 100% success, 0% risk!
  const bootsFire = makeItem("Rawhide Boots", {
    rarity: "Rare",
    affixes: [{ modId: "FireResist7", values: [38] }],
  });
  const fluxOdds = actionOdds(
    r,
    bootsFire,
    [reqGroup([mod("ColdResist7")])],
    { id: currency("CurrencyArcaneFluxCold") },
  );
  expect(fluxOdds.status).toBe("exact");
  if ("success" in fluxOdds) {
    expect(fluxOdds.success).toBe(1);
    expect(fluxOdds.risk.total).toBe(0);
  }

  // 4. Owned-base budget: step=2, base=8, budget=12 -> 2 attempts (NOT 1)!
  const ownedBudget = budgetAttemptOdds(0.25, 2, 12, {
    firstAttemptOwned: true,
    replacementBaseCost: 8,
  });
  expect(ownedBudget.attempts).toBe(2);
  expect(ownedBudget.budgetSuccess).toBeCloseTo(1 - 0.75 * 0.75, 10);

  // 5. Repeat cost with salvage R: B=8, F=2, R=3, p=0.25 -> 31 (fresh) and 23 (owned 1st base)!
  expect(
    expectedRepeatCost({
      baseCost: 8,
      attemptCost: 2,
      missSalvage: 3,
      successRate: 0.25,
      firstOwned: false,
    }),
  ).toBeCloseTo(31, 10);
  expect(
    expectedRepeatCost({
      baseCost: 8,
      attemptCost: 2,
      missSalvage: 3,
      successRate: 0.25,
      firstOwned: true,
    }),
  ).toBeCloseTo(23, 10);

  // 6. Exact 2-mod Omen of Greater Exaltation + Perfect Exalted Orb odds (no Monte Carlo fallback!).
  const twoSlotBoots = makeItem("Rawhide Boots", {
    rarity: "Rare",
    ilvl: 82,
    affixes: [
      { modId: "FireResist6", values: [34] },
      { modId: "ColdResist6", values: [34] },
      { modId: "LightningResist6", values: [34] },
    ],
  });
  const twoPreGoal: Objective = [
    reqGroup([mod("MovementVelocity5")]),
    reqGroup([mod("IncreasedLife8")]),
  ];
  const perfDouble = actionOdds(
    r,
    twoSlotBoots,
    twoPreGoal,
    {
      id: currency("CurrencyAddModToRare3"),
      omens: [currency("OmenOnExaltAddTwoMods")],
    },
    { budget: 32, samples: 40, seed: 7 },
  );
  const baseDouble = actionOdds(
    r,
    twoSlotBoots,
    twoPreGoal,
    {
      id: currency("CurrencyAddModToRare"),
      omens: [currency("OmenOnExaltAddTwoMods")],
    },
    { budget: 32, samples: 40, seed: 7 },
  );
  expect(perfDouble.status).toBe("exact");
  expect(baseDouble.status).toBe("exact");
  if (perfDouble.status === "exact" && baseDouble.status === "exact") {
    expect(perfDouble.source).toBe("community_weights");
    expect(perfDouble.success).toBeGreaterThan(baseDouble.success * 4);
    expect(perfDouble.risk.total).toBe(0);
  }
});
