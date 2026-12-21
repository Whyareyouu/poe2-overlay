import { afterEach, beforeAll, expect, test } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import {
  type Catalog,
  forBase,
  indexCatalog,
  specialObservations,
} from "../src/craft/catalog.mts";
import { type Snapshot, readJson, repoeFiles } from "../src/craft/schema.mts";
import { compareLegacy, diff, report } from "../src/craft/report.mts";
import {
  decode,
  encode,
  install,
  loadCatalog,
  rollback,
  sha256,
} from "../src/craft/store.mts";
import { build, importPage, pageNames, seal } from "../tools/craft-source.mts";

let catalog: Catalog;
beforeAll(() => {
  catalog = loadCatalog(join("data", "craft")).catalog;
}, 20000);

function base(name: string) {
  const ids = Object.keys(catalog.data.base_items).filter(
    (k) => catalog.data.base_items[k].name === name,
  );
  expect(ids).toHaveLength(1);
  return forBase(catalog, ids[0]);
}

test("the packaged catalog indexes every class and every base, including equipment outside the weight tables", () => {
  const { data, classBases, applicability } = catalog;
  expect(Object.keys(classBases).sort()).toEqual(
    Object.keys(data.item_classes).sort(),
  );
  expect(Object.values(classBases).flat().sort()).toEqual(
    Object.keys(data.base_items).sort(),
  );
  for (const key of [
    "Body Armour",
    "Boots",
    "Helmet",
    "Gloves",
    "TowerShield",
    "CrestShield",
    "Buckler",
    "Targe",
    "Focus",
    "Amulet",
    "Ring",
    "Quiver",
    "Belt",
    "One Hand Sword",
    "Two Hand Sword",
    "One Hand Axe",
    "Two Hand Axe",
    "One Hand Mace",
    "Two Hand Mace",
    "Wand",
    "Staff",
    "Warstaff",
    "Dagger",
    "Sceptre",
    "Crossbow",
    "Bow",
    "Spear",
    "Claw",
    "Talisman",
    "Flail",
    "TrapTool",
  ]) {
    const ids = classBases[key];
    expect(ids.length, key).toBeGreaterThan(0);
    expect(
      ids.some((id) => forBase(catalog, id).normal.length > 0),
      key,
    ).toBe(true);
  }
  const dropped = Object.keys(applicability).filter((id) => {
    const pool = applicability[id].pool;
    const expected = ["prefix", "suffix"]
      .flatMap((side) =>
        Object.values(pool.mods[side] ?? {}).flatMap(Object.keys),
      )
      .sort();
    return (
      forBase(catalog, id)
        .normal.map((x) => x.modId)
        .sort()
        .join() !== expected.join()
    );
  });
  expect(dropped).toEqual([]);
  const hybrid = base("Grand Cuisses");
  expect(hybrid.base.tags).toContain("str_dex_int_armour");
  expect(hybrid.normal.length).toBeGreaterThan(0);
  if (!hybrid.pages.length)
    expect(hybrid.normal.every((row) => row.weight === null)).toBe(true);
  expect(base("Rawhide Boots").pages).toEqual(["Boots_dex"]);
  expect(base("Wrapped Quarterstaff").pages).toEqual(["Quarterstaves"]);
  expect(base("Ashen Staff").pages).toEqual(["Staves"]);
  expect(base("Blacksteel Tower Shield").pages).toEqual(["Tower_Shields"]);
  expect(base("Blacksteel Crest Shield").pages).toEqual(["Crest_Shields"]);
  expect(base("Penumbra Amulet").pages).toEqual(["Amulets"]);
});

test("base-specific tags restrict affixes even on the same page and keep granted skills", () => {
  const withered = base("Withered Wand"),
    attuned = base("Attuned Wand");
  expect(withered.pages).toEqual(attuned.pages);
  expect(withered.skills[0].id).toContain("Chaosbolt");
  const fire = "GlobalFireSpellGemsLevelWeaponPrefix4";
  expect(withered.normal.some((m) => m.modId === fire)).toBe(false);
  expect(attuned.normal.some((m) => m.modId === fire)).toBe(true);
});

test("real affix links resolve to the original page, side, level and range", () => {
  const bow = base("Dualstring Bow");
  expect(
    bow.implicits.some((m) => m.modId === "BowImplicitAdditionalArrows1"),
  ).toBe(true);
  const mod = bow.normal.find((m) => m.modId === "AdditionalArrowChance4")!;
  expect(mod).toMatchObject({
    name: "of Many",
    side: "suffix",
    level: 82,
    stats: [{ min: 175, max: 200 }],
    weight: { value: 125, source: { page: "Bows", mechanic: "normal" } },
  });
  const { source, value } = mod.weight!;
  expect(
    catalog.data.pages[source.page].pools[source.mechanic][source.row]
      .rawWeight,
  ).toBe(value);
  expect(catalog.data.manifest.files[source.page + ".html"]).toMatch(
    /^[a-f0-9]{64}$/,
  );
  expect(bow.mechanisms?.desecrated.rules).toBe("unverified");
  expect(bow.mechanisms?.corrupted.probabilities).toBe("unverified");
  expect(bow.otherPools.corrupted).toBeDefined();
  expect(
    specialObservations(catalog, bow.id).some(
      (x) =>
        x.page === "Bows" && x.mechanic === "desecrated" && x.observation.text,
    ),
  ).toBe(true);
  expect(
    catalog.consumables["Metadata/Items/Currency/OmenOnChaosLowestLevelMod"],
  ).toBe("omen");
  expect(
    catalog.links.some(
      (x) => x.mechanic === "essence" && x.modId && x.consumableId,
    ),
  ).toBe(true);
  expect(
    catalog.links.some((x) => x.mechanic === "socketable" && x.consumableId),
  ).toBe(true);
});

