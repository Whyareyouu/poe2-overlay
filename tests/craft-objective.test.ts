import { beforeAll, expect, test } from "vitest";
import { readFileSync } from "node:fs";
import { loadCatalog } from "../src/craft/store.mts";
import { itemState, rulesFor, type ItemState } from "../src/craft/rules.mts";
import {
  evaluateGoal,
  type Condition,
  type Objective,
} from "../src/craft/objective.mts";
import { createBuilder } from "../src/craft/builder.mts";

let snapshot: ReturnType<typeof loadCatalog>;
let run: ReturnType<typeof createBuilder>;
beforeAll(() => {
  snapshot = loadCatalog("data/craft");
  run = createBuilder(snapshot);
}, 20000);
function item(name: string, fields: Partial<ItemState> = {}) {
  const bases = snapshot.catalog.data.base_items;
  const baseId = Object.keys(bases).find((id) => bases[id].name === name);
  return itemState.parse({ baseId, rarity: "Rare", ilvl: 82, ...fields });
}
function assess(source: ItemState, goal: Objective) {
  return evaluateGoal(rulesFor(snapshot.catalog, source.baseId), source, goal);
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
function group(
  choices: Condition[],
  count = 1,
  priority: Objective[number]["priority"] = "required",
) {
  return { choices, count, priority };
}
const bowGoal = [
  group([total("pdps", 500)]),
  group([mod("LocalIncreasedAttackSpeed4", [15])]),
  group([mod("Dexterity1")], 1, "unwanted"),
  group(
    [
      mod("LocalIncreasedCriticalStrikeChance6"),
      mod("LocalAddedPhysicalDamage9", [30, 60]),
    ],
    1,
    "wanted",
  ),
];

test("510 physical DPS and T1 speed satisfy both requirements despite an unwanted suffix", () => {
  const bow = item("Obliterator Bow", {
    quality: 20,
    affixes: [
      { modId: "LocalAddedPhysicalDamage9", values: [30, 60] },
      { modId: "LocalIncreasedPhysicalDamagePercent8", values: [170] },
      { modId: "LocalIncreasedAttackSpeed5", values: [19] },
      { modId: "Dexterity1", values: [6] },
    ],
  });
  expect(assess(bow, bowGoal)).toMatchObject({
    status: "met",
    values: { pdps: 510 },
    unwanted: 1,
    wanted: 1,
  });
  expect(assess({ ...bow, quality: 0 }, bowGoal)).toMatchObject({
    status: "pending",
  });
  const noSpeed = {
    ...bow,
    affixes: [
      { modId: "LocalAddedPhysicalDamage9", values: [32, 60] },
      { modId: "LocalIncreasedPhysicalDamagePercent8", values: [174] },
      {
        modId: "LocalIncreasedPhysicalDamagePercentAndAccuracyRating5",
        values: [45, 98],
      },
      bow.affixes[3],
    ],
  };
  expect(assess(noSpeed, bowGoal)).toMatchObject({
    status: "pending",
    values: { pdps: 510 },
    unwanted: 1,
  });
  expect(
    assess(bow, [group([mod("LocalAddedPhysicalDamage9", [31, 60])])]).status,
  ).toBe("pending");
  expect(
    assess(bow, [group([mod("LocalIncreasedAttackSpeed4", [15], false)])])
      .status,
  ).toBe("pending");
});

test("two of three counts distinct resistance types and respects the actual roll", () => {
  const boots = item("Rawhide Boots", {
    affixes: [{ modId: "FireResist6", values: [34] }],
  });
  const fire = mod("FireResist6", [34]),
    cold = mod("ColdResist6", [34]);
  const repeated = [group([fire, mod("FireResist5"), cold], 2)];
  expect(
    assess(boots, [group([fire, total("fire", 30), cold], 2)]),
  ).toMatchObject({ status: "pending", groups: [{ hits: 1 }] });
  const locked = {
    ...boots,
    affixes: [{ modId: "FireResist6", values: [33], fractured: true }],
  };
  expect(assess(locked, [group([fire])]).status).toBe("blocked");
  expect(assess(locked, [group([fire, cold])]).status).toBe("pending");
  expect(assess(boots, repeated)).toMatchObject({
    status: "pending",
    groups: [{ hits: 1 }],
  });
  const both = {
    ...boots,
    affixes: [...boots.affixes, { modId: "ColdResist6", values: [34] }],
  };
  expect(assess(both, repeated).status).toBe("met");
  const distinct = [group([fire, cold, mod("LightningResist6")], 2)];
  expect(assess(both, distinct).status).toBe("met");
  expect(
    assess({ ...boots, affixes: [{ modId: "FireResist6", values: [33] }] }, [
      group([fire]),
    ]).status,
  ).toBe("pending");
  expect(assess(boots, [group([fire, mod("FireResist5")], 2)])).toMatchObject({
    status: "blocked",
  });
  expect(assess(boots, [group([fire], 1, "wanted")]).status).toBe("empty");
});

test("alternatives backtrack around conflicting families, slots, level and fractured affixes", () => {
  const boots = item("Rawhide Boots", { rarity: "Normal" });
  const fire = mod("FireResist6", [null], false),
    otherFire = mod("FireResist5", [null], false);
  expect(assess(boots, [group([fire]), group([otherFire])])).toMatchObject({
    status: "blocked",
    reason: expect.stringContaining("семейства"),
  });
  expect(
    assess(boots, [group([fire]), group([otherFire, mod("ColdResist8")])]),
  ).toMatchObject({
    status: "pending",
    free: { suffix: 1 },
    reason: expect.stringContaining("Rare"),
  });
  expect(
    assess({ ...boots, ilvl: 81 }, [group([mod("MovementVelocity6")])]),
  ).toMatchObject({ status: "blocked", reason: expect.stringContaining("82") });
  const locked = item("Rawhide Boots", {
    affixes: [{ modId: "FireResist1", fractured: true, values: [9] }],
  });
  expect(assess(locked, [group([fire])]).status).toBe("blocked");
  expect(
    assess(
      boots,
      [
        fire,
        mod("ColdResist8"),
        mod("LightningResist8"),
        mod("Dexterity8"),
      ].map((c) => group([c])),
    ).status,
  ).toBe("blocked");
});
test("changing base invalidates even a stale optional choice and keeps class-specific totals", () => {
  const robe = item("Vile Robe");
  expect(
    assess(robe, [
      group([total("energyShield", 171)]),
      group([total("pdps", 1)], 1, "wanted"),
    ]),
  ).toMatchObject({ status: "blocked" });
  expect(
    assess(robe, [
      group([total("energyShield", 171), mod("LocalIncreasedAttackSpeed4")]),
    ]),
  ).toMatchObject({ status: "blocked" });
  const result = run({ kind: "inspect", item: robe, goal: [] });
  if (result.kind !== "inspect" || !("values" in result.assessment))
    throw Error("inspection failed");
  expect(result.assessment.values).not.toHaveProperty("pdps");
  expect(result.options.some((o) => o.tags.includes("defences"))).toBe(true);
  expect(
    assess(item("Splintered Tower Shield"), [
      group([total("block", 26)]),
      group([total("armour", 18)]),
    ]).status,
  ).toBe("met");
});
test("the builder validates input and does not apply an uncertain import", () => {
  const text = readFileSync("tools/craft-bow.txt", "utf8");
  expect(run({ kind: "import", text })).toMatchObject({
    kind: "import",
    item: { rarity: "Rare" },
  });
  const failed = run({ kind: "import", text: text.replace("40-76", "41-76") });
  expect(failed).toHaveProperty("draft");
  expect(failed).not.toHaveProperty("item");
  const ring = run({
    kind: "import",
    text: readFileSync("tools/craft-ring.json", "utf8"),
  });
  if (ring.kind !== "import" || !ring.item) throw Error("missing ring");
  expect(
    assess(ring.item, [
      group([total("elementalResistance", 45)]),
      group([mod("FireResist1", [8])]),
    ]).status,
  ).toBe("met");
  expect(() =>
    run({ kind: "inspect", item: ring.item, goal: [group([], 0)] }),
  ).toThrow();
});

test("explicit fractured mod requirement and open_slot condition validate reachability", () => {
  const boots = item("Rawhide Boots", {
    affixes: [
      { modId: "MovementVelocity5", values: [30] },
      { modId: "FireResist6", values: [34] },
      { modId: "ColdResist6", values: [34] },
      { modId: "LightningResist6", values: [34] },
    ],
  });
  // Already has MovementVelocity5, NOT fractured -> requiring fractured: true stays PENDING (does not stop!).
  const fracGoal: Objective = [
    group([{ kind: "mod", modId: "MovementVelocity5", minimum: [null], better: true, fractured: true }]),
  ];
  expect(assess(boots, fracGoal).status).toBe("pending");
  // If MovementVelocity5 IS fractured -> MET!
  const metFrac = {
    ...boots,
    affixes: boots.affixes.map((a, i) => (i === 0 ? { ...a, fractured: true } : a)),
  };
  expect(assess(metFrac, fracGoal).status).toBe("met");
  // If ANOTHER affix is fractured -> BLOCKED!
  const blockedFrac = {
    ...boots,
    affixes: boots.affixes.map((a, i) => (i === 1 ? { ...a, fractured: true } : a)),
  };
  expect(assess(blockedFrac, fracGoal).status).toBe("blocked");

  // Open suffix requirement: 3/3 suffixes -> PENDING (needs freeing a suffix).
  const openSuffix: Objective = [
    group([mod("MovementVelocity5")]),
    group([{ kind: "open_slot", side: "suffix", min: 1 }]),
  ];
  expect(assess(boots, openSuffix).status).toBe("pending");
  // With 2 suffixes -> MET!
  expect(
    assess({ ...boots, affixes: boots.affixes.slice(0, 3) }, openSuffix).status,
  ).toBe("met");
  // 3 required suffixes + 1 open suffix on a 3-suffix base -> BLOCKED!
  expect(
    assess(boots, [
      group([mod("FireResist6")]),
      group([mod("ColdResist6")]),
      group([mod("LightningResist6")]),
      group([{ kind: "open_slot", side: "suffix", min: 1 }]),
    ]).status,
  ).toBe("blocked");
});
