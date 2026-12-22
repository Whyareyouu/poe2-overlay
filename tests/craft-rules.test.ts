import { beforeAll, expect, test } from "vitest";
import { type Catalog } from "../src/craft/catalog.mts";
import { loadCatalog } from "../src/craft/store.mts";
import {
  ASTRID_RUNE,
  SERLE_RUNE,
  consumableAvailability,
  currency as cur,
  type ItemState,
  itemState,
  rulesFor,
  limits,
  pool,
  effectiveNormalIds,
  stateIssue,
} from "../src/craft/rules.mts";
import { checkGoal, goalOptions } from "../src/craft/goal.mts";
import { action, availableActions, omenOptions } from "../src/craft/actions.mts";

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

// ---- Audit regressions (algorithm.md A-E, fracture-desecration.md, affixes.md, conquerors.md, special.md) ----

test("Repro C: Crafted limit enforces 1 by default across Essences & Alloys, expands to 2 with Astrid's Creativity, and rejects illegal rune replacement", () => {
  const { r, item } = setup(boots, "Magic", ["FireResist1"]);
  const body = cur("CurrencyGreaterEssenceLife");
  const alloy = cur("CurrencyVerisiumAlloy8");
  const dexCryst = cur("OmenOnPerfectEssenceSuffix");

  const afterEssence = applied(action(r, item, { id: body }));
  expect(afterEssence.affixes[1]).toMatchObject({
    via: body,
    crafted: true,
    modId: "IncreasedLife7",
  });
  expect(limits(r, afterEssence).crafted).toBe(1);

  // Without Astrid's Creativity, a second Crafted source (Mystic Alloy) is BLOCKED before removal!
  expect(
    action(r, afterEssence, {
      id: alloy,
      omens: [dexCryst],
      outcomes: ["FireResist1"],
    }).status,
  ).toBe("blocked");

  // Even a manually flagged Crafted affix with unknown source counts toward the Crafted limit!
  const withUnknownCrafted: ItemState = {
    ...afterEssence,
    affixes: [
      { modId: "FireResist1", values: [6] },
      { modId: "IncreasedLife7", crafted: true, unknownSource: true, values: [110] },
    ],
  };
  expect(
    action(r, withUnknownCrafted, { id: alloy, omens: [dexCryst] }).status,
  ).toBe("blocked");

  // With Astrid's Creativity socketed, cap.crafted becomes 2 -> second Crafted succeeds, third is blocked!
  const withSocket = applied(
    action(r, afterEssence, { id: cur("CurrencyAddEquipmentSocket") }),
  );
  const withAstrid = applied(
    action(r, withSocket, { id: ASTRID_RUNE, outcomes: ["0"] }),
  );
  expect(limits(r, withAstrid).crafted).toBe(2);
  const twoCrafted = applied(
    action(r, withAstrid, {
      id: alloy,
      omens: [dexCryst],
      outcomes: ["FireResist1"],
    }),
  );
  expect(twoCrafted.affixes.filter((a) => a.crafted)).toHaveLength(2);
  // Replacing Astrid's Creativity while 2 Crafted mods exist must be blocked!
  expect(
    action(r, twoCrafted, {
      id: "Metadata/Items/SoulCores/RuneFireLesser",
      outcomes: ["0"],
    }).status,
  ).toBe("blocked");
  // Third Crafted is blocked even with Astrid!
  expect(
    action(r, twoCrafted, { id: cur("CurrencyCorruptedEssenceHysteria") })
      .status,
  ).toBe("blocked");
});

