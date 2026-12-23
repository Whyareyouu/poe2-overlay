import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, test } from "vitest";
import { checkCraftCatalogUpdate } from "../electron/craft-updater";
import { validate } from "../electron/config";
import { defaults } from "../src/model";
import { unidentifiedUniques, type Book } from "../src/price";
import {
  SEARCH_SEED,
  askedWait,
  learnHeaders,
  loadPersistedLimits,
  othersSearching,
  readyAt,
  savePersistedLimits,
  spendSlot,
} from "../electron/trade-limits";
import {
  applyHabits,
  habitKey,
  habitOf,
  learnHabits,
  type Habits,
} from "../src/habits";
import { parse, type Filter } from "../src/item";
import { compare, type TradeResult } from "../src/listings";
import { estimateFilterChance, isRareCombination } from "../src/search";
import { askFromFilters, coversAsk, siftTradeResult } from "../src/sift";
import { loadCatalog } from "../src/craft/store.mts";
import { rulesFor, type ItemState } from "../src/craft/rules.mts";
import { proposeGoals, rateItem } from "../src/craft/value.mts";
import { diagnoseReach } from "../src/craft/reach.mts";
import { itemCraftingClues, originOfAffix } from "../src/craft/origin.mts";
import { answerAffixEdit, buildObjectiveFromCardEdit } from "../src/craft/change.mts";
import { nonGearGuides } from "../src/craft/nongear.mts";

