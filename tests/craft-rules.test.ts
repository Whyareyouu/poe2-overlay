import { beforeAll, expect, test } from "vitest";
import { type Catalog } from "../src/craft/catalog.mts";
import { loadCatalog } from "../src/craft/store.mts";
import {
  currency as cur,
  type ItemState,
  itemState,
  rulesFor,
  limits,
  pool,
  stateIssue,
} from "../src/craft/rules.mts";
import { checkGoal, goalOptions } from "../src/craft/goal.mts";
import { action, availableActions } from "../src/craft/actions.mts";

let c: Catalog;
beforeAll(() => {
  c = loadCatalog("data/craft").catalog;
}, 20000);
const mod = (modId: string) => ({ modId });
function setup(
  name: string,
  rarity: ItemState["rarity"] = "Rare",
  mods: string[] = [],
  ilvl = 82,
) {
  const baseId = Object.keys(c.data.base_items).find(
    (id) => c.data.base_items[id].name === name,
  )!;
  const r = rulesFor(c, baseId);
  const item = itemState.parse({
    baseId,
    rarity,
    ilvl,
    affixes: mods.map(mod),
  });
  return { r, item };
}
const exalt = cur("CurrencyAddModToRare"),
  chaos = cur("CurrencyRerollRare"),
  annul = cur("CurrencyRemoveMod"),
  regal = cur("CurrencyUpgradeMagicToRare");
const bow = "Dualstring Bow",
  boots = "Rawhide Boots",
  pen = "Penumbra Amulet";
function applied(result: ReturnType<typeof action>) {
  if (result.status !== "applied") throw Error(JSON.stringify(result));
  return result.item;
}
function options(result: ReturnType<typeof action>) {
  if (result.status !== "ready") throw Error(JSON.stringify(result));
  return result.options;
}

test("all released equipment uses its exact base pool even without weights", () => {
  const classes = new Set<string>();
  for (const [id, b] of Object.entries(c.data.base_items)) {
    if (
      b.release_state !== "released" ||
      !b.tags.some((t) =>
        [
          "onehand",
          "twohand",
          "armour",
          "amulet",
          "belt",
          "ring",
          "quiver",
        ].includes(t),
      )
    )
      continue;
    const r = rulesFor(c, id);
    if (!r.normal.size) continue;
    const item = itemState.parse({ baseId: id, rarity: "Rare", ilvl: 100 });
    if (b.item_class === "HiddenItem" || b.name.startsWith("[DNT]")) {
      expect(availableActions(r, item), id).toEqual([]);
      continue;
    }
    expect(stateIssue(r, item), id).toBeUndefined();
    expect(pool(r, item, r.normal), id).toEqual([...r.normal]);
    classes.add(b.item_class);
  }
  expect([...classes]).toEqual(
    expect.arrayContaining([
      "Staff",
      "Warstaff",
      "Bow",
      "One Hand Mace",
      "Two Hand Mace",
      "Body Armour",
      "Helmet",
      "Boots",
      "Gloves",
      "Buckler",
      "CrestShield",
      "TowerShield",
      "Targe",
      "Amulet",
      "Ring",
      "Quiver",
    ]),
  );
}, 20000);

test("rarity and implicit limits affect both the list and the combined goal", () => {
  const p = setup(pen),
    t = setup("Tenebrous Amulet");
  expect(limits(p.r, p.item)).toMatchObject({ prefix: 5, suffix: 1 });
  expect(limits(t.r, t.item)).toMatchObject({ prefix: 1, suffix: 5 });
  const prefixes = [
    "IncreasedLife1",
    "IncreasedMana1",
    "IncreasedEnergyShield1",
    "IncreasedEvasionRatingPercent1",
    "SpellDamage1",
  ].map(mod);
  expect(checkGoal(p.r, p.item, prefixes).status).toBe("possible");
  expect(checkGoal(t.r, t.item, prefixes).status).toBe("blocked");
  for (const [x, side] of [
    [p, "prefix"],
    [t, "suffix"],
  ] as const) {
    const magic = { ...x.item, rarity: "Magic" as const };
    expect(limits(x.r, magic)[side]).toBe(3);
    const choices = options(
      action(x.r, magic, { id: cur("CurrencyAddModToMagic") }),
    );
    expect(choices.length).toBeGreaterThan(0);
    expect(choices.every((id) => x.r.mods[id].generation_type === side)).toBe(
      true,
    );
  }
});

