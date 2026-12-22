import { beforeAll, expect, test } from "vitest";
import { loadCatalog } from "../src/craft/store.mts";
import { action } from "../src/craft/actions.mts";
import {
  currency,
  itemState,
  rulesFor,
  type ItemState,
} from "../src/craft/rules.mts";
import type { Condition, Objective } from "../src/craft/objective.mts";
import {
  canReachGoalByDivine,
  canonicalStateKey,
  isRedundantOmen,
  planCraft,
  solveExactGraph,
  type SmallGraphProblem,
} from "../src/craft/planner.mts";
import type { PriceSheet } from "../src/craft/pricing.mts";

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

const fixedPrices: Partial<PriceSheet> = {
  league: "Standard",
  updatedAt: 1700000000,
  rates: { exalted: 1, chaos: 10, divine: 200 },
  market: {
    "Orb of Transmutation": 0.1,
    "Orb of Augmentation": 0.1,
    "Regal Orb": 1,
    "Orb of Alchemy": 1,
    "Exalted Orb": 1,
    "Chaos Orb": 10,
    "Orb of Annulment": 15,
    "Divine Orb": 200,
    "Fracturing Orb": 150,
  },
  basePrice: 5,
};

test("exact small-graph solver matches exhaustive enumeration across objectives", () => {
  // Start -> Action A (cost 2: 30% win, 50% mid -> fix(cost 3: 40% win, 60% fail), 20% fail) => 50% win, 3.5 cost
  // Start -> Action B (cost 1: 20% win, 80% fail, risk 0) => 20% win, 1.0 cost (cost/success = 5.0 vs A's 7.0)
  const graph: SmallGraphProblem = {
    start: "start",
    goalStates: new Set(["win"]),
    maxDepth: 3,
    actionsFor: (state) => {
      if (state === "start") {
        return [
          {
            id: "A",
            label: "Route A",
            cost: 2,
            outcomes: [
              { nextState: "win", probability: 0.3 },
              { nextState: "mid", probability: 0.5 },
              { nextState: "fail", probability: 0.2, lost: true },
            ],
          },
          {
            id: "B",
            label: "Route B",
            cost: 1,
            outcomes: [
              { nextState: "win", probability: 0.2 },
              { nextState: "fail", probability: 0.8 },
            ],
          },
        ];
      }
      if (state === "mid") {
        return [
          {
            id: "fix",
            label: "Fix",
            cost: 3,
            outcomes: [
              { nextState: "win", probability: 0.4 },
              { nextState: "fail", probability: 0.6, lost: true },
            ],
          },
        ];
      }
      return [];
    },
  };

  const maxChance = solveExactGraph(graph, "max_chance");
  expect(maxChance.bestAction).toBe("A");
  expect(maxChance.success).toBeCloseTo(0.5, 10);
  expect(maxChance.expectedCost).toBeCloseTo(3.5, 10);

  const minCost = solveExactGraph(graph, "min_cost");
  // Cost/success: B = 1/0.2 = 5, A = 3.5/0.5 = 7 -> B is cheaper per success!
  expect(minCost.bestAction).toBe("B");
  expect(minCost.success).toBeCloseTo(0.2, 10);

  const minRisk = solveExactGraph(graph, "min_risk");
  expect(minRisk.bestAction).toBe("B");
  expect(minRisk.risk).toBe(0);
});