test("Repro E: league availability is checked separately from rule existence (discontinued omens & removed items)", () => {
  const { r, item } = setup(boots, "Rare", [
    "IncreasedLife1",
    "IncreasedMana1",
    "Dexterity1",
    "FireResist1",
  ]);
  const greaterAnnul = cur("OmenOnAnnulRemoveTwoMods");
  expect(consumableAvailability(greaterAnnul)).toMatchObject({
    status: "standard_only",
    patch: "0.3.0",
  });
  // Active league blocks discontinued Greater Annulment, while Standard still evaluates the rule.
  expect(
    action(r, item, { id: annul, omens: [greaterAnnul], leagueMode: "league" })
      .status,
  ).toBe("blocked");
  expect(
    action(r, item, {
      id: annul,
      omens: [greaterAnnul],
      leagueMode: "standard",
    }).status,
  ).toBe("ready");
  // Default omenOptions (active league) excludes discontinued omens!
  expect(
    omenOptions(r, item, annul).flat(),
  ).not.toContain(greaterAnnul);
  // Removed items are ALWAYS blocked.
  expect(consumableAvailability(cur("OmenRecombination")).status).toBe(
    "removed",
  );
  expect(
    action(r, item, {
      id: annul,
      omens: [cur("OmenRecombination")],
      leagueMode: "standard",
    }).status,
  ).toBe("blocked");
});

test("Fracture + Desecration: 3+1 blocked, 4+1 has 4 outcomes, 3/2 & 2/3 Necromancy, reroll preserves previousOptions, Light removal & retry", () => {
  const frac = cur("CurrencyFractureRare");
  const rib = cur("AbyssalBenchTicketArmour");
  const sinNecro = cur("OmenOnAbyssAddPrefixes");
  const dexNecro = cur("OmenOnAbyssAddSuffixes");
  const light = cur("OmenOnAnnulRemoveAbyssMod");

  // 3 normal + 1 revealed desecrated -> Fracture BLOCKED (1.0 rule).
  const threePlusOne = setup(boots, "Rare", [
    "IncreasedLife1",
    "IncreasedMana1",
    "Dexterity1",
    "FireResist1",
  ]);
  threePlusOne.item.affixes[3].desecrated = true;
  expect(action(threePlusOne.r, threePlusOne.item, { id: frac }).status).toBe(
    "blocked",
  );

  // 4 normal + 1 revealed desecrated -> Fracture has EXACTLY 4 candidates (not 5!).
  const fourPlusOne = setup(boots, "Rare", [
    "IncreasedLife1",
    "IncreasedMana1",
    "MovementVelocity1",
    "Dexterity1",
    "FireResist1",
  ]);
  fourPlusOne.item.affixes[4].desecrated = true;
  expect(options(action(fourPlusOne.r, fourPlusOne.item, { id: frac }))).toEqual([
    "IncreasedLife1",
    "IncreasedMana1",
    "MovementVelocity1",
    "Dexterity1",
  ]);

  // 3P/2S: Sinistral Necromancy blocked (prefix full while suffix open); plain bone goes directly to suffix!
  const p3s2 = setup(boots, "Rare", [
    "IncreasedLife1",
    "IncreasedMana1",
    "MovementVelocity1",
    "Dexterity1",
    "FireResist1",
  ]);
  expect(
    action(p3s2.r, p3s2.item, { id: rib, omens: [sinNecro] }).status,
  ).toBe("blocked");
  expect(options(action(p3s2.r, p3s2.item, { id: rib }))).toEqual(["suffix"]);

  // 2P/3S: Dextral Necromancy blocked; plain bone goes directly to prefix!
  const p2s3 = setup(boots, "Rare", [
    "IncreasedLife1",
    "IncreasedMana1",
    "Dexterity1",
    "FireResist1",
    "ColdResist1",
  ]);
  expect(
    action(p2s3.r, p2s3.item, { id: rib, omens: [dexNecro] }).status,
  ).toBe("blocked");
  expect(options(action(p2s3.r, p2s3.item, { id: rib }))).toEqual(["prefix"]);

  // Reveal with Echoes -> reroll preserves previousOptions -> choose -> Light removes -> retry bone!
  const hidden = applied(
    action(p2s3.r, p2s3.item, { id: rib, outcomes: ["prefix"] }),
  );
  const poolOpts = options(action(p2s3.r, hidden, { id: "reveal" }));
  const first3 = poolOpts.slice(0, 3);
  const second3 = poolOpts.slice(3, 6);
  const revealed = applied(
    action(p2s3.r, hidden, {
      id: "reveal",
      omens: [cur("OmenOnAbyssRerollOptions")],
      outcomes: first3,
    }),
  );
  const rerolled = applied(
    action(p2s3.r, revealed, { id: "reroll", outcomes: second3 }),
  );
  expect(rerolled.hidden?.previousOptions).toEqual(first3);
  expect(rerolled.hidden?.options).toEqual(second3);
  expect(rerolled.hidden?.reroll).toBe(false);

  const chosen = applied(
    action(p2s3.r, rerolled, { id: "choose", outcomes: [second3[0]] }),
  );
  expect(options(action(p2s3.r, chosen, { id: annul, omens: [light] }))).toEqual(
    [second3[0]],
  );
  const cleaned = applied(
    action(p2s3.r, chosen, {
      id: annul,
      omens: [light],
      outcomes: [second3[0]],
    }),
  );
  expect(cleaned.affixes.some((a) => a.desecrated)).toBe(false);
  // Can apply bone again cleanly after Light removal!
  expect(options(action(p2s3.r, cleaned, { id: rib }))).toEqual(["prefix"]);
});