test("shield subtypes and wand tags remain distinct in goal and action lists", () => {
  for (const [name, yes, no] of [
    [
      "Blacksteel Crest Shield",
      "LocalBaseArmourAndEnergyShield1",
      "LocalIncreasedPhysicalDamageReductionRating1",
    ],
    [
      "Blacksteel Tower Shield",
      "LocalIncreasedPhysicalDamageReductionRating1",
      "LocalBaseArmourAndEnergyShield1",
    ],
    [
      "Withered Wand",
      "GlobalChaosSpellGemsLevelWeaponPrefix4",
      "GlobalFireSpellGemsLevelWeaponPrefix4",
    ],
  ]) {
    const { r, item } = setup(name);
    const choices = options(action(r, item, { id: exalt }));
    expect(choices).toContain(yes);
    expect(choices).not.toContain(no);
    expect(checkGoal(r, item, [mod(no)]).status).toBe("blocked");
    expect(goalOptions(r, item)).toContainEqual(
      expect.objectContaining({ modId: yes }),
    );
  }
});

test("goal from normal explains upgrades, exact ilvl gate and family conflicts", () => {
  const { r, item } = setup(bow, "Normal");
  const extra = mod("AdditionalArrowChance4");
  const target = [extra, mod("Dexterity1")];
  expect(checkGoal(r, item, target)).toMatchObject({
    status: "prepare",
    reason: expect.stringMatching(/Transmutation.*Regal/),
  });
  expect(action(r, item, { id: exalt }).status).toBe("blocked");
  expect(checkGoal(r, { ...item, ilvl: 81 }, target).status).toBe("blocked");
  const rare = { ...item, rarity: "Rare" as const };
  expect(
    options(action(r, { ...rare, ilvl: 81 }, { id: exalt })),
  ).not.toContain(extra.modId);
  expect(options(action(r, rare, { id: exalt }))).toContain(extra.modId);
  expect(
    checkGoal(r, item, [extra, mod("AdditionalArrowChance1")]),
  ).toMatchObject({
    status: "blocked",
    reason: expect.stringContaining("AdditionalArrows"),
  });
  const occupied = { ...rare, affixes: [mod("AdditionalArrowChance1")] };
  expect(checkGoal(r, occupied, [extra]).status).toBe("prepare");
  expect(
    checkGoal(
      r,
      { ...occupied, affixes: [{ ...occupied.affixes[0], fractured: true }] },
      [extra],
    ).status,
  ).toBe("blocked");
});

test("transmutation, augmentation, regal and exaltation preserve the right properties", () => {
  const { r, item } = setup(boots, "Normal");
  const magic = applied(
    action(r, item, {
      id: cur("CurrencyUpgradeToMagic"),
      outcomes: ["IncreasedLife1"],
    }),
  );
  expect(magic.rarity).toBe("Magic");
  const aug = cur("CurrencyAddModToMagic");
  expect(
    action(r, magic, { id: aug, outcomes: ["IncreasedMana1"] }).status,
  ).toBe("blocked");
  const full = applied(action(r, magic, { id: aug, outcomes: ["Dexterity1"] }));
  expect(action(r, full, { id: aug }).status).toBe("blocked");
  const rare = applied(
    action(r, full, { id: regal, outcomes: ["MovementVelocity1"] }),
  );
  expect(rare.rarity).toBe("Rare");
  expect(rare.affixes).toHaveLength(3);
  expect(item.affixes).toEqual([]);
  const omen = cur("OmenOnExaltAddTwoMods"),
    side = cur("OmenOnExaltAddSuffixes");
  const request = { id: exalt, omens: [omen, side] };
  expect(
    action(r, rare, { ...request, outcomes: ["FireResist1", "FireResist2"] })
      .status,
  ).toBe("blocked");
  expect(
    action(r, rare, { ...request, outcomes: ["FireResist1", "ColdResist1"] }),
  ).toMatchObject({ status: "applied", consumed: [exalt, omen, side] });
  expect(action(r, rare, { id: annul, omens: [side] }).status).toBe("blocked");
  expect(
    action(r, rare, {
      ...request,
      omens: [side, cur("OmenOnExaltAddPrefixes")],
    }).status,
  ).toBe("blocked");
});

test("alchemy replaces magic affixes and fills the omen side first", () => {
  const { r, item } = setup(boots, "Magic", ["FireResist1"]);
  const result = action(r, item, {
    id: cur("CurrencyUpgradeToRare"),
    omens: [cur("OmenOnAlchemyMaximumPrefixes")],
    outcomes: [
      "IncreasedLife1",
      "IncreasedMana1",
      "MovementVelocity1",
      "ColdResist1",
    ],
  });
  const rare = applied(result);
  expect(rare.affixes).toHaveLength(4);
  expect(rare.affixes).not.toContainEqual(mod("FireResist1"));
});

