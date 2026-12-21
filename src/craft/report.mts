import { isDeepStrictEqual } from "node:util";
import { plainText, textKey, statTemplate } from "../item-text.mts";
import type { Catalog } from "./catalog.mts";
import { rulesFor, rulesPatch } from "./rules.mts";

type TradeStat = { id: string; text: string };
function counts(values: string[]) {
  const totals: Record<string, number> = Object.create(null);
  for (const key of values) totals[key] = (totals[key] ?? 0) + 1;
  return totals;
}

export function summary(c: Catalog) {
  const d = c.data;
  const baseRows = Object.values(c.applicability);
  const withAffixes = baseRows.filter(
    (b) => b.pool.mods.prefix || b.pool.mods.suffix,
  );
  return {
    patch: d.manifest.patch,
    capturedAt: d.manifest.capturedAt,
    classes: Object.keys(d.item_classes).length,
    bases: baseRows.length,
    rarities: c.rarities,
    classesWithAffixes: new Set(withAffixes.map((b) => b.classId)).size,
    basesWithAffixes: withAffixes.length,
    releases: counts(Object.values(d.base_items).map((b) => b.release_state)),
    uniques: Object.keys(d.uniques).length,
    mods: Object.keys(d.mods).length,
    domains: counts(Object.values(d.mods).map((m) => m.domain)),
    generations: counts(Object.values(d.mods).map((m) => m.generation_type)),
    consumables: counts(Object.values(c.consumables)),
    mechanisms: c.mechanisms,
    pages: Object.keys(d.pages).length,
    sourceGaps: d.gaps,
    basesWithOnePage: baseRows.filter((b) => b.pages.length === 1).length,
    observations: c.links.length,
    unresolved: c.unresolved.length,
    unresolvedByMechanic: counts(c.unresolved.map((x) => x.mechanic)),
    weights: Object.values(c.weights).reduce(
      (n, t) => n + Object.keys(t).length,
      0,
    ),
    weightGaps: counts(
      c.links.flatMap((x) => (x.weightGap ? [x.weightGap] : [])),
    ),
    unresolvedUniques: c.unresolvedUniques.length,
    rules: d.manifest.patch === rulesPatch ? "partial" : "unverified",
    probabilities: d.manifest.patch === rulesPatch ? "partial" : "unverified",
  };
}

function add(index: Map<string, Set<string>>, key: string, id: string) {
  if (!key) return;
  let ids = index.get(key);
  if (!ids) index.set(key, (ids = new Set()));
  ids.add(id);
}

// Trade templates identify possible display equivalents only. In particular,
// one stat can be shared by different domains, tiers and option IDs.
export function compareLegacy(c: Catalog, bases: string[], stats: TradeStat[]) {
  const baseIds = new Map<string, Set<string>>(),
    statIds = new Map<string, Set<string>>();
  for (const [id, b] of Object.entries(c.data.base_items))
    add(baseIds, textKey(b.name), id);
  for (const stat of stats) add(statIds, textKey(stat.text), stat.id);
  const names = new Set(bases.map(textKey)),
    matchedStats = new Set<string>();
  const baseMatches = bases.map((name, index) => ({
    index,
    name,
    candidates: [...(baseIds.get(textKey(name)) ?? [])],
  }));
  const modMatches = Object.entries(c.data.mods).map(([id, m]) => {
    const text = plainText(m.text ?? "");
    const candidates = new Set<string>();
    if (text)
      for (const line of [text, ...text.split("\n")]) {
        for (const key of [textKey(line), statTemplate(line)]) {
          for (const sid of statIds.get(key) ?? []) {
            candidates.add(sid);
            matchedStats.add(sid);
          }
        }
      }
    return { id, candidates: [...candidates] };
  });
  const repeated = Object.entries(counts(stats.map((s) => s.id))).filter(
    ([, n]) => n > 1,
  );
  return {
    baseMatches,
    missingBaseNames: Object.keys(c.data.base_items).filter(
      (id) => !names.has(textKey(c.data.base_items[id].name)),
    ),
    modMatches,
    repeatedTradeIds: Object.fromEntries(repeated),
    unmatchedStats: stats.filter((s) => !matchedStats.has(s.id)),
    ambiguousBases: baseMatches.filter((x) => x.candidates.length > 1).length,
    ambiguousMods: modMatches.filter((x) => x.candidates.length > 1).length,
  };
}