test("already-met item stops with zero cost; blocked, unknown, and timeout are distinct", () => {
  const bow = makeItem("Obliterator Bow", {
    quality: 20,
    affixes: [
      { modId: "LocalAddedPhysicalDamage9", values: [30, 60] },
      { modId: "LocalIncreasedPhysicalDamagePercent8", values: [170] },
      { modId: "LocalIncreasedAttackSpeed5", values: [19] },
    ],
  });
  const bowRules = rulesFor(snapshot.catalog, bow.baseId);
  const bowGoal: Objective = [
    reqGroup([total("pdps", 500)]),
    reqGroup([mod("LocalIncreasedAttackSpeed4", [15])]),
  ];

  // 1. Met -> cost 0, stop
  const metRes = planCraft(bowRules, bow, bowGoal, fixedPrices);
  expect(metRes.status).toBe("met");
  expect(metRes.plans).toHaveLength(1);
  expect(metRes.plans[0].nextStep.kind).toBe("stop");
  expect(metRes.plans[0].cost.stepCost).toBe(0);
  expect(metRes.plans[0].cost.expectedTotalCost).toBe(0);

  // 2. Unknown -> unidentified item must NOT treat unknown slots as empty
  const unidRes = planCraft(
    bowRules,
    { ...bow, unidentified: true, affixes: [] },
    bowGoal,
    fixedPrices,
  );
  expect(unidRes.status).toBe("unknown");
  expect(unidRes.missingData).toContain("unidentified");

  // 3. Blocked -> fractured lower tier blocks required T2+ speed
  const blockedBow = makeItem("Obliterator Bow", {
    affixes: [
      { modId: "LocalIncreasedAttackSpeed1", values: [7], fractured: true },
    ],
  });
  const blockedRes = planCraft(bowRules, blockedBow, bowGoal, fixedPrices);
  expect(blockedRes.status).toBe("blocked");
  expect(blockedRes.plans).toHaveLength(0);

  // 4. Partial -> node/timeout limit clearly distinguished from blocked
  const normalBoots = makeItem("Rawhide Boots", {
    rarity: "Normal",
    affixes: [],
  });
  const bootsRules = rulesFor(snapshot.catalog, normalBoots.baseId);
  const bootsGoal: Objective = [reqGroup([mod("MovementVelocity5")])];
  const limited = planCraft(bootsRules, normalBoots, bootsGoal, fixedPrices, {
    maxNodes: 50,
    timeoutMs: 50,
    samples: 40,
    verifySamples: 40,
  });
  expect(["planned", "partial"]).toContain(limited.status);
  expect(limited.status).not.toBe("blocked");
});

test("every planned action is legal on replay and preparatory Normal->Magic/Rare steps are preserved", () => {
  const normalBoots = makeItem("Rawhide Boots", {
    rarity: "Normal",
    affixes: [],
  });
  const bootsRules = rulesFor(snapshot.catalog, normalBoots.baseId);
  const goal: Objective = [
    reqGroup([mod("MovementVelocity5")]),
    reqGroup([total("fire", 30)]),
  ];

  const res = planCraft(bootsRules, normalBoots, goal, fixedPrices, {
    samples: 80,
    verifySamples: 100,
    maxDepth: 5,
    seed: 123,
  });
  expect(["planned", "partial"]).toContain(res.status);
  expect(res.plans.length).toBeGreaterThan(0);

  // Replay every proposed first action against rules engine to guarantee legality!
  for (const plan of res.plans) {
    expect(plan.nextStep.kind).toBe("action");
    const replay = action(bootsRules, normalBoots, {
      id: plan.nextStep.actionId!,
      omens: plan.nextStep.omens,
    });
    expect(["ready", "applied", "terminal"]).toContain(replay.status);
    expect(plan.branches.length).toBeGreaterThan(0);
  }

  // Verify excluded consumables are never proposed.
  const noAlch = planCraft(bootsRules, normalBoots, goal, fixedPrices, {
    excludedConsumables: [currency("CurrencyUpgradeToRare")],
    samples: 60,
    verifySamples: 60,
  });
  for (const plan of noAlch.plans) {
    expect(plan.nextStep.actionId).not.toBe(currency("CurrencyUpgradeToRare"));
  }

  // Verify missing basePrice flags incomplete pricing rather than pretending restart is free!
  const noBasePrice = planCraft(
    bootsRules,
    normalBoots,
    goal,
    { ...fixedPrices, basePrice: undefined },
    { samples: 60, verifySamples: 60 },
  );
  expect(noBasePrice.plans.length).toBeGreaterThan(0);
  expect(
    noBasePrice.plans.some(
      (p) => !p.cost.complete && p.cost.missingItems.some((m) => m.includes("Rawhide Boots")),
    ),
  ).toBe(true);
});

