import { z } from "zod";
import { plainText } from "../item-text.mts";
import {
  baseIssue,
  rulesFor,
  itemState,
  stateIssue,
  forcedFracture,
  type Rules,
  type ItemState,
  type Target,
} from "./rules.mts";
import { calculateItem, rawValue, type Clarification } from "./properties.mts";
import { goalSources, checkGoal } from "./goal.mts";
import { objective, evaluateGoal } from "./objective.mts";
import { importItem } from "./import.mts";
import { readJson } from "./schema.mts";
import type { loadCatalog } from "./store.mts";

const request = z.discriminatedUnion("kind", [
  z.strictObject({ kind: z.literal("catalog") }),
  z.strictObject({
    kind: z.literal("import"),
    text: z.string().min(1).max(50000),
    baseId: z.string().optional(),
  }),
  z.strictObject({
    kind: z.literal("inspect"),
    item: itemState,
    goal: objective,
  }),
]);
export type CraftRequest = z.infer<typeof request>;
type Snapshot = ReturnType<typeof loadCatalog>;
function catalog({ catalog: c, release, fallback }: Snapshot) {
  const bases = Object.keys(c.applicability)
    .filter((id) => !baseIssue(c, id))
    .map((id) => {
      const { name, item_class: cls, drop_level } = c.data.base_items[id];
      return { id, name, cls, level: drop_level };
    })
    .sort((a, b) => a.name.localeCompare(b.name));
  return { kind: "catalog" as const, bases, release, fallback };
}

function read(
  c: Snapshot["catalog"],
  text: string,
  baseId?: string,
): {
  kind: "import";
  item?: ItemState;
  draft?: ItemState;
  issues: Clarification[];
} {
  if (text.trimStart().startsWith("{")) {
    const item = itemState.parse(readJson(text, "Предмет"));
    const result = calculateItem(rulesFor(c, item.baseId), item);
    return result.status === "calculated"
      ? { kind: "import", item, issues: [] }
      : { kind: "import", issues: result.issues, draft: item };
  }
  const result = importItem(c, text, baseId);
  if (result.status === "calculated")
    return { kind: "import", item: result.item, issues: [] };
  return {
    kind: "import",
    issues: result.issues,
    draft: "draft" in result ? result.draft : undefined,
  };
}

function inspect(
  r: Rules,
  item: ItemState,
  goal: Extract<CraftRequest, { kind: "inspect" }>["goal"],
) {
  const result = calculateItem(r, item);
  const tiers = new Map(r.b.normal.map((t) => [t.modId, t.tierByLevel]));
  const name = (id: string) => r.c.data.base_items[id].name;
  function describe({ modId, via }: Target) {
    const m = r.mods[modId];
    const side =
      m.generation_type === "prefix"
        ? "Префикс"
        : m.generation_type === "suffix"
          ? "Суффикс"
          : "";
    const source = via
      ? name(via)
      : r.corrupted.has(modId)
        ? "Коррапт"
        : r.desecrated.has(modId)
          ? "Десекрация"
          : "Обычный";
    return {
      modId,
      via,
      side,
      source,
      tier: via ? null : tiers.get(modId),
      tags: m.implicit_tags,
      label: plainText(m.text || m.name || modId),
      level: via ? 0 : m.required_level,
      stats: m.stats.map((s) => ({ ...s, scale: rawValue(s.id, 1) })),
    };
  }
  const options = goalSources(r).map((t) => {
    const check = checkGoal(r, item, [t]);
    const fractured = forcedFracture(r, t);
    const manualIssue = stateIssue(r, {
      ...item,
      affixes: [...item.affixes, { ...t, fractured }],
    });
    return {
      ...describe(t),
      fractured,
      canAdd: !r.corrupted.has(t.modId),
      manualIssue: manualIssue?.reason,
      issue:
        check.status === "blocked" || check.status === "unknown"
          ? check.reason
          : undefined,
    };
  });
  const affixes = item.affixes
    .filter(
      (a) =>
        Object.hasOwn(r.mods, a.modId) &&
        (!a.via || Object.hasOwn(r.c.data.base_items, a.via)),
    )
    .map((a) => {
      const info = describe(a);
      return {
        ...info,
        values: a.values,
        source:
          (a.fractured ? "Закреплено · " : "") +
          (a.desecrated ? "Десекрация" : info.source),
      };
    });
  if (item.corruption && r.corrupted.has(item.corruption))
    affixes.push({
      ...describe({ modId: item.corruption }),
      values: item.corruptionValues,
    });
  return {
    kind: "inspect" as const,
    options,
    affixes,
    tags: r.b.base.tags,
    magicOnly: r.magicOnly,
    implicits: r.b.base.implicits.map((modId) => describe({ modId })),
    augments: item.augments
      .filter((id) => r.augments.has(id))
      .map((id) => name(id) + " · " + plainText(r.augmentLines.get(id) ?? "")),
    free: result.free,
    issues: result.issues,
    assessment: evaluateGoal(r, item, goal, result),
  };
}

export function createBuilder(snapshot: Snapshot) {
  let rules: Rules | undefined;
  return (input: unknown) => {
    const data = request.parse(input);
    if (data.kind === "catalog") return catalog(snapshot);
    if (data.kind === "import")
      return read(snapshot.catalog, data.text, data.baseId);
    if (rules?.b.id !== data.item.baseId)
      rules = rulesFor(snapshot.catalog, data.item.baseId);
    return inspect(rules, data.item, data.goal);
  };
}
export type CraftResponse = ReturnType<ReturnType<typeof createBuilder>>;
export type Inspection = Extract<CraftResponse, { kind: "inspect" }>;
export type Option = Inspection["options"][number];