describe("Trade improvements (2.1–2.5)", () => {
  test("2.1 coversAsk & siftTradeResult filter narrower queries locally", () => {
    const baseFilters: Filter[] = [
      { group: "identity", id: "category", label: "Boots", enabled: true, option: "armour.boots" },
      { group: "stat", id: "explicit.stat_3299347043", label: "+60 to maximum Life", enabled: true, min: 50 },
      { group: "stat", id: "explicit.stat_2250533757", label: "25% increased Movement Speed", enabled: false, min: 25 },
    ];
    const narrowerFilters: Filter[] = [
      baseFilters[0]!,
      { ...baseFilters[1]!, min: 70 },
      { ...baseFilters[2]!, enabled: true },
    ];
    const widerFilters: Filter[] = [
      baseFilters[0]!,
      { ...baseFilters[1]!, min: 30 },
      baseFilters[2]!,
    ];

    const sent = askFromFilters("Standard", baseFilters);
    const narrower = askFromFilters("Standard", narrowerFilters);
    const wider = askFromFilters("Standard", widerFilters);

    expect(coversAsk(sent, narrower)).toBe(true);
    expect(coversAsk(sent, wider)).toBe(false);

    const fetched: TradeResult = {
      id: "abc",
      at: Date.now(),
      listings: [
        {
          item: {
            typeLine: "Rawhide Boots",
            explicitMods: ["+80 to maximum Life", "30% increased Movement Speed"],
          },
          listing: { price: { amount: 10, currency: "exalted" } },
        },
        {
          item: {
            typeLine: "Rawhide Boots",
            explicitMods: ["+60 to maximum Life", "30% increased Movement Speed"],
          },
          listing: { price: { amount: 5, currency: "exalted" } },
        },
      ],
    };
    const sifted = siftTradeResult(fetched, sent, narrower);
    expect(sifted.listings).toHaveLength(1);
    expect(sifted.listings[0]!.listing.price?.amount).toBe(10);
  });

  test("2.2 probabilistic rarity detects over-constrained combinations", () => {
    const t1: Filter = {
      group: "stat",
      id: "explicit.stat_1",
      label: "+2 to Level of all Spell Skills",
      template: "# to level of all spell skills",
      enabled: true,
      min: 2,
      tiers: ["P1"],
    };
    expect(estimateFilterChance(t1)).toBeLessThan(0.1);
    expect(isRareCombination([t1, t1, t1, t1])).toBe(true);
  });

  test("2.3 habits learn after 2 consecutive items and reset on 1 reversal", () => {
    const f: Filter = {
      group: "stat",
      id: "explicit.stat_3299347043",
      tag: "explicit",
      label: "+60 to maximum Life",
      enabled: false,
    };
    const key = habitKey("armour.boots", f);
    let h: Habits = {};
    h = learnHabits(h, [{ key, base: false, now: true }]);
    expect(habitOf(h, key)).toBeNull();
    h = learnHabits(h, [{ key, base: false, now: true }]);
    expect(habitOf(h, key)).toBe(true);

    const applied = applyHabits("armour.boots", [f], h);
    expect(applied[0]!.enabled).toBe(true);

    // Reversing once forgets the habit.
    h = learnHabits(h, [{ key, base: false, now: false }]);
    expect(habitOf(h, key)).toBeNull();
  });

  test("2.4 compare computes per-line diffs and detects common Unique lines", () => {
    const parsed = parse([
      "Item Class: Helmets",
      "Rarity: Unique",
      "Goldrim",
      "Felt Cap",
      "--------",
      "Evasion Rating: 50",
      "--------",
      "+30% to all Elemental Resistances",
      "10% increased Rarity of Items found",
    ].join("\n"));
    const result: TradeResult = {
      id: "u1",
      at: Date.now(),
      listings: [35, 32, 28].map((res) => ({
        item: {
          name: "Goldrim",
          typeLine: "Felt Cap",
          explicitMods: [
            `+${res}% to all Elemental Resistances`,
            "10% increased Rarity of Items found",
          ],
        },
        listing: { price: { amount: 5, currency: "exalted" } },
      })),
    };
    const cmp = compare(result, parsed, parsed.filters);
    expect(cmp.commonLines.has("10% increased Rarity of Items found")).toBe(true);
    expect(cmp.offers[0]!.lineDiffs.get(0)?.delta).toBe(5);
  });

  test("2.5 trade-limits detects shared IP traffic and persists to disk", () => {
    const now = 1_700_000_000_000;
    let lim = spendSlot(SEARCH_SEED(), now);
    const headers = new Map<string, string>([
      ["x-rate-limit-rules", "Ip"],
      ["x-rate-limit-Ip", "5:10:60,15:60:120"],
      ["x-rate-limit-Ip-state", "4:10:0,5:60:0"],
    ]);
    lim = learnHeaders(lim, (k) => headers.get(k) ?? null, now + 100);
    expect(othersSearching(lim, now + 200)).toBe(true);
    expect(readyAt(lim, now + 200)).toBeGreaterThan(now);
    expect(askedWait("45", now)).toBe(45_000);

    const dir = mkdtempSync(path.join(os.tmpdir(), "wl-limits-"));
    try {
      const file = path.join(dir, "limits.json");
      savePersistedLimits(file, { search: lim, fetch: SEARCH_SEED() });
      const loaded = loadPersistedLimits(file);
      expect(loaded.search.tiers.length).toBeGreaterThan(0);
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});

describe("Craft improvements (1.1–1.3, 1.5–1.6)", () => {
  const snap = loadCatalog("data/craft");
  const bootBaseId = Object.keys(snap.catalog.applicability).find(
    (id) => snap.catalog.data.base_items[id]?.name === "Rawhide Boots",
  )!;
  const r = rulesFor(snap.catalog, bootBaseId);

  test("1.1 rateItem and proposeGoals generate valid Starter/Good/Top objectives", () => {
    const msMod = r.b.normal.find((t) =>
      (r.mods[t.modId]?.text ?? "").includes("Movement Speed") && t.tierByLevel === 1,
    );
    expect(msMod).toBeDefined();
    const item: ItemState = {
      baseId: bootBaseId,
      ilvl: 82,
      rarity: "Rare",
      quality: 20,
      affixes: [{ modId: msMod!.modId, fractured: true }],
      augments: [],
      sockets: 1,
    };
    const rating = rateItem(r, item);
    expect(rating).not.toBeNull();
    expect(rating!.good).toBe(1);

    const proposals = proposeGoals(r, item);
    expect(proposals.length).toBeGreaterThanOrEqual(2);
    expect(proposals[0]!.keptModIds).toContain(msMod!.modId);
    expect(proposals[0]!.goal.length).toBeGreaterThanOrEqual(2);
  });

  test("1.2 inline edit answers fractured/corrupted blocks and builds objective", () => {
    const msMod = r.b.normal.find((t) =>
      (r.mods[t.modId]?.text ?? "").includes("Movement Speed"),
    )!;
    const lifeMod = r.b.normal.find((t) =>
      (r.mods[t.modId]?.text ?? "").includes("maximum Life"),
    )!;
    const item: ItemState = {
      baseId: bootBaseId,
      ilvl: 82,
      rarity: "Rare",
      quality: 0,
      affixes: [
        { modId: msMod.modId, fractured: true },
        { modId: lifeMod.modId },
      ],
      augments: [],
      sockets: 0,
    };
    expect(answerAffixEdit(r, item, msMod.modId, "remove").ok).toBe(false);
    expect(answerAffixEdit(r, item, lifeMod.modId, "remove").ok).toBe(true);

    const goal = buildObjectiveFromCardEdit(r, item, {
      removeModIds: [lifeMod.modId],
      addModIds: [],
    });
    expect(goal.some((g) => g.priority === "required" && g.protect)).toBe(true);
    expect(goal.some((g) => g.priority === "unwanted")).toBe(true);
  });

  test("1.3 diagnoseReach distinguishes have, now, later, never", () => {
    const highMod = r.b.normal.find((t) => (r.mods[t.modId]?.required_level ?? 0) >= 70)!;
    const lowItem: ItemState = {
      baseId: bootBaseId,
      ilvl: 10,
      rarity: "Normal",
      quality: 0,
      affixes: [],
      augments: [],
      sockets: 0,
    };
    expect(diagnoseReach(r, lowItem, { modId: highMod.modId }).state).toBe("never");

    const corruptedItem: ItemState = { ...lowItem, ilvl: 82, corrupted: true };
    expect(diagnoseReach(r, corruptedItem, { modId: highMod.modId }).state).toBe("never");

    const haveItem: ItemState = {
      ...lowItem,
      ilvl: 82,
      rarity: "Rare",
      affixes: [{ modId: highMod.modId }],
    };
    expect(diagnoseReach(r, haveItem, { modId: highMod.modId }).state).toBe("have");
  });

  test("1.5 originOfAffix & itemCraftingClues identify item history", () => {
    const mod = r.b.normal[0]!;
    const item: ItemState = {
      baseId: bootBaseId,
      ilvl: 82,
      rarity: "Rare",
      quality: 20,
      affixes: [{ modId: mod.modId, fractured: true }],
      augments: [],
      sockets: 1,
      corrupted: true,
    };
    expect(originOfAffix(r, item.affixes[0]!).kind).toBe("fracture");
    const clues = itemCraftingClues(r, item);
    expect(clues.some((c) => c.icon === "fracture")).toBe(true);
    expect(clues.some((c) => c.icon === "vaal")).toBe(true);
    expect(clues.some((c) => c.icon === "quality")).toBe(true);
  });

  test("1.6 nonGearGuides covers Skill Gems, Soul Cores, and Starlit Ore", () => {
    const gem = parse([
      "Item Class: Skill Gems",
      "Rarity: Gem",
      "Spark",
      "--------",
      "Level: 18",
      "Quality: +10%",
    ].join("\n"));
    const gemTips = nonGearGuides(gem);
    expect(gemTips.some((t) => t.id === "gem-level")).toBe(true);
    expect(gemTips.some((t) => t.id === "gem-sockets")).toBe(true);
    expect(gemTips.some((t) => t.id === "gem-vaal")).toBe(true);

    const ore = parse([
      "Item Class: Stackable Currency",
      "Rarity: Currency",
      "Starlit Ore",
      "--------",
      "Stack Size: 1/10",
    ].join("\n"));
    expect(nonGearGuides(ore)[0]?.title).toContain("Serle's Grit");
  });

  test("craft catalog auto-updater verifies checksum and installs atomically", async () => {
    const active = JSON.parse(readFileSync("data/craft/active.json", "utf8")) as {
      schema: 1;
      active: { patch: string; sha256: string };
    };
    const archiveBytes = readFileSync(
      path.join("data/craft", `${active.active.sha256}.json.gz`),
    );

    const dir = mkdtempSync(path.join(os.tmpdir(), "wl-craft-upd-"));
    try {
      const mockFetch = (async (url: string | URL) => {
        const s = String(url);
        if (s.endsWith("active.json")) {
          return new Response(JSON.stringify(active), { status: 200 });
        }
        if (s.endsWith(`${active.active.sha256}.json.gz`)) {
          return new Response(archiveBytes, { status: 200 });
        }
        return new Response("not found", { status: 404 });
      }) as typeof fetch;

      // Fresh user dir with empty bundled dir -> installs remote snapshot.
      const res = await checkCraftCatalogUpdate({
        userCraftDir: path.join(dir, "user"),
        bundledCraftDir: path.join(dir, "empty-bundled"),
        baseUrl: "https://example.invalid/data/",
        fetchFn: mockFetch,
      });
      expect(res.updated).toBe(true);
      expect(res.sha256).toBe(active.active.sha256);

      // Second check sees same sha256 -> skips download.
      const second = await checkCraftCatalogUpdate({
        userCraftDir: path.join(dir, "user"),
        bundledCraftDir: path.join(dir, "empty-bundled"),
        baseUrl: "https://example.invalid/data/",
        fetchFn: mockFetch,
      });
      expect(second.updated).toBe(false);
      expect(second.reason).toBe("up_to_date");

      // Corrupted archive fails checksum verification.
      const badFetch = (async (url: string | URL) => {
        if (String(url).endsWith("active.json")) {
          return new Response(JSON.stringify(active), { status: 200 });
        }
        return new Response(Buffer.from("corrupted-bytes"), { status: 200 });
      }) as typeof fetch;
      const bad = await checkCraftCatalogUpdate({
        userCraftDir: path.join(dir, "user-bad"),
        bundledCraftDir: path.join(dir, "empty-bundled"),
        baseUrl: "https://example.invalid/data/",
        fetchFn: badFetch,
      });
      expect(bad.updated).toBe(false);
      expect(bad.reason).toBe("checksum_mismatch");
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  test("unidentifiedUniques returns all matching Uniques sorted by price and excludes Runemastered", () => {
    const book: Book = {
      League: "Standard",
      Leagues: ["Standard"],
      Rates: { exalted: 1, chaos: 10, divine: 200 },
      Prices: {
        "Headhunter Heavy Belt": 12000,
        "Meginord's Girdle Heavy Belt": 5,
        "Headhunter Runemastered Heavy Belt": 50000,
        "Goldrim Felt Cap": 15,
      },
      UniqueCategories: {
        "Headhunter Heavy Belt": "belt",
        "Meginord's Girdle Heavy Belt": "belt",
        "Headhunter Runemastered Heavy Belt": "belt",
        "Goldrim Felt Cap": "helmet",
      },
      Updated: 1700000000,
      Stale: false,
    };
    const res = unidentifiedUniques(book, "Heavy Belt");
    expect(res).toBeDefined();
    expect(res!.candidates.map((c) => c.name)).toEqual([
      "Headhunter",
      "Meginord's Girdle",
    ]);
    expect(res!.min).toBe(5);
    expect(res!.max).toBe(12000);
  });

  test("config validation accepts default Alt+I inventory hotkey", () => {
    expect(validate({ ...defaults }).inventory).toBe("Alt+I");
    expect(() => validate({ ...defaults, inventory: "x".repeat(41) })).toThrow();
  });
});