const dirs: string[] = [];
function temp() {
  const dir = mkdtempSync(join(tmpdir(), "lens-craft-"));
  dirs.push(dir);
  return dir;
}
afterEach(() => {
  for (const dir of dirs.splice(0))
    rmSync(dir, { recursive: true, force: true });
});

function fixture(patch = "1.0.0"): Snapshot {
  const names = [
    ...repoeFiles.map((f) => f + ".min.json"),
    "RePoE.html",
    "RePoE-end.html",
    "Modifiers.html",
    "Bows.html",
  ];
  return {
    manifest: {
      schema: 1,
      patch,
      capturedAt: "2026-01-01T00:00:00.000Z",
      files: Object.fromEntries(names.map((name) => [name, sha256(name)])),
    },
    item_classes: { Bow: { name: "Bows" } },
    tags: ["bow"],
    base_items: {
      bow: {
        name: "Example",
        domain: "item",
        item_class: "Bow",
        drop_level: 1,
        release_state: "released",
        tags: ["bow"],
        implicits: [],
        properties: {},
        inherits_from: "AbstractBow",
      },
    },
    mods: {
      test: {
        name: "of Testing",
        generation_type: "suffix",
        groups: ["test"],
        domain: "item",
        type: "TestType",
        required_level: 3,
        spawn_weights: [{ tag: "bow", weight: 1 }],
        generation_weights: [],
        implicit_tags: [],
        adds_tags: [],
        grants_effects: [],
        grants_skill_gems: [],
        stats: [{ id: "life", min: 1, max: 4 }],
        text: "+(1-4) to Life",
      },
    },
    mods_by_base: {
      Bows: {
        bow: { bases: ["bow"], mods: { suffix: { TestType: { test: 3 } } } },
      },
    },
    augments: { bow: { categories: {}, type_id: "test", type_name: "Test" } },
    uniques: {
      "0": {
        id: "unique",
        name: "Unique",
        item_class: "Bow",
        is_alternate_art: false,
        visual_identity: { id: "unique" },
      },
    },
    pages: {
      Bows: {
        classId: "Bow",
        pools: {
          normal: [
            {
              name: "of Testing",
              generation: 2,
              level: 3,
              families: ["test"],
              rawWeight: 25,
              text: "+(1—4) to Life",
              spawnTags: ["bow"],
            },
          ],
        },
      },
    },
    gaps: {},
  };
}

test("weight flags, conflicting ranges and ambiguous matches never become usable weights", () => {
  for (const rawWeight of [null, 0, 1]) {
    const d = fixture();
    d.pages.Bows.pools.normal[0].rawWeight = rawWeight;
    const c = indexCatalog(d);
    expect(forBase(c, "bow").normal[0].weight).toBeNull();
    expect(c.coverage.Bows.normal.weights).toBe("unknown");
  }
  const d = fixture();
  d.pages.Bows.pools.normal[0].text = "+(3—8) to Life";
  expect(indexCatalog(d).links[0].weightGap).toBe("conflicting-values");
  d.mods.other = structuredClone(d.mods.test);
  d.mods_by_base.Bows.bow.mods.suffix.TestType.other = 3;
  const c = indexCatalog(d);
  expect(c.unresolved[0].modCandidates).toEqual(["test", "other"]);
  expect(
    forBase(c, "bow").normal.every(
      (x) => x.weight === null && x.tierByLevel === null,
    ),
  ).toBe(true);
});

test("the audit retains legacy ambiguities, missing rows and empty new classes", () => {
  const before = indexCatalog(fixture()),
    d = fixture("1.0.1");
  d.item_classes.NewClass = { name: "New Class" };
  d.base_items.second = structuredClone(d.base_items.bow);
  d.mods_by_base.Bows.bow.bases.push("second");
  d.pages.Bows.pools.normal[0].rawWeight = 50;
  d.mods.test.stats[0].max = 5;
  const after = indexCatalog(d);
  const changes = diff(before, after);
  expect(changes.classes.added).toEqual(["NewClass"]);
  expect(changes.bases.added).toEqual(["second"]);
  expect(changes.weights.changed).toEqual(["Bows/test"]);
  expect(changes.ranges.changed).toEqual(["test"]);
  const audit = report(after, ["Example", "Missing"], []);
  expect(audit.classBases.NewClass).toEqual([]);
  expect(audit.matrix.second.pages).toEqual(["Bows"]);
  expect(audit.legacy.baseMatches.map((x) => x.candidates)).toEqual([
    ["bow", "second"],
    [],
  ]);
  const legacy = compareLegacy(
    after,
    [],
    [
      { id: "one", text: "# to Life" },
      { id: "two", text: "# to Life" },
      { id: "one", text: "Other" },
    ],
  );
  expect(legacy.modMatches[0].candidates).toEqual(["one", "two"]);
  expect(legacy.repeatedTradeIds).toEqual({ one: 2 });
});

