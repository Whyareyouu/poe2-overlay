import { z } from "zod";
import {
  checkGoal,
  goalSources,
  type GoalOpenSlots,
  type GoalTarget,
} from "./goal.mts";
import { availableTotals, calculateItem } from "./properties.mts";
import {
  targetMod,
  limits,
  remainingSlots,
  rareIssue,
  influenceTagForMod,
  blocked,
  unknown,
  type Rules,
  type ItemState,
  type Problem,
} from "./rules.mts";

const condition = z.discriminatedUnion("kind", [
  targetMod.extend({
    kind: z.literal("mod"),
    better: z.boolean(),
    minimum: z.array(z.int().nullable()),
    fractured: z.boolean().optional(),
  }),
  z.strictObject({
    kind: z.literal("total"),
    field: z.string().min(1),
    min: z.number(),
  }),
  z.strictObject({
    kind: z.literal("open_slot"),
    side: z.enum(["prefix", "suffix"]),
    min: z.int().min(1).max(6).default(1),
  }),
]);
export const objective = z
  .array(
    z.strictObject({
      priority: z.enum(["required", "wanted", "unwanted"]),
      // When true on a required group, once met it must NOT be risked even temporarily.
      protect: z.boolean().optional(),
      count: z.int().positive(),
      choices: z.array(condition).min(1).max(32),
    }),
  )
  .max(32);
export type Objective = z.infer<typeof objective>;
export type Condition = z.infer<typeof condition>;
type Calculated = Extract<
  ReturnType<typeof calculateItem>,
  { status: "calculated" }
>;

// Stat IDs that can contribute to totals depend only on the base rules.
const totalSources = new WeakMap<Rules, string[]>();
function sourceStats(r: Rules) {
  let ids = totalSources.get(r);
  if (ids) return ids;
  ids = [...r.b.base.implicits, ...goalSources(r).map((t) => t.modId)].flatMap(
    (id) => r.mods[id].stats.map((s) => s.id),
  );
  for (const id of r.augments)
    for (const effect of Object.values(r.c.data.augments[id].categories))
      if (effect.stat_text?.join("\n") === r.augmentLines.get(id))
        for (const s of effect.stats ?? []) ids.push(s.id);
  totalSources.set(r, ids);
  return ids;
}

export function measurements(r: Rules, result: Calculated) {
  const values: Record<string, number> = { ...result.dps };
  const p = result.properties;
  for (const key of [
    "attacksPerSecond",
    "critChance",
    "armour",
    "energyShield",
    "evasion",
    "block",
    "ward",
    "spirit",
  ] as const) {
    if (p[key]) values[key] = p[key].value;
  }
  if (p.flask)
    for (const key of [
      "recovery",
      "duration",
      "chargesMax",
      "chargesUsed",
    ] as const) {
      if (p.flask[key]) values[key] = p.flask[key].value;
    }
  if (r.gem && "gemLevel" in p && p.gemLevel) values.gemLevel = p.gemLevel;
  for (const key of availableTotals([
    ...sourceStats(r),
    ...Object.keys(result.stats),
  ]))
    values[key] ??= result.totals[key] ?? 0;
  return values;
}