test("canonical state key preserves affix families rather than collapsing by count", () => {
  const a = makeItem("Rawhide Boots", {
    rarity: "Rare",
    affixes: [{ modId: "FireResist6", values: [34] }],
  });
  const b = makeItem("Rawhide Boots", {
    rarity: "Rare",
    affixes: [{ modId: "ColdResist6", values: [34] }],
  });
  expect(canonicalStateKey(a, false)).not.toBe(canonicalStateKey(b, false));
  expect(
    canonicalStateKey(a, true),
  ).not.toBe(
    canonicalStateKey(
      { ...a, affixes: [{ modId: "FireResist6", values: [31] }] },
      true,
    ),
  );
});

// ---- Audit regressions (algorithm.md §2A, §2B, §3 P0-P2, §4) ----

test("Repro A: Fracturing Orb 25% irreversible brick risk is preserved across the entire route (never 0%)", () => {
  const boots = makeItem("Rawhide Boots", {
    rarity: "Rare",
    affixes: [
      { modId: "IncreasedLife1", values: [10] },
      { modId: "IncreasedMana1", values: [10] },
      { modId: "Dexterity1", values: [5] },
      { modId: "FireResist1", values: [6] },
    ],
  });
  const r = rulesFor(snapshot.catalog, boots.baseId);
  const goal: Objective = [reqGroup([mod("IncreasedLife8")])];
  const allowed = new Set([
    currency("CurrencyFractureRare"),
    currency("CurrencyRerollRare"),
  ]);
  const excluded = Object.keys(snapshot.catalog.consumables).filter(
    (id) => !allowed.has(id),
  );

  const res = planCraft(r, boots, goal, fixedPrices, {
    excludedConsumables: excluded,
    maxDepth: 2,
    samples: 40,
    verifySamples: 40,
    timeoutMs: 10000,
    seed: 17,
  });
  const fracPlans = res.plans.filter(
    (p) => p.nextStep.actionId === currency("CurrencyFractureRare"),
  );
  expect(fracPlans.length).toBeGreaterThan(0);
  for (const p of fracPlans) {
    expect(p.nextStep.risk.brick).toBeCloseTo(0.25, 10);
    expect(p.risk.brick).toBeGreaterThanOrEqual(0.25 - 1e-9);
    expect(p.risk.total).toBeGreaterThanOrEqual(0.25 - 1e-9);
    expect(p.exactFirstStepBrick).toBeCloseTo(0.25, 10);
    // Branches must explicitly surface the bricked outcome!
    expect(
      p.branches.some((b) => b.condition.toLowerCase().includes("заблокирована")),
    ).toBe(true);
  }
});

