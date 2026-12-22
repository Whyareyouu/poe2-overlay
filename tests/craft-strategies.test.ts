import { beforeAll, expect, test } from "vitest";
import { loadCatalog } from "../src/craft/store.mts";
import { itemState, rulesFor, currency, type ItemState } from "../src/craft/rules.mts";
import type { Condition, Objective } from "../src/craft/objective.mts";
import { planCraft, type CraftPlan } from "../src/craft/planner.mts";
import { compareStrategies } from "../src/craft/strategies.mts";
import {
  actionCost,
  lookupPrice,
  priceSheetFromBook,
  type PriceSheet,
} from "../src/craft/pricing.mts";
import {
  applyCommitStep,
  applyEditStep,
  applyUndoLastStep,
  createProposal,
  defaultSession,
  diffItems,
  inferActualConsumables,
  summarizeExpenses,
} from "../src/craft/session.mts";

let snapshot: ReturnType<typeof loadCatalog>;
beforeAll(() => {
  snapshot = loadCatalog("data/craft");
}, 20000);

function findBase(name: string) {
  const bases = snapshot.catalog.data.base_items;
  return Object.keys(bases).find((k) => bases[k].name === name)!;
}

function stubPlan(id: string, overrides: Partial<CraftPlan>): CraftPlan {
  return {
    id,
    name: id,
    description: id,
    version: "1.0",
    catalogPatch: "1.0.0.5.3",
    nextStep: {
      kind: "action",
      actionId: currency("CurrencyAddModToRare"),
      name: id,
      omens: [],
      omenNames: [],
      consumables: [currency("CurrencyAddModToRare")],
      expectedEffect: id,
      stepCost: { knownCost: 1, missingItems: [], complete: true, items: [] },
      stepChance: 0.2,
      stepProgress: 0.3,
      risk: { loseCondition: 0, brick: 0, total: 0 },
      source: "community_weights",
    },
    branches: [],
    stopCondition: "stop",
    deviationAdvice: "recalc",
    attemptSuccess: 0.2,
    ci: { low: 0.15, high: 0.25, center: 0.2 },
    runs: 1000,
    completed: 1000,
    unfinished: 0,
    successes: 200,
    source: "simulation",
    risk: { loseCondition: 0, brick: 0, total: 0 },
    wantedRate: 0,
    unwantedRate: 0,
    expectedSteps: 2,
    cost: {
      stepCost: 1,
      attemptCost: 10,
      expectedTotalCost: 50,
      expectedToStop: 10,
      complete: true,
      missingItems: [],
      baseIncluded: true,
    },
    restartsAllowed: true,
    accuracyLabel: "оценка симуляцией",
    limitations: [],
    ...overrides,
  };
}

test("four strategies compare without budget, prune dominated plans, and reject unpriced cheapest claims", () => {
  const cheapRisky = stubPlan("cheap-risky", {
    attemptSuccess: 0.25,
    risk: { loseCondition: 0.4, brick: 0, total: 0.4 },
    cost: {
      stepCost: 1,
      attemptCost: 5,
      expectedTotalCost: 20,
      expectedToStop: 5,
      complete: true,
      missingItems: [],
      baseIncluded: true,
    },
  });
  const highChance = stubPlan("high-chance", {
    attemptSuccess: 0.6,
    risk: { loseCondition: 0.2, brick: 0, total: 0.2 },
    cost: {
      stepCost: 20,
      attemptCost: 48,
      expectedTotalCost: 80,
      expectedToStop: 48,
      complete: true,
      missingItems: [],
      baseIncluded: true,
    },
  });
  const safeLow = stubPlan("safe-low", {
    attemptSuccess: 0.15,
    risk: { loseCondition: 0, brick: 0, total: 0 },
    cost: {
      stepCost: 2,
      attemptCost: 9,
      expectedTotalCost: 60,
      expectedToStop: 9,
      complete: true,
      missingItems: [],
      baseIncluded: true,
    },
  });
  const balanced = stubPlan("balanced-mid", {
    attemptSuccess: 0.45,
    risk: { loseCondition: 0.1, brick: 0, total: 0.1 },
    cost: {
      stepCost: 10,
      attemptCost: 20,
      expectedTotalCost: 42,
      expectedToStop: 20,
      complete: true,
      missingItems: [],
      baseIncluded: true,
    },
  });
  const dominated = stubPlan("dominated", {
    attemptSuccess: 0.1,
    risk: { loseCondition: 0.5, brick: 0, total: 0.5 },
    cost: {
      stepCost: 50,
      attemptCost: 50,
      expectedTotalCost: 500,
      expectedToStop: 50,
      complete: true,
      missingItems: [],
      baseIncluded: true,
    },
  });
  // Missing prices with knownCost = 0 must NEVER be crowned economical!
  const unpriced = stubPlan("unpriced", {
    attemptSuccess: 0.2,
    risk: { loseCondition: 0.3, brick: 0, total: 0.3 },
    cost: {
      stepCost: 0,
      attemptCost: 0,
      expectedTotalCost: 0,
      expectedToStop: 0,
      complete: false,
      missingItems: ["Omen of Whittling"],
      baseIncluded: false,
    },
  });

  const cmp = compareStrategies([
    cheapRisky,
    highChance,
    safeLow,
    balanced,
    dominated,
    unpriced,
  ]);
  expect(cmp.budgetMode).toBe(false);
  expect(cmp.byStrategy.economical?.id).toBe("cheap-risky");
  expect(cmp.byStrategy.max_chance?.id).toBe("high-chance");
  expect(cmp.byStrategy.safe?.id).toBe("safe-low");
  expect(cmp.byStrategy.balanced?.id).toBe("balanced-mid");
  expect(cmp.all.find((p) => p.id === "dominated")?.pareto).toBe(false);
  expect(cmp.byStrategy.balanced?.deltas.length).toBeGreaterThan(0);

  // If ALL plans lack prices, economical must be undefined (not a false cheapest!).
  const allUnpriced = compareStrategies([unpriced]);
  expect(allUnpriced.byStrategy.economical).toBeUndefined();
  expect(allUnpriced.notes.some((n) => n.includes("неизвестными ценами"))).toBe(
    true,
  );
});

