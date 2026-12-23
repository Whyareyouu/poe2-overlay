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
import {
  ODDS_ENGINE_VERSION,
  fillRolls,
  oddsTable,
  random,
  sampleAction,
} from "./odds.mts";
import { action, actionFamily } from "./actions.mts";
import { craftLimitsSchema, planCraft } from "./planner.mts";
import { priceSheetSchema } from "./pricing.mts";
import { compareStrategies } from "./strategies.mts";
import {
  diffItems,
  inferActualConsumables,
  proposeExpenses,
} from "./session.mts";
import {
  proposeGoals,
  rateItem,
  type BuildTheme,
} from "./value.mts";
import { diagnoseReach } from "./reach.mts";
import { itemCraftingClues, originOfAffix } from "./origin.mts";
import { answerAffixEdit, buildObjectiveFromCardEdit } from "./change.mts";
import {
  runCraftSimulation,
  simScriptStepSchema,
} from "./simulator.mts";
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
    theme: z.enum(["any", "phys", "ele", "attack", "spell", "minion"]).optional(),
  }),
  z.strictObject({
    kind: z.literal("inline-edit"),
    item: itemState,
    modId: z.string().min(1),
    ask: z.enum(["remove", "replace", "value"]),
  }),
  z.strictObject({
    kind: z.literal("apply-card-edit"),
    item: itemState,
    removeModIds: z.array(z.string()).default([]),
    addModIds: z.array(z.string()).default([]),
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
  z.strictObject({
    kind: z.literal("simulate-step"),
    item: itemState,
    actionId: z.string().min(1),
    omens: z.array(z.string()).default([]),
    outcomes: z.array(z.string()).default([]),
    seed: z.int().optional(),
    includeLegacy: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("simulate-script"),
    item: itemState,
    goal: objective,
    steps: z.array(simScriptStepSchema).min(1).max(32),
    priceSheet: priceSheetSchema,
    runs: z.int().min(1).max(10000).default(500),
    maxActionsPerRun: z.int().min(1).max(500).default(80),
    seed: z.int().optional(),
    includeLegacy: z.boolean().optional(),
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
  const seenNames = new Set<string>();
  const consumables = Object.entries(c.consumables)
    .map(([id, kind]) => {
      const b = c.data.base_items[id];
      return { id, name: b?.name ?? "", kind, release: b?.release_state };
    })
    .filter(
      (x) =>
        x.name &&
        !x.name.includes("[DNT]") &&
        x.release === "released" &&
        !seenNames.has(x.name) &&
        (seenNames.add(x.name), true),
    )
    .map(({ id, name, kind }) => ({ id, name, kind }))
    .sort((a, b) => a.name.localeCompare(b.name));
  return { kind: "catalog" as const, bases, consumables, release, fallback };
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
  theme?: BuildTheme,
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
    const reach = diagnoseReach(r, item, t);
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
      reachState: reach.state,
      reachWhy: reach.why,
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
      const origin = originOfAffix(r, a);
      return {
        ...info,
        values: a.values,
        fractured: !!a.fractured,
        desecrated: !!a.desecrated,
        crafted: !!a.crafted,
        origin,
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
      fractured: false,
      desecrated: false,
      crafted: false,
      origin: originOfAffix(r, { modId: item.corruption }),
    });
  if (item.secondCorruption && (r.corrupted.has(item.secondCorruption) || r.corruptionUpgrade.has(item.secondCorruption)))
    affixes.push({
      ...describe({ modId: item.secondCorruption }),
      values: item.secondCorruptionValues,
      fractured: false,
      desecrated: false,
      crafted: false,
      origin: originOfAffix(r, { modId: item.secondCorruption }),
    });
  const availableAugments = [...r.augments]
    .filter((id) => r.c.data.base_items[id]?.release_state === "released")
    .map((id) => ({
      id,
      name: name(id),
      effect: plainText(r.augmentLines.get(id) ?? ""),
    }))
    .sort((a, b) => a.name.localeCompare(b.name));
  const wantCatKind = r.jewel
    ? "jewel_catalyst"
    : r.canCatalyst
      ? "catalyst"
      : undefined;
  const availableCatalysts = wantCatKind
    ? Object.keys(r.c.consumables)
        .filter(
          (id) =>
            r.c.consumables[id] === wantCatKind &&
            r.c.data.base_items[id]?.release_state === "released",
        )
        .map((id) => ({ id, name: name(id) }))
        .sort((a, b) => a.name.localeCompare(b.name))
    : [];
  const revealPool = [...new Set([...r.desecrated, ...r.normal, ...r.extraNormal])]
    .map((modId) => describe({ modId }))
    .sort((a, b) => a.label.localeCompare(b.label));

  const rating = rateItem(r, item, theme);
  const proposals = proposeGoals(r, item, theme);
  const clues = itemCraftingClues(r, item);

  return {
    kind: "inspect" as const,
    options,
    affixes,
    rating,
    proposals,
    clues,
    tags: r.b.base.tags,
    magicOnly: r.magicOnly,
    canCatalyst: r.canCatalyst || r.jewel,
    dualQuality: r.dualQuality,
    maxSockets: r.armour || r.martial || r.caster ? (r.cls === "Body Armour" || r.b.base.tags.includes("twohand") ? 2 : 1) : r.gem ? 5 : 0,
    availableAugments,
    availableCatalysts,
    revealPool,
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
      const inferred = diff.identical
        ? []
        : inferActualConsumables(
            rTarget,
            data.before,
            data.after,
            diff,
            data.plannedConsumables,
          );
      const proposed = diff.identical
        ? []
        : proposeExpenses(rTarget, data.priceSheet, inferred, diff.baseChanged);
      return { kind: "diff-propose" as const, diff, proposed };
    }
    const r = rulesForBase(data.item.baseId);
    if (data.kind === "simulate-step") {
      const rng = random(data.seed ?? (Date.now() & 0x7fffffff));
      const leagueMode = data.includeLegacy ? "standard" : "league";
      const fam = actionFamily(r, data.actionId);
      // Forgemark 2-stage sandbox: mark chosen victim -> reforge_marks!
      if (fam === "forgemark" && data.outcomes.length === 1) {
        const marked = action(r, data.item, {
          id: data.actionId,
          outcomes: data.outcomes,
          leagueMode,
        });
        if (marked.status !== "applied") {
          return {
            kind: "simulate-step" as const,
            ok: false as const,
            reason: "reason" in marked ? marked.reason : "Шаг недоступен.",
          };
        }
        const leaf = sampleAction(
          r,
          marked.item,
          { id: "reforge_marks", omens: [], outcomes: [], inputs: [], leagueMode },
          rng,
          { allowIntervalWeights: true },
        );
        if ("reason" in leaf || !leaf.item) {
          return {
            kind: "simulate-step" as const,
            ok: false as const,
            reason: "reason" in leaf ? leaf.reason : "Предмет завершил ветвь.",
          };
        }
        const nextItem = fillRolls(r, leaf.item, rng).item;
        const diff = diffItems(r, data.item, nextItem);
        return {
          kind: "simulate-step" as const,
          ok: true as const,
          item: nextItem,
          summary: diff.summary,
          engineVersion: ODDS_ENGINE_VERSION,
        };
      }
      // Quality / Catalyst / Rune / Socket / Choose direct application:
      const direct = action(r, data.item, {
        id: data.actionId,
        omens: data.omens,
        outcomes: data.outcomes,
        leagueMode,
      });
      if (direct.status === "applied") {
        const nextItem = fillRolls(r, direct.item, rng).item;
        const diff = diffItems(r, data.item, nextItem);
        return {
          kind: "simulate-step" as const,
          ok: true as const,
          item: nextItem,
          summary: diff.summary,
          engineVersion: ODDS_ENGINE_VERSION,
        };
      }
      if (direct.status === "ready" && direct.step === "quality") {
        const appliedQ = action(r, data.item, {
          id: data.actionId,
          quality: 20,
          leagueMode,
        });
        if (appliedQ.status === "applied") {
          const diff = diffItems(r, data.item, appliedQ.item);
          return {
            kind: "simulate-step" as const,
            ok: true as const,
            item: appliedQ.item,
            summary: diff.summary,
            engineVersion: ODDS_ENGINE_VERSION,
          };
        }
      }
      if (direct.status === "ready" && direct.step === "socket" && direct.options.length) {
        const appliedS = action(r, data.item, {
          id: data.actionId,
          outcomes: [direct.options[0]],
          leagueMode,
        });
        if (appliedS.status === "applied") {
          const diff = diffItems(r, data.item, appliedS.item);
          return {
            kind: "simulate-step" as const,
            ok: true as const,
            item: appliedS.item,
            summary: diff.summary,
            engineVersion: ODDS_ENGINE_VERSION,
          };
        }
      }
      const leaf = sampleAction(
        r,
        data.item,
        {
          id: data.actionId,
          omens: data.omens,
          outcomes: data.outcomes,
          inputs: [],
          leagueMode,
        },
        rng,
        { allowIntervalWeights: true },
      );
      if ("reason" in leaf) {
        return {
          kind: "simulate-step" as const,
          ok: false as const,
          reason: leaf.reason,
        };
      }
      if (!leaf.item) {
        return {
          kind: "simulate-step" as const,
          ok: false as const,
          reason: `Терминальный исход: ${leaf.outcome ?? "завершено"}.`,
        };
      }
      const nextItem = fillRolls(r, leaf.item, rng).item;
      const diff = diffItems(r, data.item, nextItem);
      return {
        kind: "simulate-step" as const,
        ok: true as const,
        item: nextItem,
        summary: diff.summary,
        engineVersion: ODDS_ENGINE_VERSION,
      };
    }
    if (data.kind === "simulate-script") {
      return runCraftSimulation(
        r,
        {
          item: data.item,
          goal: data.goal,
          steps: data.steps,
          priceSheet: data.priceSheet,
          runs: data.runs,
          maxActionsPerRun: data.maxActionsPerRun,
          seed: data.seed,
          includeLegacy: data.includeLegacy,
        },
        hooks,
      );
    }
    if (data.kind === "inspect")
      return inspect(r, data.item, data.goal, data.theme);
    if (data.kind === "inline-edit") {
      return {
        kind: "inline-edit" as const,
        answer: answerAffixEdit(r, data.item, data.modId, data.ask),
      };
    }
    if (data.kind === "apply-card-edit") {
      return {
        kind: "apply-card-edit" as const,
        goal: buildObjectiveFromCardEdit(r, data.item, {
          removeModIds: data.removeModIds,
          addModIds: data.addModIds,
        }),
      };
    }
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