test("Repro B: Revealed desecration options are ranked without guessed weights; Echoes declined when a choice meets goal", () => {
  const boots = makeItem("Rawhide Boots", {
    rarity: "Rare",
    affixes: [
      { modId: "IncreasedLife1", values: [10] },
      { modId: "IncreasedMana1", values: [10] },
      { modId: "Dexterity1", values: [5] },
      { modId: "FireResist1", values: [6] },
    ],
    hidden: {
      side: "prefix",
      minimum: 0,
      options: ["MovementVelocity5", "LocalIncreasedEvasionRatingPercent1", "MovementVelocity1"],
      reroll: true,
    },
  });
  const r = rulesFor(snapshot.catalog, boots.baseId);
  const goal: Objective = [reqGroup([mod("MovementVelocity5")])];

  // 1. One option meets the goal -> planCraft returns planned, picks MovementVelocity5, declines Echoes reroll!
  const withHit = planCraft(r, boots, goal, fixedPrices);
  expect(withHit.status).toBe("planned");
  expect(withHit.revealDecision?.hasSufficientOption).toBe(true);
  expect(withHit.revealDecision?.recommendReroll).toBe(false);
  expect(withHit.plans[0].nextStep.actionId).toBe("choose");
  expect(withHit.plans[0].nextStep.outcomes).toEqual(["MovementVelocity5"]);
  expect(withHit.plans[0].attemptSuccess).toBe(1);
  expect(withHit.plans.some((p) => p.nextStep.actionId === "reroll")).toBe(false);

  // 2. None of the 3 options meets the goal -> still ranks the 3 choices & offers Echoes reroll + Light cost!
  const noHitBoots: ItemState = {
    ...boots,
    hidden: {
      side: "prefix",
      minimum: 0,
      options: ["LocalIncreasedEvasionRatingPercent1", "LocalIncreasedEvasionRatingPercent2", "MovementVelocity1"],
      reroll: true,
    },
  };
  const noHit = planCraft(r, noHitBoots, goal, {
    ...fixedPrices,
    market: {
      ...fixedPrices.market,
      "Omen of Light": 40,
      "Omen of Sinistral Annulment": 10,
    },
  });
  expect(noHit.status).toBe("planned");
  expect(noHit.revealDecision?.hasSufficientOption).toBe(false);
  expect(noHit.revealDecision?.recommendReroll).toBe(true);
  expect(noHit.plans.some((p) => p.nextStep.actionId === "reroll")).toBe(true);
  expect(noHit.plans.some((p) => p.nextStep.actionId === "choose")).toBe(true);
});