test("stronger currencies enforce the floor without losing entire modifier types", () => {
  const { r, item } = setup(bow);
  const perfect = { id: exalt + "3" };
  expect(action(r, { ...item, ilvl: 49 }, perfect).status).toBe("blocked");
  const eligible = options(action(r, item, perfect));
  expect(eligible).not.toContain("LocalAddedPhysicalDamage1");
  expect(eligible).toContain("LocalAddedPhysicalDamage9");
  expect(new Set(eligible.map((id) => r.mods[id].type))).toEqual(
    new Set(
      [...r.normal]
        .filter((id) => r.mods[id].required_level <= 82)
        .map((id) => r.mods[id].type),
    ),
  );
});

test("chaos removes before rolling, fracture and annul respect locked properties", () => {
  const { r, item } = setup(boots, "Rare", [
    "IncreasedLife1",
    "IncreasedMana1",
    "Dexterity1",
    "FireResist1",
  ]);
  const fracture = cur("CurrencyFractureRare");
  const locked = applied(
    action(r, item, { id: fracture, outcomes: ["IncreasedLife1"] }),
  );
  expect(action(r, locked, { id: fracture }).status).toBe("blocked");
  expect(options(action(r, locked, { id: annul }))).not.toContain(
    "IncreasedLife1",
  );
  const erase = cur("OmenOnChaosPrefix");
  expect(options(action(r, locked, { id: chaos, omens: [erase] }))).toEqual([
    "IncreasedMana1",
  ]);
  const next = options(
    action(r, locked, {
      id: chaos,
      omens: [erase],
      outcomes: ["IncreasedMana1"],
    }),
  );
  expect(next).toContain("IncreasedMana2");
  expect(next).not.toContain("IncreasedLife2");
  expect(next).toContain("ColdResist1");
  expect(
    action(r, locked, { id: annul, outcomes: ["IncreasedLife1"] }).status,
  ).toBe("blocked");
});

test("Divine changes values in range without changing tiers or fractured rolls", () => {
  const { r, item } = setup(boots, "Rare", [
    "IncreasedLife1",
    "IncreasedMana1",
  ]);
  item.affixes[1].fractured = true;
  const id = cur("CurrencyModValues");
  expect(options(action(r, item, { id }))).toEqual(["IncreasedLife1"]);
  expect(action(r, item, { id, values: { IncreasedLife1: [20] } }).status).toBe(
    "blocked",
  );
  expect(
    applied(action(r, item, { id, values: { IncreasedLife1: [19] } }))
      .affixes[0].values,
  ).toEqual([19]);
});

test("guaranteed sources restrict defence variants, upgrade or replace in order", () => {
  const { r, item } = setup(boots, "Magic", ["FireResist1"]);
  const id = cur("CurrencyLesserEssenceDefences");
  expect(r.guaranteed.get(id)?.mods).toEqual([
    "LocalIncreasedEvasionRatingPercent2",
  ]);
  const rare = applied(action(r, item, { id }));
  expect(rare.affixes[1]).toMatchObject({
    via: id,
    modId: "LocalIncreasedEvasionRatingPercent2",
  });
  expect(action(r, rare, { id }).status).toBe("blocked");
  const b = setup(bow, "Rare", ["LocalAddedFireDamage1", "Dexterity1"]);
  const via = cur("CurrencyPerfectEssencePhysical");
  const request = { id: via, omens: [cur("OmenOnPerfectEssenceSuffix")] };
  expect(options(action(b.r, b.item, request))).toEqual(["Dexterity1"]);
  const result = applied(
    action(b.r, b.item, { ...request, outcomes: ["Dexterity1"] }),
  );
  expect(
    checkGoal(b.r, result, [{ modId: "EssenceDamageasExtraPhysical1", via }])
      .status,
  ).toBe("met");
  expect(
    checkGoal(b.r, b.item, [mod("EssenceDamageasExtraPhysical1")]).status,
  ).toBe("blocked");
});