type Candidate = {
  key: string;
  targets: GoalTarget[];
  hit: boolean;
  issue?: string;
  locked?: boolean;
  openSlot?: { side: "prefix" | "suffix"; min: number };
};
function resolve(
  r: Rules,
  item: ItemState,
  values: Record<string, number>,
  c: Condition,
): Candidate {
  if (c.kind === "open_slot") {
    const maxRarity = r.gem
      ? "Normal"
      : item.rarity !== "Rare" && rareIssue(r, item)
        ? "Magic"
        : "Rare";
    const maxCap = limits(r, { ...item, rarity: maxRarity })[c.side];
    if (c.min > maxCap) {
      return {
        key: "open_slot:" + c.side,
        targets: [],
        hit: false,
        issue: `На этой базе максимум ${maxCap} мест стороны ${c.side}.`,
      };
    }
    const free = remainingSlots(r, item)[c.side];
    return {
      key: "open_slot:" + c.side,
      targets: [],
      hit: free >= c.min,
      openSlot: { side: c.side, min: c.min },
    };
  }
  if (c.kind === "total") {
    const known = Object.hasOwn(values, c.field);
    return {
      key: "total:" + c.field,
      targets: [],
      hit: known && values[c.field] >= c.min,
      issue: known
        ? undefined
        : "Показатель недоступен для этой базы. Замените условие.",
    };
  }
  const m = r.mods[c.modId];
  const invalid = (issue: string) => ({
    key: c.modId,
    targets: [],
    hit: false,
    issue,
  });
  if (
    !m ||
    !(c.via
      ? r.guaranteed.get(c.via)?.mods.includes(c.modId)
      : r.normal.has(c.modId) ||
        r.extraNormal.has(c.modId) ||
        r.desecrated.has(c.modId) ||
        r.corrupted.has(c.modId) ||
        r.bloodmark.has(c.modId) ||
        !!influenceTagForMod(r, c.modId))
  )
    return invalid(
      "Свойство или источник недоступны на этой базе. Выберите другое условие.",
    );
  const tier = r.b.normal.find((t) => t.modId === c.modId);
  if (c.better && (!tier?.tierByLevel || c.via))
    return invalid(
      "Порядок тиров не подтверждён. Выберите точный модификатор.",
    );
  if (
    c.minimum.length !== m.stats.length ||
    c.minimum.some(
      (v, i) => v !== null && (v < m.stats[i].min || v > m.stats[i].max),
    )
  )
    return invalid("Укажите пороги в пределах диапазона выбранного тира.");
  const ids =
    c.better && tier
      ? r.b.normal
          .filter(
            (t) =>
              t.family === tier.family &&
              t.side === tier.side &&
              t.tierByLevel &&
              t.tierByLevel <= tier.tierByLevel!,
          )
          .map((t) => t.modId)
          .reverse()
      : [c.modId];
  // Align hybrid rolls by stat ID. Never take two lines from different affixes.
  const matches = (id: string, rolls?: number[]) =>
    c.minimum.every((v, i) => {
      if (v === null) return true;
      const stats = r.mods[id].stats;
      const j = stats.findIndex((s) => s.id === m.stats[i].id);
      return j >= 0 && (rolls?.[j] ?? stats[j].max) >= v;
    });
  const targets: GoalTarget[] = ids
    .filter((id) => matches(id))
    .map((modId) => ({
      modId,
      via: c.via,
      ...(c.fractured ? { fractured: true } : {}),
    }));
  const hit = targets.find(
    (t) =>
      item.affixes.some(
        (a) =>
          a.modId === t.modId &&
          (!c.via || a.via === c.via) &&
          (!c.fractured || !!a.fractured) &&
          matches(a.modId, a.values),
      ) ||
      (!c.fractured &&
        item.corruption === t.modId &&
        matches(t.modId, item.corruptionValues)) ||
      (!c.fractured &&
        item.secondCorruption === t.modId &&
        matches(t.modId, item.secondCorruptionValues)),
  );
  // A fire suffix and the resulting fire total describe the same resistance.
  const totals = availableTotals(m.stats.map((s) => s.id));
  const elements = ["fire", "cold", "lightning", "chaos"].filter((k) =>
    totals.has(k),
  );
  const key =
    !c.fractured && elements.length === 1
      ? "total:" + elements[0]
      : "mod:" + m.type + (c.fractured ? ":fractured" : "");
  if (hit) targets.sort((a, b) => Number(b === hit) - Number(a === hit));
  const locked =
    !hit &&
    (item.affixes.some(
      (a) => a.fractured && targets.some((t) => t.modId === a.modId),
    ) ||
      (!!c.fractured && item.affixes.some((a) => a.fractured)));
  return { key, targets, hit: !!hit, locked };
}

type Group = { count: number; choices: Candidate[] };
// Select one compatible set across all mandatory groups. A repeated condition
// can share a roll across groups, but contributes at most once within a group.
function compatible(r: Rules, item: ItemState, groups: Group[]) {
  let budget = 5000;
  let failure: Problem | undefined;
  let chosenOpenSlots: GoalOpenSlots = {};
  const visit = (
    index: number,
    start: number,
    keys: Set<string>,
    targets: GoalTarget[],
    openSlots: GoalOpenSlots,
  ): { targets: GoalTarget[]; openSlots: GoalOpenSlots } | undefined => {
    if (--budget < 0) return;
    const g = groups[index];
    if (!g) {
      const check = checkGoal(r, item, targets, { openSlots });
      if (check.status === "blocked" || check.status === "unknown") {
        if (!failure || check.status === "unknown") failure = check;
        return;
      }
      return { targets, openSlots };
    }
    if (keys.size === g.count)
      return visit(index + 1, 0, new Set(), targets, openSlots);
    for (
      let i = start;
      i <= g.choices.length - (g.count - keys.size) && budget > 0;
      i++
    ) {
      const choice = g.choices[i];
      if (keys.has(choice.key)) continue;
      if (choice.locked) {
        failure = blocked(
          "Значение закреплённого свойства изменить нельзя (или уже закреплено другое свойство). Снизьте порог или выберите другую вещь.",
        );
        continue;
      }
      const next = new Set(keys).add(choice.key);
      const nextOpenSlots = choice.openSlot
        ? {
            ...openSlots,
            [choice.openSlot.side]: Math.max(
              openSlots[choice.openSlot.side] ?? 0,
              choice.openSlot.min,
            ),
          }
        : openSlots;
      if (!choice.targets.length) {
        const found = visit(index, i + 1, next, targets, nextOpenSlots);
        if (found) return found;
      }
      for (const t of choice.targets) {
        const same = targets.find((a) => a.modId === t.modId);
        if (same?.via && t.via && same.via !== t.via) {
          failure = blocked(
            "У одного свойства не может быть двух разных источников.",
          );
          continue;
        }
        const mergedTarget: GoalTarget = same
          ? {
              modId: t.modId,
              via: t.via ?? same.via,
              fractured: t.fractured || same.fractured || undefined,
            }
          : t;
        const updated = same
          ? targets.map((a) => (a === same ? mergedTarget : a))
          : [...targets, mergedTarget];
        const found = visit(index, i + 1, next, updated, nextOpenSlots);
        if (found) return found;
        if (budget <= 0) return;
      }
    }
  };
  const found = visit(0, 0, new Set(), [], {});
  if (!found)
    return budget <= 0
      ? unknown(
          "Слишком много сочетаний. Уточните тиры или сократите альтернативы.",
        )
      : (failure ?? blocked("Недостаточно разных условий в группе."));
  const selected = found.targets;
  chosenOpenSlots = found.openSlots;
  const check = checkGoal(r, item, selected, { openSlots: chosenOpenSlots });
  const affixes = item.affixes.filter((a) => a.fractured);
  const plan: ItemState = {
    ...item,
    rarity: r.gem
      ? "Normal"
      : item.rarity !== "Rare" && rareIssue(r, item)
        ? "Magic"
        : "Rare",
    hidden: undefined,
    forgemarks: undefined,
    affixes: [
      ...affixes,
      ...selected.filter(
        (t) =>
          !r.corrupted.has(t.modId) &&
          !affixes.some((a) => a.modId === t.modId),
      ),
    ],
  };
  return {
    ...check,
    selected,
    rarity: plan.rarity,
    free: remainingSlots(r, plan),
  };
}