test("Conquerors Forgemarks: Upgrading ilvl 35 vs 36, two marks -> reforge_marks, blocked second forge, and Bloodmarks", () => {
  const scarlet = cur("ConquerorsReforgeArmourLow");
  const thread = cur("ConquerorsReforgeArmourModTier");
  const eldra = cur("ConquerorsReforgeEzomyte");

  // Upgrading Forgemark (Sanguar Thread): allowed at ilvl 35, BLOCKED at ilvl 36!
  const low35 = setup(boots, "Rare", ["FireResist1", "IncreasedLife1"], 35);
  const high36 = setup(boots, "Rare", ["FireResist1", "IncreasedLife1"], 36);
  expect(action(high36.r, high36.item, { id: thread }).status).toBe("blocked");
  const markedUpgrade = applied(
    action(low35.r, low35.item, { id: thread, outcomes: ["FireResist1"] }),
  );
  expect(markedUpgrade.forgemarks).toHaveLength(1);
  const upgraded = applied(
    action(low35.r, markedUpgrade, { id: "reforge_marks" }),
  );
  expect(upgraded.forgemarks).toBeUndefined();
  expect(upgraded.affixes).toContainEqual({
    modId: "FireResist2",
    fractured: true,
  });

  // Two replacing Forgemarks applied sequentially -> resolved together -> both fractured -> second forge & fracture BLOCKED!
  const twoBase = setup(boots, "Rare", [
    "IncreasedLife1",
    "IncreasedMana1",
    "Dexterity1",
    "FireResist1",
  ]);
  const m1 = applied(
    action(twoBase.r, twoBase.item, {
      id: scarlet,
      outcomes: ["IncreasedMana1"],
    }),
  );
  const m2 = applied(
    action(twoBase.r, m1, { id: scarlet, outcomes: ["Dexterity1"] }),
  );
  expect(m2.forgemarks).toHaveLength(2);
  // Regular orbs blocked while marks are unrevealed.
  expect(action(twoBase.r, m2, { id: exalt }).status).toBe("blocked");
  const reforged = applied(
    action(twoBase.r, m2, {
      id: "reforge_marks",
      outcomes: ["MovementVelocity5", "ColdResist6"],
    }),
  );
  expect(reforged.forgemarks).toBeUndefined();
  expect(reforged.affixes.filter((a) => a.fractured)).toHaveLength(2);
  // Second Forgemark or Fracturing Orb is now BLOCKED!
  expect(action(twoBase.r, reforged, { id: scarlet }).status).toBe("blocked");
  expect(
    action(twoBase.r, reforged, { id: cur("CurrencyFractureRare") }).status,
  ).toBe("blocked");

  // Bloodvial of Eldra: requires ilvl >= 65, suffix only, max 1 Bloodmark.
  const b64 = setup(boots, "Rare", ["FireResist1"], 64);
  expect(action(b64.r, b64.item, { id: eldra }).status).toBe("blocked");
  const b65 = setup(boots, "Rare", ["IncreasedLife1", "FireResist1", "ColdResist1"], 65);
  expect(options(action(b65.r, b65.item, { id: eldra }))).toEqual([
    "FireResist1",
    "ColdResist1",
  ]);
  const withBlood = applied(
    action(b65.r, b65.item, { id: eldra, outcomes: ["FireResist1"] }),
  );
  expect(action(b65.r, withBlood, { id: eldra }).status).toBe("blocked");
});

