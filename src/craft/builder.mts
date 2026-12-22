import { z } from "zod";
import { plainText } from "../item-text.mts";
import {
  baseIssue,
  rulesFor,
  itemState,
  stateIssue,
  forcedFracture,
  crafted,
  influenceTagForMod,
  type Rules,
  type ItemState,
  type Target,
} from "./rules.mts";
import { calculateItem, rawValue, type Clarification } from "./properties.mts";
import { goalSources, checkGoal } from "./goal.mts";
import { objective, evaluateGoal } from "./objective.mts";
import { importItem } from "./import.mts";
import { readJson } from "./schema.mts";
import { oddsTable } from "./odds.mts";
import { craftLimitsSchema, planCraft } from "./planner.mts";
import { priceSheetSchema } from "./pricing.mts";
import { compareStrategies } from "./strategies.mts";
import { diffItems, proposeExpenses } from "./session.mts";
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
  z.strictObject({
    kind: z.literal("odds"),
    item: itemState,
    goal: objective,
    includeUnmodelled: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("plan"),
    item: itemState,
    goal: objective,
    priceSheet: priceSheetSchema.optional(),
    limits: craftLimitsSchema.optional(),
  }),
  z.strictObject({
    kind: z.literal("diff-propose"),
    before: itemState,
    after: itemState,
    priceSheet: priceSheetSchema,
    plannedConsumables: z.array(z.string()).default([]),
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
    const infTag = !via ? influenceTagForMod(r, modId) : undefined;
    const source = via
      ? name(via)
      : r.corrupted.has(modId) || r.corruptionUpgrade.has(modId)
        ? "Коррапт"
        : r.desecrated.has(modId)
          ? "Десекрация"
          : r.bloodmark.has(modId)
            ? "Bloodmark"
            : infTag
              ? "Влияние · " + infTag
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
    const isCraft = crafted(t);
    const manualIssue = stateIssue(r, {
      ...item,
      affixes: [
        ...item.affixes,
        {
          ...t,
          ...(isCraft ? { crafted: true } : {}),
          ...(fractured ? { fractured: true } : {}),
        },
      ],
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
          (a.crafted && !a.via ? "Crafted · " : "") +
          (a.desecrated ? "Десекрация" : info.source),
      };
    });
  if (item.corruption && (r.corrupted.has(item.corruption) || r.corruptionUpgrade.has(item.corruption)))
    affixes.push({
      ...describe({ modId: item.corruption }),
      values: item.corruptionValues,
    });
  if (item.secondCorruption && (r.corrupted.has(item.secondCorruption) || r.corruptionUpgrade.has(item.secondCorruption)))
    affixes.push({
      ...describe({ modId: item.secondCorruption }),
      values: item.secondCorruptionValues,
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

export type BuilderHooks = {
  shouldCancel?: () => boolean;
  onProgress?: (stage: string, done: number, total: number) => void;
};

export function createBuilder(snapshot: Snapshot) {
  let rules: Rules | undefined;
  const rulesForBase = (baseId: string) => {
    if (rules?.b.id !== baseId) rules = rulesFor(snapshot.catalog, baseId);
    return rules;
  };
  return (input: unknown, hooks: BuilderHooks = {}) => {
    const data = request.parse(input);
    if (data.kind === "catalog") return catalog(snapshot);
    if (data.kind === "import")
      return read(snapshot.catalog, data.text, data.baseId);
    if (data.kind === "diff-propose") {
      const rBefore = rulesForBase(data.before.baseId);
      const diff = diffItems(rBefore, data.before, data.after);
      const rTarget = diff.baseChanged
        ? rulesForBase(data.after.baseId)
        : rBefore;
      const proposed = diff.identical
        ? []
        : proposeExpenses(
            rTarget,
            data.priceSheet,
            data.plannedConsumables,
            diff.baseChanged,
          );
      return { kind: "diff-propose" as const, diff, proposed };
    }
    const r = rulesForBase(data.item.baseId);
    if (data.kind === "inspect") return inspect(r, data.item, data.goal);
    if (data.kind === "odds") {
      return {
        kind: "odds" as const,
        ...oddsTable(r, data.item, data.goal, {
          includeUnmodelled: data.includeUnmodelled ?? true,
          shouldCancel: hooks.shouldCancel,
          onProgress: (done, total) => hooks.onProgress?.("odds", done, total),
        }),
      };
    }
    const plan = planCraft(
      r,
      data.item,
      data.goal,
      data.priceSheet,
      data.limits,
      hooks,
    );
    const comparison = compareStrategies(plan.plans, {
      budgetMode: data.limits?.budget !== undefined,
    });
    return { kind: "plan" as const, plan, comparison };
  };
}
export type CraftResponse = ReturnType<ReturnType<typeof createBuilder>>;
export type Inspection = Extract<CraftResponse, { kind: "inspect" }>;
export type Option = Inspection["options"][number];
