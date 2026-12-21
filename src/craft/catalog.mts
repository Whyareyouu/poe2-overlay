import type { Mod, Observation, Page, Snapshot } from "./schema.mts";
import { plainText } from "../item-text.mts";

type Base = Snapshot["base_items"][string];
type Pool = Snapshot["mods_by_base"][string][string];

export const rarities = ["Normal", "Magic", "Rare", "Unique"] as const;
const generation: Record<number, string> = {
  1: "prefix",
  2: "suffix",
  3: "unique",
  5: "corrupted",
};
const mapTags: Record<string, string> = {
  Waystones_low_tier: "map_key_low",
  Waystones_mid_tier: "map_key_medium",
  Waystones_top_tier: "map_key_high",
};

function targets(page: string, p: Page, b: Base) {
  if (
    p.classId !== b.item_class ||
    (p.baseName && p.baseName !== b.name) ||
    (p.tag && !b.tags.includes(p.tag))
  )
    return false;
  // The highest tier has no dedicated page. Do not silently give it the high-tier weights.
  if (p.classId === "Map") return b.tags.includes(mapTags[page]);
  return true;
}

function category(key: string, b: Base) {
  if (b.item_class === "Omen") return "omen";
  if (b.item_class === "SoulCore") return "augment";
  if (!/Currency|Incubator|GemStackable/.test(b.item_class)) return undefined;
  if (key.includes("/AbyssalBenchTicket")) return "desecration";
  return (
    b.tags.find((t) =>
      [
        "essence",
        "catalyst",
        "jewel_catalyst",
        "quality_currency",
        "socket_currency",
        "currency_shard",
        "incursion_currency",
      ].includes(t),
    ) ?? "currency"
  );
}

function signature(side: string, level: number, families: string[]) {
  return JSON.stringify([side, level, [...families].sort()]);
}

function add(index: Map<string, string[]>, key: string, id: string) {
  const group = index.get(key);
  if (group) group.push(id);
  else index.set(key, [id]);
}

type Evidence = { page: string; mechanic: string; row: number };
type Link = Evidence & {
  modId?: string;
  consumableId?: string;
  modCandidates?: string[];
  consumableCandidates?: string[];
  weightGap?: "no-match" | "no-weight" | "conflicting-values";
};
type Coverage = {
  rows: number;
  linked: number;
  weighted: number;
  rules: "unverified";
  probabilities: "unverified";
  weights: "unknown" | "partial" | "observed";
};
export type Catalog = ReturnType<typeof indexCatalog>;