test("P1-5 Premature Divine fixed; P2 protect excludes Hysteria; non-restartable p<1 sets expectedTotalCost=null; owned-base budget = 2 attempts; Flux & redundant omen pruning", () => {
  // 1. Premature Divine: 6-affix item has Life T8 low roll but is MISSING required FireResist8 -> Divine NOT allowed!
  const fullBoots = makeItem("Rawhide Boots", {
    rarity: "Rare",
    affixes: [
      { modId: "IncreasedLife8", values: [120] },
      { modId: "IncreasedMana1", values: [10] },
      { modId: "MovementVelocity5", values: [30] },
      { modId: "Dexterity1", values: [5] },
      { modId: "ColdResist1", values: [6] },
      { modId: "LightningResist1", values: [6] },
    ],
  });
  const r = rulesFor(snapshot.catalog, fullBoots.baseId);
  const twoGroupGoal: Objective = [
    reqGroup([mod("IncreasedLife8", [130], false)]),
    reqGroup([mod("FireResist8")]),
  ];
  expect(canReachGoalByDivine(r, fullBoots, twoGroupGoal)).toBe(false);
  // Once FireResist8 IS present (even with low roll), max rolls satisfy both -> Divine IS allowed!
  const readyForDivine: ItemState = {
    ...fullBoots,
    affixes: [
      ...fullBoots.affixes.slice(0, 5),
      { modId: "FireResist8", values: [41] },
    ],
  };
  expect(
    canReachGoalByDivine(r, readyForDivine, [
      reqGroup([mod("IncreasedLife8", [130], false)]),
      reqGroup([mod("FireResist8", [44], false)]),
    ]),
  ).toBe(true);

  // 2. P2 `protect: true` excludes Hysteria BEFORE ranking on 0P/3S boots!
  const boots3S = makeItem("Rawhide Boots", {
    rarity: "Rare",
    affixes: [
      { modId: "FireResist6", values: [34] },
      { modId: "ColdResist6", values: [34] },
      { modId: "Dexterity1", values: [5] },
    ],
  });
  const protGoal: Objective = [
    reqGroup([mod("MovementVelocity5")]),
    { ...reqGroup([mod("FireResist6")]), protect: true },
    { ...reqGroup([mod("ColdResist6")]), protect: true },
  ];
  const protPlan = planCraft(
    r,
    boots3S,
    protGoal,
    {
      ...fixedPrices,
      market: {
        ...fixedPrices.market,
        "Exalted Orb": 2,
        "Greater Exalted Orb": 4,
        "Perfect Exalted Orb": 6,
        "Essence of Hysteria": 5,
      },
      basePrice: 8,
    },
    { maxDepth: 1, samples: 40, verifySamples: 40, budget: 12 },
  );
  expect(protPlan.status).toBe("planned");
  expect(
    protPlan.plans.some(
      (p) =>
        p.nextStep.actionId === currency("CurrencyCorruptedEssenceHysteria"),
    ),
  ).toBe(false);
  // Redundant Sinistral Exaltation is pruned when suffixes are full!
  expect(
    isRedundantOmen(r, boots3S, currency("CurrencyAddModToRare"), [
      currency("OmenOnExaltAddPrefixes"),
    ]),
  ).toBe(true);
  expect(
    protPlan.plans.some((p) =>
      p.nextStep.omens.includes(currency("OmenOnExaltAddPrefixes")),
    ),
  ).toBe(false);
  // Budget with already-owned 1st base: step=2, base=8, budget=12 -> 2 attempts (not 1)!
  const exaltPlan = protPlan.plans.find(
    (p) => p.nextStep.actionId === currency("CurrencyAddModToRare"),
  )!;
  expect(exaltPlan.cost.budget?.attempts).toBe(2);

  // 3. Non-restartable item with p < 1 -> expectedTotalCost is null!
  const noRestart = planCraft(
    r,
    boots3S,
    protGoal,
    { ...fixedPrices, market: { ...fixedPrices.market, "Exalted Orb": 2 } },
    { maxDepth: 1, allowRestart: false },
  );
  const nrExalt = noRestart.plans.find(
    (p) => p.nextStep.actionId === currency("CurrencyAddModToRare"),
  )!;
  expect(nrExalt.attemptSuccess).toBeLessThan(1);
  expect(nrExalt.cost.expectedTotalCost).toBeNull();
  expect(nrExalt.limitations.some((l) => l.includes("Перезапуск отключён"))).toBe(
    true,
  );

  // 4. Planner finds deterministic Chilling Flux for FireResist7 -> ColdResist7!
  const bootsFire = makeItem("Rawhide Boots", {
    rarity: "Rare",
    affixes: [{ modId: "FireResist7", values: [38] }],
  });
  const fluxPlan = planCraft(
    r,
    bootsFire,
    [reqGroup([mod("ColdResist7")])],
    {
      ...fixedPrices,
      market: { ...fixedPrices.market, "Chilling Flux": 3 },
    },
    { maxDepth: 2, samples: 40, verifySamples: 40 },
  );
  const chillRoute = fluxPlan.plans.find(
    (p) => p.nextStep.actionId === currency("CurrencyArcaneFluxCold"),
  );
  expect(chillRoute).toBeDefined();
  expect(chillRoute?.attemptSuccess).toBe(1);
  expect(chillRoute?.risk.total).toBe(0);

  // 5. Horizon statistics: depth-limited multi-step plans report completed, unfinished,
  // horizonSuccess, and unfinishedBounds consistently.
  const normalBoots = makeItem("Rawhide Boots", { rarity: "Normal", affixes: [] });
  const multiGoal: Objective = [
    reqGroup([mod("MovementVelocity6")]),
    reqGroup([mod("FireResist8")]),
  ];
  const cut = planCraft(r, normalBoots, multiGoal, fixedPrices, {
    maxDepth: 2,
    samples: 40,
    verifySamples: 60,
    seed: 17,
  });
  expect(cut.plans.length).toBeGreaterThan(0);
  for (const p of cut.plans) {
    expect(p.runs).toBe(p.completed + p.unfinished + (p.unknownRuns ?? 0));
    expect(p.horizonSuccess).toBeCloseTo(
      p.runs > 0 ? p.successes / p.runs : 0,
      10,
    );
    if (p.unfinished > 0 || (p.unknownRuns ?? 0) > 0) {
      expect(p.unfinishedBounds).toBeDefined();
      expect(p.unfinishedBounds!.low).toBeLessThanOrEqual(
        p.unfinishedBounds!.high,
      );
    }
  }
});