test("schema, duplicate keys, links, ranges and conflicting PoE2DB rows are checked before activation", () => {
  expect(() => readJson('{"x":0,"\\u0078":1}', "a")).toThrow(/duplicate/);
  expect(() => readJson('{"x":0,}', "a")).toThrow();
  expect(() => readJson('{"__proto__":{}}', "a")).toThrow();
  expect(() => decode(gzipSync("0".repeat(64) + "\n{}"))).toThrow(/checksum/);
  const invalid: ((d: Snapshot) => void)[] = [
    (d) => {
      Object.assign(d.manifest, { schema: 2 });
    },
    (d) => {
      delete d.manifest.files["Bows.html"];
    },
    (d) => {
      d.base_items.bow.skills_granted = ["absent"];
    },
    (d) => {
      d.mods.test.stats[0].min = 10;
    },
    (d) => {
      d.mods.test.spawn_weights[0].tag = "absent";
    },
    (d) => {
      d.mods_by_base.Bows.bow.bases.push("bow");
    },
    (d) => {
      d.mods_by_base.Bows.bow.mods.suffix.TestType.test = 4;
    },
    (d) => {
      d.pages.Bows.pools.normal.push(d.pages.Bows.pools.normal[0]);
    },
    (d) => {
      d.pages.Bows.pools.normal[0].code = "absent";
    },
    (d) => {
      d.pages.Bows.pools.normal[0].code = "test";
      d.pages.Bows.pools.normal[0].level = 7;
    },
    (d) => {
      d.pages.Bows.baseName = "other";
    },
  ];
  const dir = temp(),
    first = install(dir, encode(fixture()));
  for (const change of invalid) {
    const data = fixture("1.0.1");
    change(data);
    const json = JSON.stringify(data);
    expect(() => install(dir, gzipSync(sha256(json) + "\n" + json))).toThrow();
    expect(loadCatalog(dir).release).toEqual(first);
  }
});

test("failed updates preserve the active release, rollback works and corrupt active files fall back offline", () => {
  const dir = temp(),
    first = install(dir, encode(fixture("1.0.9")));
  expect(() => rollback(dir)).toThrow(/previous/);
  expect(() => install(dir, Buffer.from("not gzip"))).toThrow();
  expect(() => install(dir, encode(fixture("1.0.8")))).toThrow(/Older/);
  expect(loadCatalog(dir, "1.0.10").stale).toBe(true);
  const next = install(dir, encode(fixture("1.0.10")));
  expect(install(dir, encode(fixture("1.0.10")))).toEqual(next);
  expect(rollback(dir)).toEqual(first);
  expect(rollback(dir)).toEqual(next);
  writeFileSync(join(dir, next.sha256 + ".json.gz"), "broken");
  expect(loadCatalog(dir, "1.0.10")).toMatchObject({
    fallback: true,
    stale: true,
    release: first,
  });
  expect(rollback(dir)).toEqual(first);
  expect(loadCatalog(dir).fallback).toBe(false);
});

test("offline import brackets the patch, observes new pages and verifies raw file digests", () => {
  const dir = temp(),
    d = fixture();
  const write = (name: string, text: string) =>
    writeFileSync(join(dir, name), text);
  for (const key of repoeFiles)
    write(key + ".min.json", JSON.stringify(d[key]));
  for (const file of ["RePoE", "RePoE-end"])
    write(file + ".html", "RePoE - PoE2 version 1.0.0");
  const html =
    '<a href="Bows#ModifiersCalc"><a href="/us/Amulets#ModifiersCalc">';
  expect(pageNames(html + '<a href="New_Class#ModifiersCalc">')).toContain(
    "New_Class",
  );
  write("Modifiers.html", html);
  const view = {
    opt: { ItemClassesCode: "Bow" },
    normal: [
      {
        Name: "of Testing",
        Level: "3",
        ModGenerationTypeID: 2,
        ModFamilyList: ["test"],
        DropChance: "25",
        str: "<span>+(1—4) to Life</span>",
      },
    ],
  };
  const content = "new ModsView(" + JSON.stringify(view) + ");";
  expect(() => importPage("new ModsView(someCode());", "Bows")).toThrow();
  write("Bows.html", content);
  write("Amulets.html", content);
  expect(() => seal(dir, "1.0.1")).toThrow(/mismatch/);
  seal(dir, "1.0.0");
  const result = build(dir);
  expect(result.pages.Bows.pools.normal[0]).toMatchObject({
    rawWeight: 25,
    text: "+(1—4) to Life",
  });
  write("Bows.html", readFileSync(join(dir, "Bows.html"), "utf8") + " ");
  expect(() => build(dir)).toThrow(/checksum/);
});