// Tables are derived on load from the same validated snapshot. Do not persist a
// second copy of the associations that could drift from the underlying patch.
export function indexCatalog(s: Snapshot) {
  const bySignature = new Map<string, string[]>(),
    byName = new Map<string, string[]>();
  const ranges: Record<string, Mod["stats"]> = {},
    conditions: Record<
      string,
      Pick<
        Mod,
        "required_level" | "spawn_weights" | "generation_weights" | "groups"
      >
    > = {};
  for (const [id, m] of Object.entries(s.mods)) {
    const { required_level, spawn_weights, generation_weights, groups } = m;
    ranges[id] = m.stats;
    conditions[id] = {
      required_level,
      spawn_weights,
      generation_weights,
      groups,
    };
    add(bySignature, signature(m.generation_type, required_level, groups), id);
  }
  const consumables: Record<string, string> = {};
  const classBases: Record<string, string[]> = Object.fromEntries(
    Object.keys(s.item_classes).map((id) => [id, []]),
  );
  for (const [id, b] of Object.entries(s.base_items)) {
    classBases[b.item_class].push(id);
    const kind = category(id, b);
    if (kind) {
      consumables[id] = kind;
      if (b.name) add(byName, b.name, id);
    }
  }
  const applicability: Record<
    string,
    { classId: string; pool: Pool; pages: string[] }
  > = {};
  const pageBases: Record<string, string[]> = {};
  for (const [page, p] of Object.entries(s.pages)) {
    pageBases[page] = Object.keys(s.base_items).filter((id) =>
      targets(page, p, s.base_items[id]),
    );
    if (!pageBases[page].length)
      throw Error("No matching base for PoE2DB page: " + page);
  }
  for (const groups of Object.values(s.mods_by_base)) {
    for (const pool of Object.values(groups)) {
      for (const id of pool.bases)
        applicability[id] = {
          classId: s.base_items[id].item_class,
          pool,
          pages: [],
        };
    }
  }
  for (const [page, bases] of Object.entries(pageBases))
    for (const id of bases) applicability[id].pages.push(page);

  const links: Link[] = [],
    unresolved: Link[] = [];
  const specialByPage: Record<string, Link[]> = {};
  const coverage: Record<string, Record<string, Coverage>> = {};
  const weights: Record<
    string,
    Record<string, { value: number; source: Evidence }>
  > = {};
  const missingWeights: Record<string, string[]> = {};
  const linkedMods = new Set<string>();
  const mechanisms = new Set<string>();
  for (const [page, p] of Object.entries(s.pages)) {
    specialByPage[page] = [];
    const normal = new Set<string>();
    for (const id of pageBases[page]) {
      const pool = applicability[id].pool;
      for (const side of ["prefix", "suffix"]) {
        for (const types of Object.values(pool.mods[side] ?? {}))
          for (const mid of Object.keys(types)) normal.add(mid);
      }
    }
    const pageWeights = (weights[page] = {} as (typeof weights)[string]);
    const matrix = (coverage[page] = {} as Record<string, Coverage>);
    const seen = new Set<string>();
    for (const [mechanic, rows] of Object.entries(p.pools)) {
      mechanisms.add(mechanic);
      let linked = 0,
        weighted = 0;
      for (const [row, r] of rows.entries()) {
        const origin = { page, mechanic, row };
        const link: Link = { ...origin };
        const augment = mechanic === "socketable" || mechanic === "bonded";
        const itemIds = (byName.get(r.name) ?? []).filter(
          (id) => !augment || s.augments[id],
        );
        if (
          augment ||
          ["essence", "perfect_essence", "liquid"].includes(mechanic)
        ) {
          if (itemIds.length === 1) link.consumableId = itemIds[0];
          else link.consumableCandidates = itemIds;
        }
        if (!augment) {
          const side = generation[r.generation];
          const options =
            bySignature.get(signature(side, r.level, r.families)) ?? [];
          const ids = matchMods(s, r, mechanic, options, normal);
          if (ids.length === 1) link.modId = ids[0];
          else link.modCandidates = ids;
        }
        links.push(link);
        if (link.modCandidates || link.consumableCandidates)
          unresolved.push(link);
        else linked++;
        if (link.modId) linkedMods.add(link.modId);
        if (mechanic !== "normal") {
          specialByPage[page].push(link);
          continue;
        }
        if (!link.modId) {
          link.weightGap = "no-match";
          continue;
        }
        if (seen.has(link.modId))
          throw Error("Duplicate weight: " + page + " / " + link.modId);
        seen.add(link.modId);
        // PoE2DB also emits placeholder 0/1 flags, including entire pages of ones.
        if (r.rawWeight === null || r.rawWeight <= 1) {
          link.weightGap = "no-weight";
          continue;
        }
        // Some bilingual exports reorder lines on hybrid affixes.
        if (
          !r.text ||
          values(r.text) !== values(s.mods[link.modId].text ?? "")
        ) {
          link.weightGap = "conflicting-values";
          continue;
        }
        pageWeights[link.modId] = { value: r.rawWeight, source: origin };
        weighted++;
      }
      matrix[mechanic] = {
        rows: rows.length,
        linked,
        weighted,
        rules: "unverified",
        probabilities: "unverified",
        weights:
          weighted === 0
            ? "unknown"
            : weighted === rows.length
              ? "observed"
              : "partial",
      };
    }
    missingWeights[page] = [...normal].filter((id) => !pageWeights[id]);
    if (missingWeights[page].length && matrix.normal?.weights === "observed")
      matrix.normal.weights = "partial";
  }
  const unresolvedUniques = Object.keys(s.uniques).filter(
    (id) => !s.item_classes[s.uniques[id].item_class],
  );
  const unlinkedMods = Object.keys(s.mods).filter((id) => !linkedMods.has(id));
  return {
    data: s,
    rarities,
    ranges,
    conditions,
    applicability,
    classBases,
    consumables,
    mechanisms: [...mechanisms].sort(),
    pageBases,
    coverage,
    links,
    specialByPage,
    weights,
    missingWeights,
    unresolved,
    unresolvedUniques,
    unlinkedMods,
  };
}