test("MDP eliminates survivorship bias on 3P/2S boots, solves 4-mod crafts with exact >0% odds, supports interval weights on rings, auxiliary rune shortcuts, and static total reachability", () => {
  const fullPrices: Partial<PriceSheet> = {
    ...fixedPrices,
    market: {
      ...fixedPrices.market,
      "Greater Orb of Transmutation": 1,
      "Perfect Orb of Transmutation": 5,
      "Greater Orb of Augmentation": 1,
      "Perfect Orb of Augmentation": 5,
      "Greater Regal Orb": 5,
      "Perfect Regal Orb": 20,
      "Greater Exalted Orb": 5,
      "Perfect Exalted Orb": 25,
      "Greater Chaos Orb": 30,
      "Perfect Chaos Orb": 100,
      "Omen of Sinistral Exaltation": 15,
      "Omen of Dextral Exaltation": 15,
      "Omen of Greater Exaltation": 20,
      "Omen of Sinistral Annulment": 30,
      "Omen of Dextral Annulment": 30,
      "Omen of Whittling": 80,
      "Omen of Sinistral Erasure": 60,
      "Omen of Dextral Erasure": 60,
      "Blazing Flux": 2,
      "Chilling Flux": 2,
      "Crackling Flux": 2,
      "Desert Rune": 0.5,
      "Artificer's Orb": 2,
    },
    basePrice: 10,
  };

  // 1. Survivorship bias regression: 3P/2S boots needing FireResist8 must NEVER crown Blazing Flux as 100% winner!
  const bid = findBase("Rawhide Boots");
  const r = rulesFor(snapshot.catalog, bid);
  const minVals = (id: string) => r.mods[id].stats.map((s) => s.min);
  const boots3p2s = itemState.parse({
    baseId: bid,
    rarity: "Rare",
    ilvl: 82,
    affixes: [
      { modId: "MovementVelocity6", values: minVals("MovementVelocity6") },
      { modId: "IncreasedLife8", values: minVals("IncreasedLife8") },
      { modId: "IncreasedMana1", values: minVals("IncreasedMana1") },
      { modId: "ColdResist7", values: minVals("ColdResist7") },
      { modId: "LightningResist7", values: minVals("LightningResist7") },
    ],
  });
  const res3p2s = planCraft(
    r,
    boots3p2s,
    [
      reqGroup([mod("MovementVelocity6")]),
      reqGroup([mod("IncreasedLife8")]),
      reqGroup([mod("FireResist8")]),
    ],
    fullPrices,
  );
  expect(res3p2s.status).toBe("planned");
  expect(res3p2s.desecrationGuide).toBeDefined();
  const fluxWinner = res3p2s.plans.find(
    (p) =>
      p.nextStep.actionId === currency("CurrencyArcaneFluxFire") &&
      p.attemptSuccess >= 0.99,
  );
  expect(fluxWinner).toBeUndefined();
  expect(
    res3p2s.plans.some(
      (p) =>
        p.solverKind === "mdp" &&
        p.nextStep.actionId?.includes("CurrencyAddModToRare"),
    ),
  ).toBe(true);

  // 2. Rare 4-mod goal from Normal Boots solves analytically via MDP with strictly positive odds & finite expected cost!
  const normalBoots = itemState.parse({ baseId: bid, rarity: "Normal", ilvl: 82 });
  const res4mod = planCraft(
    r,
    normalBoots,
    [
      reqGroup([mod("MovementVelocity6")]),
      reqGroup([mod("IncreasedLife7")]),
      reqGroup(
        [mod("FireResist7"), mod("ColdResist7"), mod("LightningResist7")],
        2,
      ),
    ],
    fullPrices,
  );
  expect(res4mod.status).toBe("planned");
  expect(
    res4mod.plans.some(
      (p) =>
        p.solverKind === "mdp" &&
        p.attemptSuccess > 0 &&
        p.cost.expectedTotalCost !== null &&
        p.cost.complete &&
        (p.stepsPreview?.length ?? 0) >= 2,
    ),
  ).toBe(true);

  // 3. Partial-weight Gold Ring works via honest interval weight estimation!
  const ringId = findBase("Gold Ring");
  const rRing = rulesFor(snapshot.catalog, ringId);
  const imp = rRing.b.base.implicits[0];
  const ring = itemState.parse({
    baseId: ringId,
    rarity: "Rare",
    ilvl: 82,
    implicitValues: { [imp]: [rRing.mods[imp].stats[0].min] },
    affixes: [{ modId: "IncreasedLife5", values: [rRing.mods.IncreasedLife5.stats[0].min] }],
  });
  const resRing = planCraft(
    rRing,
    ring,
    [reqGroup([mod("FireResist7")])],
    fullPrices,
  );
  expect(resRing.status).toBe("planned");
  expect(
    resRing.plans.some(
      (p) =>
        p.source === "interval_weights" &&
        p.accuracyLabel === "интервальная оценка" &&
        (p.missingWeightMods?.length ?? 0) > 0 &&
        p.attemptSuccess > 0,
    ),
  ).toBe(true);

  // 4. Deterministic Auxiliary Rune shortcut solves Boots 31% Fire + 1 Socket -> Fire >= 40 at 100% / 0% risk!
  const socketBoots = itemState.parse({
    baseId: bid,
    rarity: "Rare",
    ilvl: 82,
    sockets: 1,
    affixes: [{ modId: "FireResist6", values: [31] }],
  });
  const resAux = planCraft(
    r,
    socketBoots,
    [reqGroup([total("fire", 40)])],
    fullPrices,
  );
  expect(resAux.status).toBe("planned");
  const runePlan = resAux.plans.find((p) => p.solverKind === "auxiliary");
  expect(runePlan).toBeDefined();
  expect(runePlan?.attemptSuccess).toBe(1);
  expect(runePlan?.risk.total).toBe(0);
  expect(runePlan?.cost.stepCost).toBeCloseTo(0.5, 5);

  // 5. Provably impossible total goal (pDPS >= 5000 on bow) is immediately rejected as blocked!
  const bow = makeItem("Obliterator Bow", { rarity: "Normal", ilvl: 82 });
  const rBow = rulesFor(snapshot.catalog, bow.baseId);
  const impossible = planCraft(
    rBow,
    bow,
    [reqGroup([total("pdps", 5000)])],
    fullPrices,
  );
  expect(impossible.status).toBe("blocked");
  expect(impossible.searchStats.exploredStates).toBe(0);

  // 6. Victim risk breakdown is populated for Annul/Fracture!
  const boots4 = itemState.parse({
    baseId: bid,
    rarity: "Rare",
    ilvl: 82,
    affixes: [
      { modId: "IncreasedLife1", values: [10] },
      { modId: "IncreasedMana1", values: [10] },
      { modId: "Dexterity1", values: [5] },
      { modId: "FireResist1", values: [6] },
    ],
  });
  const fracRes = planCraft(
    r,
    boots4,
    [reqGroup([mod("IncreasedLife8")])],
    fullPrices,
  );
  const fracPlan = fracRes.plans.find(
    (p) => p.nextStep.actionId === currency("CurrencyFractureRare"),
  );
  expect(fracPlan?.nextStep.victims?.length).toBe(4);
  expect(
    fracPlan?.nextStep.victims?.some(
      (v) => v.modId === "IncreasedLife1" && v.verdict === "brick",
    ),
  ).toBe(true);
});
