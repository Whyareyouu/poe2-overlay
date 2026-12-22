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
  effectiveNormalIds,
  type Rules,
  type ItemState,
  type Problem,
  type Side,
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

// Stat IDs that contribute positively to each measured `total` field.
const TOTAL_STAT_PATTERNS: Record<string, (statId: string) => boolean> = {
  dps: (s) =>
    /local_.*damage|local_attack_speed|attacks_per_second/i.test(s),
  pdps: (s) =>
    /local_.*physical_damage|local_attack_speed|attacks_per_second/i.test(s),
  edps: (s) =>
    /local_.*(?:fire|cold|lightning)_damage|local_attack_speed|attacks_per_second/i.test(
      s,
    ),
  attacksPerSecond: (s) => /local_attack_speed|attacks_per_second/i.test(s),
  critChance: (s) => /local_critical_strike_chance/i.test(s),
  armour: (s) => /local_.*physical_damage_reduction_rating|local_.*armour/i.test(s),
  evasion: (s) => /local_.*evasion_rating/i.test(s),
  energyShield: (s) => /local_.*energy_shield/i.test(s),
  block: (s) => /local_.*block/i.test(s),
  ward: (s) => /local_.*ward/i.test(s),
  spirit: (s) => /spirit/i.test(s),
  life: (s) => /maximum_life/i.test(s),
  mana: (s) => /maximum_mana/i.test(s),
  movement: (s) => /movement_velocity/i.test(s),
  fire: (s) => /fire_damage_resistance|resist_all_elements|fire_and_/i.test(s),
  cold: (s) => /cold_damage_resistance|resist_all_elements|_and_cold|cold_and_/i.test(s),
  lightning: (s) =>
    /lightning_damage_resistance|resist_all_elements|_and_lightning|lightning_and_/i.test(
      s,
    ),
  chaos: (s) => /chaos_damage_resistance|_and_chaos|chaos_and_/i.test(s),
  elementalResistance: (s) =>
    /(?:fire|cold|lightning)_damage_resistance|resist_all_elements|(?:fire|cold|lightning)_and_/i.test(
      s,
    ),
  resistance: (s) => /resistance|resist_all_elements/i.test(s),
  strength: (s) => /additional_strength|strength_and_|_and_strength|all_attributes/i.test(s),
  dexterity: (s) => /additional_dexterity|dexterity_and_|_and_dexterity|all_attributes/i.test(s),
  intelligence: (s) =>
    /additional_intelligence|intelligence_and_|_and_intelligence|all_attributes/i.test(
      s,
    ),
  attributes: (s) =>
    /additional_(?:strength|dexterity|intelligence|all_attributes)|(?:strength|dexterity|intelligence)_and_/i.test(
      s,
    ),
  recovery: (s) => /flask_life_to_recover|flask_mana_to_recover|flask_recovery/i.test(s),
  duration: (s) => /flask_duration/i.test(s),
  chargesMax: (s) => /charges_max|extra_charges/i.test(s),
  chargesUsed: (s) => /charges_used/i.test(s),
};

const totalContribCache = new WeakMap<
  Rules,
  Map<string, { modIds: Set<string>; sides: Set<Side>; minLevel: number }>
>();

export function contributingModsForTotal(
  r: Rules,
  field: string,
  ilvl = 100,
): { modIds: Set<string>; sides: Set<Side>; minLevel: number } {
  const key = `${field}@${ilvl}`;
  let byField = totalContribCache.get(r);
  if (!byField) totalContribCache.set(r, (byField = new Map()));
  const hit = byField.get(key);
  if (hit) return hit;

  const pred = TOTAL_STAT_PATTERNS[field];
  const modIds = new Set<string>();
  const sides = new Set<Side>();
  let minLevel = Infinity;
  if (pred) {
    for (const t of goalSources(r)) {
      const m = r.mods[t.modId];
      if (!m) continue;
      if (!t.via && m.required_level > ilvl) continue;
      if (m.stats.some((s) => pred(s.id) && s.max > 0)) {
        modIds.add(t.modId);
        if (m.generation_type === "prefix" || m.generation_type === "suffix")
          sides.add(m.generation_type);
        if (!t.via && m.required_level < minLevel) minLevel = m.required_level;
      }
    }
  }
  const res = {
    modIds,
    sides,
    minLevel: Number.isFinite(minLevel) ? minLevel : 0,
  };
  byField.set(key, res);
  return res;
}