test("desecration holds a slot, offers three choices, allows one reroll and consumes the right omen", () => {
  const { r, item } = setup(bow, "Rare", ["Dexterity1"]);
  const bone = cur("AbyssalBenchTicketWeapon");
  expect(action(r, item, { id: bone + "Low" }).status).toBe("blocked");
  expect(action(r, item, { id: cur("AbyssalBenchTicketArmour") }).status).toBe(
    "blocked",
  );
  const hidden = applied(action(r, item, { id: bone, outcomes: ["suffix"] }));
  expect(action(r, hidden, { id: exalt }).status).toBe("blocked");
  const choices = options(action(r, hidden, { id: "reveal" })).slice(0, 3);
  const omen = cur("OmenOnAbyssRerollOptions");
  const reveal = action(r, hidden, {
    id: "reveal",
    omens: [omen],
    outcomes: choices,
  });
  expect(reveal).toMatchObject({ consumed: [omen] });
  const rerolled = applied(
    action(r, applied(reveal), { id: "reroll", outcomes: choices }),
  );
  expect(action(r, rerolled, { id: "reroll" }).status).toBe("blocked");
  expect(
    action(r, rerolled, { id: "choose", outcomes: ["Dexterity1"] }).status,
  ).toBe("blocked");
  const final = applied(
    action(r, rerolled, { id: "choose", outcomes: [choices[0]] }),
  );
  expect(action(r, final, { id: bone }).status).toBe("blocked");
  expect(
    options(
      action(r, final, {
        id: annul,
        omens: [cur("OmenOnAnnulRemoveAbyssMod")],
      }),
    ),
  ).toEqual([choices[0]]);
});

test("full item loses an eligible affix before desecration; locked side stays intact", () => {
  const { r, item } = setup(boots, "Rare", [
    "IncreasedLife1",
    "IncreasedMana1",
    "MovementVelocity1",
    "Dexterity1",
    "ColdResist1",
    "FireResist1",
  ]);
  item.affixes[0].fractured = true;
  const request = {
    id: cur("AbyssalBenchTicketArmour"),
    omens: [cur("OmenOnAbyssAddPrefixes")],
  };
  expect(options(action(r, item, request))).toEqual([
    "IncreasedMana1",
    "MovementVelocity1",
  ]);
  expect(
    applied(
      action(r, item, {
        ...request,
        outcomes: ["MovementVelocity1", "prefix"],
      }),
    ).hidden?.side,
  ).toBe("prefix");
});

test("corruption is irreversible and only explicit exceptions are offered", () => {
  const { r, item } = setup(bow);
  const id = cur("CurrencyCorrupt"),
    double = cur("CurrencyIncursionDoubleCorrupt");
  expect(
    action(r, item, {
      id,
      omens: [cur("OmenOnVaalRemoveDoNothingOutcome")],
      outcomes: ["unchanged"],
    }).status,
  ).toBe("blocked");
  const modId = [...r.corrupted][0];
  const result = applied(action(r, item, { id, outcomes: [modId] }));
  expect(checkGoal(r, result, [mod(modId)]).status).toBe("met");
  expect(availableActions(r, result).map((x) => x.id)).toEqual([double]);
  expect(
    action(r, result, { id: double, outcomes: ["destroyed"] }),
  ).toMatchObject({ status: "terminal", outcome: "destroyed" });
});

test("gems, flasks, jewels, gear sockets and catalysts use their own restrictions", () => {
  const gem = setup("Ice Nova", "Normal"),
    flask = setup("Lesser Life Flask", "Magic"),
    ruby = setup("Ruby");
  expect(
    action(gem.r, gem.item, { id: cur("CurrencyUpgradeToMagic") }).status,
  ).toBe("blocked");
  const socket = cur("CurrencyAddSkillGemSocket3");
  const linked = applied(action(gem.r, gem.item, { id: socket }));
  expect(linked.sockets).toBe(3);
  expect(action(gem.r, linked, { id: socket }).status).toBe("blocked");
  expect(action(flask.r, flask.item, { id: regal }).status).toBe("blocked");
  expect(limits(ruby.r, ruby.item)).toMatchObject({ prefix: 2, suffix: 2 });
  const b = setup(bow),
    rune = "Metadata/Items/SoulCores/RuneFireLesser";
  const socketed = applied(
    action(b.r, b.item, { id: cur("CurrencyAddEquipmentSocket") }),
  );
  expect(
    applied(action(b.r, socketed, { id: rune, outcomes: ["0"] })).augments,
  ).toEqual([rune]);
  const ring = setup("Breach Ring");
  expect(limits(ring.r, ring.item).quality).toBe(40);
  const catalysed = applied(
    action(ring.r, ring.item, {
      id: cur("CurrencyJewelleryQualityLife"),
      quality: 1,
    }),
  );
  expect(
    applied(
      action(ring.r, catalysed, {
        id: exalt,
        omens: [cur("OmenOnExaltConsumeQuality")],
        outcomes: ["IncreasedLife1"],
      }),
    ).quality,
  ).toBe(0);
});