// Lightweight progress for simulated items: no feasibility search, only how many
// distinct matches each mandatory group already has, plus wanted/unwanted hits
// and protected ("cannot lose even temporarily") group tracking.
export function goalProgress(
  r: Rules,
  item: ItemState,
  goal: Objective,
  result = calculateItem(r, item),
) {
  if (result.status !== "calculated") return;
  const values = measurements(r, result);
  let hits = 0,
    need = 0,
    wanted = 0,
    unwanted = 0,
    met = true;
  const metGroups: boolean[] = [];
  const protectedFlags: boolean[] = [];
  const protectedMetGroups: boolean[] = [];
  for (const g of goal) {
    const keys = new Set(
      g.choices
        .map((c) => resolve(r, item, values, c))
        .filter((x) => x.hit)
        .map((x) => x.key),
    );
    const ok = keys.size >= g.count;
    if (g.priority === "required") {
      hits += Math.min(keys.size, g.count);
      need += g.count;
      metGroups.push(ok);
      const isProt = !!g.protect;
      protectedFlags.push(isProt);
      protectedMetGroups.push(isProt && ok);
      if (!ok) met = false;
    } else if (g.priority === "wanted" && ok) wanted++;
    else if (g.priority === "unwanted" && ok) unwanted++;
  }
  return {
    met: need > 0 && met,
    hits,
    need,
    wanted,
    unwanted,
    metGroups,
    protectedFlags,
    protectedMetGroups,
  };
}

export function evaluateGoal(
  r: Rules,
  item: ItemState,
  goal: Objective,
  result = calculateItem(r, item),
) {
  if (result.status !== "calculated")
    return {
      status: result.status,
      reason: result.issues.map((i) => i.reason).join(" "),
    };
  const values = measurements(r, result);
  const groups = goal.map((g) => {
    const choices = g.choices.map((c) => resolve(r, item, values, c));
    const hits = new Set(choices.filter((x) => x.hit).map((x) => x.key)).size;
    const issue =
      choices.find((x) => x.issue)?.issue ??
      (new Set(choices.map((x) => x.key)).size < g.count
        ? "Недостаточно разных условий. Добавьте другой тип свойства или уменьшите число совпадений."
        : undefined);
    return { ...g, choices, hits, met: hits >= g.count, issue };
  });
  const required = groups.filter((g) => g.priority === "required");
  const invalid = groups.find((g) => g.issue);
  const progress = {
    groups,
    values,
    wanted: groups.filter((g) => g.priority === "wanted" && g.met).length,
    unwanted: groups.filter((g) => g.priority === "unwanted" && g.met).length,
  };
  if (invalid) return { ...progress, ...blocked(invalid.issue!) };
  if (!required.length)
    return {
      ...progress,
      status: "empty" as const,
      reason: "Добавьте обязательное условие.",
    };
  if (required.every((g) => g.met))
    return {
      ...progress,
      status: "met" as const,
      reason: "Все обязательные условия выполнены.",
      free: result.free,
      rarity: item.rarity,
    };
  if (item.mirrored || item.sanctified || item.doubleCorrupted)
    return {
      ...progress,
      ...blocked("Предмет больше нельзя изменять. Выберите другую вещь."),
    };
  const plan = compatible(r, item, required);
  if (plan.status === "blocked" || plan.status === "unknown")
    return { ...progress, ...plan };
  return {
    ...progress,
    ...plan,
    status: "pending" as const,
    reason:
      plan.status === "prepare"
        ? plan.reason
        : "Обязательные условия пока не выполнены.",
  };
}