test("deferred budget mode prefers Route A (67.2%) over Route B (64.0%) for max_chance", () => {
  const routeA = stubPlan("A", {
    attemptSuccess: 0.2,
    cost: {
      stepCost: 20,
      attemptCost: 20,
      expectedTotalCost: 100,
      expectedToStop: 20,
      complete: true,
      missingItems: [],
      baseIncluded: true,
      budget: {
        budget: 100,
        attempts: 5,
        budgetSuccess: 0.67232,
        exhaustionChance: 0.32768,
        successfulMeanCost: 50,
        successfulP50Cost: 40,
      },
    },
  });
  const routeB = stubPlan("B", {
    attemptSuccess: 0.4,
    cost: {
      stepCost: 50,
      attemptCost: 50,
      expectedTotalCost: 125,
      expectedToStop: 50,
      complete: true,
      missingItems: [],
      baseIncluded: true,
      budget: {
        budget: 100,
        attempts: 2,
        budgetSuccess: 0.64,
        exhaustionChance: 0.36,
        successfulMeanCost: 65,
        successfulP50Cost: 50,
      },
    },
  });
  const cmp = compareStrategies([routeA, routeB], { budgetMode: true });
  expect(cmp.byStrategy.max_chance?.id).toBe("A");
});

test("confirmed expense accounting: 3 orbs confirmed instead of 1, idempotent re-import, league separation, manual offline pricing", () => {
  const bootsId = findBase("Rawhide Boots");
  const r = rulesFor(snapshot.catalog, bootsId);
  const leagueA = priceSheetFromBook(
    {
      League: "LeagueA",
      Leagues: ["LeagueA", "LeagueB"],
      Rates: { exalted: 1, chaos: 10, divine: 200 },
      Prices: { "Exalted Orb": 1, "Chaos Orb": 10 },
      Updated: 1700000000,
      Stale: false,
    },
    { manual: { "Orb of Annulment": 14 }, basePrice: 5 },
  );

  // Offline manual price works without Trade or network.
  const costAnnul = actionCost(r, leagueA, [currency("CurrencyRemoveMod")]);
  expect(costAnnul.complete).toBe(true);
  expect(costAnnul.knownCost).toBe(14);

  const session0 = defaultSession(bootsId, snapshot.catalog.data.manifest.patch, "LeagueA");
  const before: ItemState = itemState.parse({
    baseId: bootsId,
    ilvl: 82,
    rarity: "Rare",
    affixes: [{ modId: "FireResist6", values: [34] }],
  });
  const after: ItemState = itemState.parse({
    baseId: bootsId,
    ilvl: 82,
    rarity: "Rare",
    affixes: [
      { modId: "FireResist6", values: [34] },
      { modId: "ColdResist6", values: [33] },
    ],
  });
  const s1 = { ...session0, item: before };

  // Helper proposes 1 Exalted Orb; player actually used 3 and edits quantity to 3.
  const proposal = createProposal(r, s1, after, leagueA, {
    operationId: "op-exalt-1",
    actionLabel: "Exalted Orb",
    plannedConsumables: [currency("CurrencyAddModToRare")],
  });
  expect(proposal.proposed).toHaveLength(1);
  expect(proposal.proposed[0].quantity).toBe(1);

  const committed = applyCommitStep(s1, {
    operationId: proposal.operationId,
    expectedVersion: proposal.baseVersion,
    actionLabel: proposal.actionLabel,
    before: proposal.before,
    after: proposal.after,
    proposed: proposal.proposed,
    confirmed: [{ ...proposal.proposed[0], quantity: 3 }],
    league: leagueA.league,
    rates: leagueA.rates,
    calcVersion: "1.0",
  });
  expect(committed.ok).toBe(true);
  if (!committed.ok) return;
  expect(committed.session.steps).toHaveLength(1);
  expect(committed.session.steps[0].confirmed[0].quantity).toBe(3);

  // Re-importing the exact same item produces identical diff -> 0 proposed expenses!
  const repeatImport = createProposal(r, committed.session, after, leagueA, {
    operationId: "op-reimport",
    plannedConsumables: [currency("CurrencyAddModToRare")],
  });
  expect(repeatImport.diff.identical).toBe(true);
  expect(repeatImport.proposed).toHaveLength(0);

  // Replaying same operationId does NOT duplicate step!
  const replay = applyCommitStep(committed.session, {
    operationId: "op-exalt-1",
    expectedVersion: 1,
    actionLabel: proposal.actionLabel,
    before,
    after,
    proposed: proposal.proposed,
    confirmed: [{ ...proposal.proposed[0], quantity: 3 }],
    league: leagueA.league,
    rates: leagueA.rates,
    calcVersion: "1.0",
  });
  expect(replay.ok && replay.duplicated).toBe(true);
  if (replay.ok) expect(replay.session.steps).toHaveLength(1);

  // Stale version confirmation is rejected.
  const stale = applyCommitStep(committed.session, {
    operationId: "op-stale",
    expectedVersion: 1,
    actionLabel: "Stale",
    before,
    after,
    proposed: [],
    confirmed: [],
    league: leagueA.league,
    rates: leagueA.rates,
    calcVersion: "1.0",
  });
  expect(stale.ok).toBe(false);

  // Editing step changes total once.
  const edited = applyEditStep(committed.session, "op-exalt-1", [
    { ...proposal.proposed[0], quantity: 2 },
  ]);
  expect(edited.ok).toBe(true);
  if (!edited.ok) return;

  // Switching to LeagueB with different prices keeps historical total intact and labels current revaluation separately!
  const leagueB: PriceSheet = {
    ...leagueA,
    league: "LeagueB",
    market: { "Exalted Orb": 5 },
  };
  const totals = summarizeExpenses(edited.session.steps, leagueB);
  expect(totals.historicalKnown).toBe(2); // 2 × 1 Ex locked in LeagueA
  expect(totals.currentKnown).toBe(10); // 2 × 5 Ex revalued in LeagueB
  expect(totals.quantities[0].quantity).toBe(2);

  // End-to-end planner + strategy comparison on real boots works cleanly offline.
  const goal: Objective = [
    {
      priority: "required",
      count: 1,
      choices: [
        { kind: "mod", modId: "MovementVelocity5", minimum: [null], better: true },
      ] as Condition[],
    },
  ];
  const planned = planCraft(r, before, goal, leagueA, {
    samples: 60,
    verifySamples: 60,
  });
  const compared = compareStrategies(planned.plans);
  expect(compared.recommended.length).toBeGreaterThan(0);

  // Normalized lookup handles smart apostrophes and case differences.
  const normSheet = priceSheetFromBook(undefined, {
    manual: { "Artificer\u2019s Orb": 2.5 },
  });
  expect(lookupPrice(normSheet, "id", "Artificer's Orb").price).toBe(2.5);

  // Smart expense inference detects Chaos Orb when user replaced an affix despite planning Exalt.
  const afterChaos: ItemState = itemState.parse({
    baseId: bootsId,
    ilvl: 82,
    rarity: "Rare",
    affixes: [{ modId: "ColdResist6", values: [33] }],
  });
  const d = diffItems(r, before, afterChaos);
  const inferred = inferActualConsumables(r, before, afterChaos, d, [
    currency("CurrencyAddModToRare"),
  ]);
  expect(inferred).toEqual([currency("CurrencyRerollRare")]);

  // Undo last step restores item to `before` and empties steps.
  const undone = applyUndoLastStep(edited.session);
  expect(undone.ok).toBe(true);
  if (undone.ok) {
    expect(undone.session.steps).toHaveLength(0);
    expect(undone.session.item).toEqual(before);
  }
});