test("three-way reforge validates all inputs and reports the resulting base", () => {
  const { r, item } = setup("Ruby"),
    green = setup("Emerald").item,
    blue = setup("Sapphire").item;
  expect(availableActions(r, item).map((x) => x.id)).not.toContain("reforge");
  expect(options(action(r, item, { id: "reforge" }))).toEqual([
    green.baseId,
    blue.baseId,
  ]);
  expect(
    action(r, item, { id: "reforge", inputs: [green, green] }).status,
  ).toBe("blocked");
  expect(
    action(r, item, {
      id: "reforge",
      inputs: [green, { ...blue, corrupted: true }],
    }).status,
  ).toBe("blocked");
  expect(
    action(r, item, { id: "reforge", inputs: [green, blue] }),
  ).toMatchObject({
    status: "terminal",
    baseId: setup("Diamond").item.baseId,
    consumedBases: [item.baseId, green.baseId, blue.baseId],
  });
});

test("a missing rule, incomplete import or different patch is not proof of impossibility", () => {
  const { r, item } = setup(boots);
  expect(action(r, item, { id: "unknown" }).status).toBe("unknown");
  expect(
    checkGoal(r, { ...item, unidentified: true }, [mod("IncreasedLife1")])
      .status,
  ).toBe("unknown");
  const other = rulesFor(
    {
      ...c,
      data: { ...c.data, manifest: { ...c.data.manifest, patch: "9.9.9" } },
    },
    item.baseId,
  );
  expect(action(other, item, { id: exalt }).status).toBe("unknown");
  expect(availableActions(other, item)).toEqual([]);
  expect(() => itemState.parse({ ...item, ilvl: 0 })).toThrow();
});

test("generated tags change the next roll while a fractured blocker also restricts goals", () => {
  const { r, item } = setup("Attuned Wand", "Rare", [
    "GlobalFireSpellGemsLevelWeaponPrefix4",
  ]);
  const cold = mod("FreezeDamageIncrease5");
  expect(r.normal.has(cold.modId)).toBe(true);
  expect(options(action(r, item, { id: exalt }))).not.toContain(cold.modId);
  expect(checkGoal(r, item, [cold]).status).toBe("prepare");
  item.affixes[0].fractured = true;
  expect(checkGoal(r, item, [cold]).status).toBe("blocked");
});

test("jewel liquid grants its own slot bonus and a forced fracture", () => {
  const { r, item } = setup("Ruby", "Rare", ["JewelArmour"]);
  const via = cur("EndgameDistilledEmotion3");
  const modId = "CraftedJewelAdditionalSuffixAllowed";
  expect(
    options(action(r, item, { id: via, outcomes: ["JewelArmour"] })),
  ).toContain(modId);
  const next = applied(
    action(r, item, { id: via, outcomes: ["JewelArmour", modId] }),
  );
  expect(limits(r, next)).toMatchObject({ prefix: 2, suffix: 3 });
  expect(next.affixes[0].fractured).toBe(true);
  expect(action(r, next, { id: annul }).status).toBe("blocked");
});

test("chance eligibility, destroyed outcomes and mirror copies stay distinct", () => {
  const { r, item } = setup(boots, "Normal");
  const id = cur("CurrencyUpgradeRandomly");
  expect(action(r, item, { id }).status).toBe("unknown");
  const eligible = { ...item, chanceEligible: true };
  expect(action(r, eligible, { id, outcomes: ["destroyed"] })).toMatchObject({
    status: "terminal",
    outcome: "destroyed",
    consumed: [id],
  });
  expect(
    options(
      action(r, eligible, { id, omens: [cur("OmenOnChanceNotDestroy")] }),
    ),
  ).not.toContain("destroyed");
  const copy = applied(action(r, item, { id: cur("CurrencyDuplicate") }));
  expect(availableActions(r, copy)).toEqual([]);
  expect(item.mirrored).toBeUndefined();
});

test("ambiguous targets, malformed transitions and inactive tablet rules fail safely", () => {
  const { r, item } = setup("Breach Tablet", "Magic");
  expect(action(r, item, { id: regal }).status).toBe("unknown");
  expect(action(r, { ...item, rareTablets: false }, { id: regal }).status).toBe(
    "blocked",
  );
  expect(action(r, { ...item, rareTablets: true }, { id: regal }).status).toBe(
    "ready",
  );
  expect(checkGoal(r, item, [mod("missing")]).status).toBe("unknown");
  expect(
    action(r, item, {
      id: regal,
      omens: [cur("OmenOnRegalPrefix"), cur("OmenOnRegalPrefix")],
    }).status,
  ).toBe("blocked");
  expect(action(r, item, { id: regal, quality: 1 }).status).toBe("blocked");
});