test("Essence of the Breach & Fracturing Orb order sensitivity (Breach->Fracture blocked; Fracture->Breach unknown when open)", () => {
  const amu = setup("Amber Amulet", "Rare", [
    "GlobalSpellGemsLevel3",
    "IncreasedLife1",
    "Dexterity1",
    "FireResist1",
  ]);
  const breach = cur("CurrencyCorruptedEssenceBreach");
  const frac = cur("CurrencyFractureRare");

  // Order 1: Breach first -> fractured Crafted prefix -> Fracturing Orb is BLOCKED!
  const afterBreach = applied(
    action(amu.r, amu.item, { id: breach, outcomes: ["IncreasedLife1"] }),
  );
  expect(afterBreach.affixes).toContainEqual({
    modId: "EssenceBreach",
    via: breach,
    crafted: true,
    fractured: true,
  });
  expect(action(amu.r, afterBreach, { id: frac }).status).toBe("blocked");

  // Order 2: Fracture +3 Spell Skills first -> Breach has free Crafted & prefix -> returns UNKNOWN (needs client verification),
  // whereas if Crafted limit is already full -> BLOCKED!
  const afterFrac = applied(
    action(amu.r, amu.item, { id: frac, outcomes: ["GlobalSpellGemsLevel3"] }),
  );
  expect(action(amu.r, afterFrac, { id: breach }).status).toBe("unknown");
  const withCrafted: ItemState = {
    ...afterFrac,
    affixes: afterFrac.affixes.map((a) =>
      a.modId === "FireResist1" ? { ...a, crafted: true } : a,
    ),
  };
  expect(action(amu.r, withCrafted, { id: breach }).status).toBe("blocked");
});

test("Elemental & Void Flux: deterministic 1-candidate conversion, multi-candidate choice, conflict and chaos protection", () => {
  const chill = cur("CurrencyArcaneFluxCold");
  const voidFlux = cur("CurrencyArcaneFluxChaos");

  // Single eligible resistance -> deterministic applied!
  const single = setup(boots, "Rare", ["FireResist7"]);
  const toCold = applied(action(single.r, single.item, { id: chill }));
  expect(toCold.affixes[0].modId).toBe("ColdResist7");

  // Void Flux: FireResist7 (36-40%) -> ChaosResist5 (20-23%)!
  const toChaos = applied(action(single.r, single.item, { id: voidFlux }));
  expect(toChaos.affixes[0].modId).toBe("ChaosResist5");
  // Elemental Flux cannot reverse Chaos Resistance!
  expect(action(single.r, toChaos, { id: chill }).status).toBe("blocked");

  // Target resistance already present -> blocked!
  const conflict = setup(boots, "Rare", ["FireResist6", "ColdResist6"]);
  expect(action(conflict.r, conflict.item, { id: chill }).status).toBe(
    "blocked",
  );

  // Two eligible resistances -> ready("flux", [Fire, Lightning])!
  const two = setup(boots, "Rare", ["FireResist6", "LightningResist6"]);
  expect(options(action(two.r, two.item, { id: chill }))).toEqual([
    "FireResist6",
    "LightningResist6",
  ]);
  expect(
    applied(action(two.r, two.item, { id: chill, outcomes: ["LightningResist6"] }))
      .affixes.map((a) => a.modId),
  ).toEqual(["FireResist6", "ColdResist6"]);
});