function values(text: string) {
  return plainText(text)
    .replace(/—/g, "-")
    .split("\n")
    .map((line) => (line.match(/[+-]?\d+(?:\.\d+)?/g) ?? []).join(","))
    .sort()
    .join(";");
}

function matchMods(
  s: Snapshot,
  r: Observation,
  mechanic: string,
  options: string[],
  normal: Set<string>,
) {
  if (r.code) {
    if (
      !options.includes(r.code) ||
      (mechanic === "normal" && !normal.has(r.code))
    )
      throw Error("Incompatible PoE2DB code: " + r.code);
    return [r.code];
  }
  return options.filter((id) => {
    const m = s.mods[id];
    if (mechanic === "normal" && !normal.has(id)) return false;
    if (mechanic === "desecrated" && m.domain !== "desecrated") return false;
    if (r.name !== id && r.name !== m.name) return false;
    return (
      !r.spawnTags.length ||
      r.spawnTags.join(",") === m.spawn_weights.map((w) => w.tag).join(",")
    );
  });
}

// Enumerates evidence, not the result of applying an orb. A page may cover
// several bases; only their own RePoE pool determines which normal rows belong.
export function forBase(c: Catalog, id: string) {
  if (!Object.hasOwn(c.applicability, id)) throw Error("Unknown base: " + id);
  const base = c.applicability[id];
  const page = base.pages.length === 1 ? base.pages[0] : undefined;
  const normal = [];
  for (const side of ["prefix", "suffix"]) {
    for (const [family, tiers] of Object.entries(base.pool.mods[side] ?? {})) {
      const entries = Object.entries(tiers).sort((a, b) => b[1] - a[1]);
      const distinct =
        new Set(entries.map(([, level]) => level)).size === entries.length;
      for (const [i, [modId, level]] of entries.entries()) {
        const { name, text, groups } = c.data.mods[modId];
        normal.push({
          modId,
          side,
          family,
          level,
          name,
          text,
          groups,
          stats: c.ranges[modId],
          tierByLevel: distinct ? i + 1 : null,
          weight: page ? (c.weights[page][modId] ?? null) : null,
        });
      }
    }
  }
  const item = c.data.base_items[id];
  const { prefix, suffix, ...otherPools } = base.pool.mods;
  return {
    id,
    classId: base.classId,
    base: item,
    pages: base.pages,
    normal,
    otherPools,
    implicits: item.implicits.map((modId) => ({
      modId,
      ...c.data.mods[modId],
    })),
    skills: (item.skills_granted ?? []).map((gem) => ({
      id: gem,
      name: c.data.base_items[gem].name,
    })),
    mechanisms: page ? c.coverage[page] : null,
  };
}

// Special tables are evidence at page scope. Keep them separate from exact
// base pools, because sharing a page does not grant every special modifier.
export function specialObservations(c: Catalog, id: string) {
  if (!Object.hasOwn(c.applicability, id)) throw Error("Unknown base: " + id);
  const pages = c.applicability[id].pages;
  return pages
    .flatMap((page) => c.specialByPage[page])
    .map((link) => ({
      ...link,
      observation: c.data.pages[link.page].pools[link.mechanic][link.row],
    }));
}