// Conservative upper bound on a `total` metric achievable on this base/ilvl
// respecting fractured mods and slot limits. Never rejects an achievable goal.
export function maxPossibleTotal(
  r: Rules,
  item: ItemState,
  field: string,
): number | undefined {
  if (r.gem || item.ilvl === null) return undefined;
  const pred = TOTAL_STAT_PATTERNS[field];
  if (!pred) return undefined;
  const maxRarity =
    item.rarity !== "Rare" && rareIssue(r, item) ? "Magic" : "Rare";
  const baseCap = limits(r, { ...item, rarity: maxRarity });
  const pCap = baseCap.prefix;
  const sCap = baseCap.suffix;
  const locked = item.affixes.filter((a) => a.fractured);
  const usedFamilies = new Set(
    locked.flatMap((a) => r.mods[a.modId]?.groups ?? []),
  );
  const pLeft = Math.max(
    0,
    pCap -
      locked.filter((a) => r.mods[a.modId]?.generation_type === "prefix")
        .length,
  );
  const sLeft = Math.max(
    0,
    sCap -
      locked.filter((a) => r.mods[a.modId]?.generation_type === "suffix")
        .length,
  );

  // Gather the strongest legal normal (+ optional 1 desecrated) mod per group on each side.
  const normalSet = effectiveNormalIds(r, item);
  const allCandidates = new Set<string>([
    ...normalSet,
    ...(r.b.mechanisms?.desecrated ? r.desecrated : []),
  ]);

  type Scored = {
    modId: string;
    groups: string[];
    score: number;
    side: Side;
    isDesecrated: boolean;
  };
  const bestByGroup = new Map<string, Scored>();
  for (const id of allCandidates) {
    const m = r.mods[id];
    if (!m) continue;
    if (m.generation_type !== "prefix" && m.generation_type !== "suffix")
      continue;
    if (m.required_level > item.ilvl) continue;
    if (m.groups.some((g) => usedFamilies.has(g))) continue;
    const score = m.stats.reduce(
      (sum, s) => (pred(s.id) && s.max > 0 ? sum + s.max : sum),
      0,
    );
    if (score <= 0) continue;
    const isDes = !normalSet.has(id) && r.desecrated.has(id);
    const gKey =
      m.generation_type + ":" + (isDes ? "des:" : "") + [...m.groups].sort().join(",");
    const prev = bestByGroup.get(gKey);
    if (!prev || score > prev.score) {
      bestByGroup.set(gKey, {
        modId: id,
        groups: m.groups,
        score,
        side: m.generation_type,
        isDesecrated: isDes,
      });
    }
  }

  let desUsed = locked.some((a) => a.desecrated || r.desecrated.has(a.modId))
    ? 1
    : 0;
  const pickBest = (side: Side, slots: number): Scored[] => {
    const list = [...bestByGroup.values()]
      .filter((x) => x.side === side)
      .sort((a, b) => b.score - a.score);
    const chosen: Scored[] = [];
    const seen = new Set(usedFamilies);
    for (const x of list) {
      if (chosen.length >= slots) break;
      if (x.isDesecrated && desUsed >= 1) continue;
      if (x.groups.some((g) => seen.has(g))) continue;
      chosen.push(x);
      if (x.isDesecrated) desUsed++;
      x.groups.forEach((g) => seen.add(g));
    }
    return chosen;
  };

  const chosenMods = [...pickBest("prefix", pLeft), ...pickBest("suffix", sLeft)];
  const maxImplicits: Record<string, number[]> = { ...item.implicitValues };
  for (const id of r.b.base.implicits) {
    const m = r.mods[id];
    if (m) maxImplicits[id] = m.stats.map((s) => s.max);
  }
  const bestQual =
    r.jewellery || r.jewel
      ? item.quality
      : Math.max(item.quality, baseCap.absoluteQuality);
  const testItem: ItemState = {
    ...item,
    rarity: maxRarity,
    hidden: undefined,
    forgemarks: undefined,
    quality: bestQual,
    implicitValues: maxImplicits,
    affixes: [
      ...locked.map((a) => ({
        ...a,
        values: a.values ?? r.mods[a.modId].stats.map((s) => s.max),
      })),
      ...chosenMods.map((c) => ({
        modId: c.modId,
        ...(c.isDesecrated ? { desecrated: true } : {}),
        values: r.mods[c.modId].stats.map((s) => s.max),
      })),
    ],
  };
  const calc = calculateItem(r, testItem);
  if (calc.status !== "calculated") return undefined;
  const val = measurements(r, calc)[field];
  if (val === undefined) return undefined;
  // Conservative headroom for runes, extra suffix (Serle), catalysts, essences, sanctification.
  const headroom =
    1.3 * (baseCap.sockets > 0 ? 1.25 : 1) * (r.canCatalyst ? 1.25 : 1);
  return Math.ceil(val * headroom + 25);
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
  // Static reachability check for required `total` conditions (fast rejection of impossible goals).
  for (let gi = 0; gi < goal.length; gi++) {
    const rawG = goal[gi];
    const g = groups[gi];
    if (rawG.priority !== "required" || g.met) continue;
    let reachableKeys = new Set<string>();
    let impossibleMsg: string | undefined;
    for (let ci = 0; ci < rawG.choices.length; ci++) {
      const cond = rawG.choices[ci];
      const cand = g.choices[ci];
      if (cand.hit) {
        reachableKeys.add(cand.key);
        continue;
      }
      if (cond.kind === "total") {
        const ub = maxPossibleTotal(r, item, cond.field);
        if (ub !== undefined && cond.min > ub) {
          impossibleMsg ??= `Итоговый показатель ${cond.field} ≥ ${cond.min} недостижим на этой базе с текущим iLvl и закреплениями (верхняя оценка ~${ub}).`;
          continue;
        }
      }
      reachableKeys.add(cand.key);
    }
    if (impossibleMsg && reachableKeys.size < rawG.count) {
      return { ...progress, ...blocked(impossibleMsg) };
    }
  }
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