test("Influence runes, Grasping Mail, 50% quality cap, socket-bound Serle, Ancient Augment, Sceptre skillSockets, corrupted continuations, Extraction & Mirror", () => {
  // 1. Influence rune (Uhtred's Sidereus) expands Boots pool with chronomancy mods!
  const uhtred = "Metadata/Items/SoulCores/RuneWarpingTimeInfluence";
  const b = setup(boots, "Rare");
  const bSock = applied(
    action(b.r, b.item, { id: cur("CurrencyAddEquipmentSocket") }),
  );
  const bInf = applied(action(b.r, bSock, { id: uhtred, outcomes: ["0"] }));
  const exaltPool = options(action(b.r, bInf, { id: exalt }));
  expect(exaltPool).toContain("TimeInfluenceIncreasedDuration1");
  expect(effectiveNormalIds(b.r, bInf).has("TimeInfluenceIncreasedDuration1")).toBe(
    true,
  );
  // Uhtred's Sidereus is socket-bound -> cannot be replaced!
  expect(
    action(b.r, bInf, {
      id: "Metadata/Items/SoulCores/RuneFireLesser",
      outcomes: ["0"],
    }).status,
  ).toBe("blocked");

  // 2. Serle's Triumph in sole socket with 4 suffixes -> replacement blocked, never produces invalid state!
  const bSerle = applied(
    action(b.r, bSock, { id: SERLE_RUNE, outcomes: ["0"] }),
  );
  const fourSuf: ItemState = {
    ...bSerle,
    affixes: [
      mod("FireResist1"),
      mod("ColdResist1"),
      mod("LightningResist1"),
      mod("Dexterity1"),
    ],
  };
  expect(limits(b.r, fourSuf).suffix).toBe(4);
  expect(stateIssue(b.r, fourSuf)).toBeUndefined();
  expect(
    action(b.r, fourSuf, {
      id: "Metadata/Items/SoulCores/RuneFireLesser",
      outcomes: ["0"],
    }).status,
  ).toBe("blocked");

  // 3. Grasping Mail accepts Catalysts with dual quality AND rolls ring mods!
  const gm = setup("Grasping Mail", "Rare");
  const gmArmQual = applied(
    action(gm.r, gm.item, { id: cur("CurrencyArmourQuality"), quality: 20 }),
  );
  const gmCatQual = applied(
    action(gm.r, gmArmQual, {
      id: cur("CurrencyJewelleryQualityLife"),
      quality: 15,
    }),
  );
  expect(gmCatQual.quality).toBe(20);
  expect(gmCatQual.catalystQuality).toBe(15);
  expect(options(action(gm.r, gmCatQual, { id: exalt }))).toContain(
    "IncreasedMana12",
  );

  // 4. Global quality cap 50% (Breach Ring +20% + EssenceBreach +20% = 60% -> capped at 50%!).
  const breachRing = setup("Breach Ring", "Rare", ["FireResist1"]);
  const ringWithBreach = applied(
    action(breachRing.r, breachRing.item, {
      id: cur("CurrencyCorruptedEssenceBreach"),
      outcomes: ["FireResist1"],
    }),
  );
  expect(limits(breachRing.r, ringWithBreach).quality).toBe(50);
  expect(limits(breachRing.r, ringWithBreach).infuserQuality).toBe(50);
  expect(
    stateIssue(breachRing.r, { ...ringWithBreach, quality: 51 })?.status,
  ).toBe("blocked");

  // 5. Ancient Augment limit checks character-wide state!
  const gaze = "Metadata/Items/SoulCores/AmanamusGaze";
  expect(action(b.r, bSock, { id: gaze }).status).toBe("unknown");
  expect(
    action(b.r, { ...bSock, hasOtherAncientAugment: true }, { id: gaze }).status,
  ).toBe("blocked");
  expect(
    applied(
      action(
        b.r,
        { ...bSock, hasOtherAncientAugment: false },
        { id: gaze, outcomes: ["0"] },
      ),
    ).augments,
  ).toEqual([gaze]);

  // 6. Sceptre with granted skill keeps skillSockets independent of Augment sockets!
  const sc = setup("Rattling Sceptre", "Rare");
  const scLinked = applied(
    action(sc.r, sc.item, { id: cur("CurrencyAddSkillGemSocket3") }),
  );
  expect(scLinked.skillSockets).toBe(3);
  expect(scLinked.sockets).toBe(0);
  const scAugSock = applied(
    action(sc.r, scLinked, { id: cur("CurrencyAddEquipmentSocket") }),
  );
  expect(scAugSock.sockets).toBe(1);
  expect(scAugSock.skillSockets).toBe(3);

  // 7. Corrupted continuations: double corrupt preserves 1st corruption, normal rune allowed in corrupted socket,
  // Crystallised Corruption on gem, Vaal Siphoner unknown on jewellery, Sacrifice requires corruption enchant!
  const bw = setup(bow, "Rare", ["Dexterity1"]);
  const bwSock = applied(
    action(bw.r, bw.item, { id: cur("CurrencyAddEquipmentSocket") }),
  );
  const [c1, c2] = [...bw.r.corrupted];
  const cor1 = applied(
    action(bw.r, bwSock, { id: cur("CurrencyCorrupt"), outcomes: [c1] }),
  );
  const cor2 = applied(
    action(bw.r, cor1, {
      id: cur("CurrencyIncursionDoubleCorrupt"),
      outcomes: [c2],
    }),
  );
  expect(cor2.corruption).toBe(c1);
  expect(cor2.secondCorruption).toBe(c2);
  // Normal augment allowed in corrupted socket, regular orb still blocked!
  expect(
    applied(
      action(bw.r, cor1, {
        id: "Metadata/Items/SoulCores/RuneFireLesser",
        outcomes: ["0"],
      }),
    ).augments,
  ).toEqual(["Metadata/Items/SoulCores/RuneFireLesser"]);
  expect(action(bw.r, cor1, { id: exalt }).status).toBe("blocked");
  // Corrupted Skill Gem accepts Crystallised Corruption.
  const gem = setup("Ice Nova", "Normal");
  const corGem: ItemState = { ...gem.item, corrupted: true };
  expect(
    action(gem.r, corGem, {
      id: cur("CurrencyIncursionDoubleCorruptGem"),
      outcomes: ["destroyed"],
    }),
  ).toMatchObject({ status: "terminal", outcome: "destroyed" });
  // Sacrifice orb requires an actual corruption enchantment, not just corrupted: true!
  const plainCorBoots: ItemState = {
    ...b.item,
    affixes: [mod("FireResist1")],
    corrupted: true,
  };
  expect(
    action(b.r, plainCorBoots, {
      id: cur("CurrencyIncursionMutateCorruptionEnchantArmour"),
    }).status,
  ).toBe("blocked");
  expect(
    action(b.r, { ...plainCorBoots, corruption: [...b.r.corrupted][0] }, {
      id: cur("CurrencyIncursionMutateCorruptionEnchantArmour"),
    }).status,
  ).toBe("unknown");

  // 8. Orb of Extraction destroys item and recovers ONLY non-socket-bound augments; Mirror preserves original!
  const normalRune = "Metadata/Items/SoulCores/RuneFireLesser";
  const withRune = applied(
    action(b.r, bSock, { id: normalRune, outcomes: ["0"] }),
  );
  expect(
    action(b.r, withRune, {
      id: cur("CurrencyIncursionExtractAllSocketablesCurrency"),
    }),
  ).toMatchObject({
    status: "terminal",
    outcome: "extracted",
    recoveredAugments: [normalRune],
  });
  expect(
    action(b.r, bInf, {
      id: cur("CurrencyIncursionExtractAllSocketablesCurrency"),
    }).status,
  ).toBe("blocked");
  expect(action(b.r, b.item, { id: cur("CurrencyDuplicate") })).toMatchObject({
    status: "applied",
    preservesOriginal: true,
  });

  // 9. Omen triples: direction + Greater Exaltation + Catalysing Exaltation!
  const catRing = applied(
    action(breachRing.r, breachRing.item, {
      id: cur("CurrencyJewelleryQualityLife"),
      quality: 10,
    }),
  );
  const triples = omenOptions(breachRing.r, catRing, exalt).filter(
    (s) => s.length === 3,
  );
  expect(
    triples.some(
      (t) =>
        t.includes(cur("OmenOnExaltAddTwoMods")) &&
        t.includes(cur("OmenOnExaltConsumeQuality")) &&
        t.includes(cur("OmenOnExaltAddPrefixes")),
    ),
  ).toBe(true);
});