export function report(c: Catalog, bases: string[], stats: TradeStat[]) {
  const d = c.data;
  const matrix = Object.fromEntries(
    Object.entries(c.applicability).map(([id, b]) => {
      const page = b.pages.length === 1 ? b.pages[0] : undefined;
      const normal = ["prefix", "suffix"].flatMap((side) =>
        Object.values(b.pool.mods[side] ?? {}).flatMap((tiers) =>
          Object.keys(tiers),
        ),
      );
      const weighted = page
        ? normal.filter((mid) => c.weights[page][mid]).length
        : 0;
      const rules = rulesFor(c, id);
      return [
        id,
        {
          classId: b.classId,
          name: d.base_items[id].name,
          release: d.base_items[id].release_state,
          pages: b.pages,
          status: page ? "mapped" : b.pages.length ? "ambiguous" : "no-page",
          normal: normal.length,
          weighted,
          implicit: d.base_items[id].implicits.length,
          rules: rules.support ? "unverified" : "partial",
          ruleGap: rules.support?.reason,
          ruleSources: rules.support
            ? undefined
            : {
                guaranteed: rules.guaranteed.size,
                desecrated: rules.desecrated.size,
                corrupted: rules.corrupted.size,
                augments: rules.augments.size,
                unresolved: [...rules.unresolved],
              },
          probabilities: rules.support
            ? "unverified"
            : normal.length > 0 && weighted === normal.length
              ? "verified"
              : weighted > 0
                ? "partial"
                : "unverified",
        },
      ];
    }),
  );
  const uniqueIds = Object.entries(d.uniques);
  const duplicateNames = counts(uniqueIds.map(([, u]) => u.id));
  return {
    summary: summary(c),
    manifest: d.manifest,
    classes: d.item_classes,
    classBases: c.classBases,
    matrix,
    pageMechanics: c.coverage,
    consumables: c.consumables,
    links: c.links,
    unresolved: c.unresolved,
    missingWeights: c.missingWeights,
    unlinkedMods: c.unlinkedMods,
    unnamedClasses: Object.keys(d.item_classes).filter(
      (id) => !d.item_classes[id].name,
    ),
    unnamedBases: Object.keys(d.base_items).filter(
      (id) => !d.base_items[id].name,
    ),
    unresolvedUniques: c.unresolvedUniques,
    repeatedUniqueLabels: uniqueIds
      .filter(([, u]) => duplicateNames[u.id] > 1)
      .map(([index, u]) => ({ index, label: u.id })),
    legacy: compareLegacy(c, bases, stats),
  };
}

function changes(
  before: Record<string, unknown>,
  after: Record<string, unknown>,
) {
  return {
    added: Object.keys(after).filter((k) => !Object.hasOwn(before, k)),
    removed: Object.keys(before).filter((k) => !Object.hasOwn(after, k)),
    changed: Object.keys(after).filter(
      (k) =>
        Object.hasOwn(before, k) && !isDeepStrictEqual(before[k], after[k]),
    ),
  };
}
function weights(c: Catalog) {
  return Object.fromEntries(
    Object.entries(c.weights).flatMap(([page, rows]) =>
      Object.entries(rows).map(([id, row]) => [page + "/" + id, row.value]),
    ),
  );
}
export function diff(a: Catalog, b: Catalog) {
  const d = a.data,
    n = b.data;
  return {
    from: d.manifest.patch,
    to: n.manifest.patch,
    classes: changes(d.item_classes, n.item_classes),
    bases: changes(d.base_items, n.base_items),
    mods: changes(d.mods, n.mods),
    ranges: changes(a.ranges, b.ranges),
    conditions: changes(a.conditions, b.conditions),
    applicability: changes(d.mods_by_base, n.mods_by_base),
    pageBases: changes(a.pageBases, b.pageBases),
    uniques: changes(d.uniques, n.uniques),
    augments: changes(d.augments, n.augments),
    consumables: changes(a.consumables, b.consumables),
    observations: changes(d.pages, n.pages),
    mechanics: changes(a.coverage, b.coverage),
    weights: changes(weights(a), weights(b)),
    sources: changes(d.manifest.files, n.manifest.files),
    gaps: changes(d.gaps, n.gaps),
    tags: changes(counts(d.tags), counts(n.tags)),
  };
}
