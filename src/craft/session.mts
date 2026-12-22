import { z } from "zod";
import { currency, itemState, type ItemState, type Rules } from "./rules.mts";
import { objective, type Objective } from "./objective.mts";
import { craftLimitsSchema, type CraftLimits } from "./planner.mts";
import {
  lookupPrice,
  priceSheetSchema,
  type PriceSheet,
} from "./pricing.mts";
import type { StrategyId } from "./strategies.mts";

export const expenseLineSchema = z.strictObject({
  itemId: z.string().min(1),
  name: z.string().min(1),
  quantity: z.int().nonnegative(),
  // Unit price in Exalted Orb at the moment of confirmation (null if unknown).
  unitPrice: z.number().nonnegative().nullable(),
  priceKnown: z.boolean(),
});

export type ExpenseLine = z.infer<typeof expenseLineSchema>;

export const craftStepRecordSchema = z.strictObject({
  operationId: z.string().min(1),
  seq: z.int().nonnegative(),
  version: z.int().positive(),
  actionLabel: z.string().min(1),
  before: itemState,
  after: itemState,
  proposed: z.array(expenseLineSchema),
  confirmed: z.array(expenseLineSchema),
  league: z.string(),
  rates: z.record(z.string(), z.number().positive()),
  calcVersion: z.string(),
  forecast: z
    .strictObject({
      stepChance: z.number(),
      attemptSuccess: z.number(),
      strategy: z.string().optional(),
    })
    .optional(),
  createdAt: z.int().nonnegative(),
});

export type CraftStepRecord = z.infer<typeof craftStepRecordSchema>;

export type ItemDiff = {
  baseChanged: boolean;
  rarityChanged: boolean;
  qualityDelta: number;
  socketsDelta: number;
  addedAffixes: string[];
  removedAffixes: string[];
  changedValues: string[];
  summary: string;
  identical: boolean;
};

export type PendingProposal = {
  operationId: string;
  baseVersion: number;
  before: ItemState;
  after: ItemState;
  diff: ItemDiff;
  actionLabel: string;
  proposed: ExpenseLine[];
  baseMismatch: boolean;
  forecast?: CraftStepRecord["forecast"];
};

export type CraftSessionSummary = {
  id: string;
  title: string;
  league: string;
  baseId: string;
  stepsCount: number;
  updatedAt: number;
};

export type CraftSessionState = {
  id: string;
  title?: string;
  version: number;
  league: string;
  catalogPatch: string;
  item: ItemState;
  goal: Objective;
  limits: CraftLimits;
  manualPrices: Record<string, number>;
  basePrice?: number;
  missSalvage?: number;
  selectedStrategy: StrategyId;
  pinned: boolean;
  collapsed: boolean;
  steps: CraftStepRecord[];
  pendingProposal?: PendingProposal;
};

export type ExpenseTotals = {
  // Historical cost locked at the moment each step was confirmed.
  historicalKnown: number;
  historicalMissing: string[];
  // Revaluation of confirmed quantities using the CURRENT league price sheet.
  currentKnown: number;
  currentMissing: string[];
  // Count of each confirmed consumable by name.
  quantities: Array<{ itemId: string; name: string; quantity: number }>;
  stepsCount: number;
  mixedLeagues: boolean;
};

export function diffItems(
  rBefore: Rules,
  before: ItemState,
  after: ItemState,
): ItemDiff {
  const baseChanged = before.baseId !== after.baseId;
  const rarityChanged = before.rarity !== after.rarity;
  const qualityDelta = (after.quality ?? 0) - (before.quality ?? 0);
  const socketsDelta = (after.sockets ?? 0) - (before.sockets ?? 0);

  const labelOf = (modId: string) =>
    rBefore.mods[modId]?.name || rBefore.mods[modId]?.text || modId;

  const beforeMap = new Map(before.affixes.map((a) => [a.modId, a]));
  const afterMap = new Map(after.affixes.map((a) => [a.modId, a]));

  const addedAffixes: string[] = [];
  const removedAffixes: string[] = [];
  const changedValues: string[] = [];

  for (const [id, a] of afterMap) {
    const prev = beforeMap.get(id);
    if (!prev) {
      addedAffixes.push(labelOf(id));
    } else if (
      JSON.stringify(prev.values ?? []) !== JSON.stringify(a.values ?? []) ||
      !!prev.fractured !== !!a.fractured ||
      !!prev.crafted !== !!a.crafted ||
      !!prev.desecrated !== !!a.desecrated
    ) {
      changedValues.push(labelOf(id));
    }
  }
  for (const [id] of beforeMap) {
    if (!afterMap.has(id)) removedAffixes.push(labelOf(id));
  }

  const identical =
    !baseChanged &&
    !rarityChanged &&
    qualityDelta === 0 &&
    socketsDelta === 0 &&
    (before.skillSockets ?? 0) === (after.skillSockets ?? 0) &&
    (before.catalystQuality ?? 0) === (after.catalystQuality ?? 0) &&
    !addedAffixes.length &&
    !removedAffixes.length &&
    !changedValues.length &&
    before.ilvl === after.ilvl &&
    !!before.corrupted === !!after.corrupted &&
    before.corruption === after.corruption &&
    before.secondCorruption === after.secondCorruption &&
    JSON.stringify(before.hidden ?? null) ===
      JSON.stringify(after.hidden ?? null) &&
    JSON.stringify(before.forgemarks ?? null) ===
      JSON.stringify(after.forgemarks ?? null) &&
    JSON.stringify(before.augments) === JSON.stringify(after.augments) &&
    JSON.stringify(before.implicitValues ?? {}) ===
      JSON.stringify(after.implicitValues ?? {});

  const parts: string[] = [];
  if (baseChanged) parts.push("Изменена база предмета");
  if (rarityChanged) parts.push(`Редкость: ${before.rarity} → ${after.rarity}`);
  if (addedAffixes.length) parts.push(`+ ${addedAffixes.join(", ")}`);
  if (removedAffixes.length) parts.push(`− ${removedAffixes.join(", ")}`);
  if (changedValues.length)
    parts.push(`Изменены значения: ${changedValues.join(", ")}`);
  if (qualityDelta)
    parts.push(`Качество ${qualityDelta > 0 ? "+" : ""}${qualityDelta}%`);
  if (socketsDelta)
    parts.push(`Гнёзда ${socketsDelta > 0 ? "+" : ""}${socketsDelta}`);

  return {
    baseChanged,
    rarityChanged,
    qualityDelta,
    socketsDelta,
    addedAffixes,
    removedAffixes,
    changedValues,
    summary: identical ? "Состояние предмета не изменилось." : parts.join(" · "),
    identical,
  };
}

// Infer actual consumables from the concrete item diff when the user deviated
// from the planned action (e.g. used Chaos/Annul/Quality/Socket instead of Exalt).
export function inferActualConsumables(
  r: Rules,
  before: ItemState,
  after: ItemState,
  diff: ItemDiff,
  plannedConsumables: string[],
): string[] {
  if (diff.identical || diff.baseChanged) return [];
  const added = diff.addedAffixes.length;
  const removed = diff.removedAffixes.length;
  const newlyFractured =
    after.affixes.filter((a) => a.fractured).length >
    before.affixes.filter((a) => a.fractured).length;
  const newlyCorrupted = !before.corrupted && !!after.corrupted;

  // If planned consumables match the structural transition shape, trust the plan (preserves omens/tiers!).
  if (plannedConsumables.length > 0) {
    const main = plannedConsumables[0];
    const matchesPlan =
      (main.includes("UpgradeToMagic") &&
        before.rarity === "Normal" &&
        after.rarity === "Magic") ||
      (main.includes("AddModToMagic") &&
        before.rarity === "Magic" &&
        after.rarity === "Magic" &&
        added > 0) ||
      (main.includes("UpgradeMagicToRare") &&
        before.rarity === "Magic" &&
        after.rarity === "Rare") ||
      (main.includes("UpgradeToRare") && after.rarity === "Rare" && added >= 2) ||
      (main.includes("AddModToRare") &&
        added >= 1 &&
        removed === 0 &&
        !newlyFractured) ||
      (main.includes("RemoveMod") && removed >= 1 && added === 0) ||
      (main.includes("RerollRare") && removed >= 1 && added >= 1) ||
      (main.includes("FractureRare") && newlyFractured) ||
      (main.includes("ModValues") &&
        added === 0 &&
        removed === 0 &&
        diff.changedValues.length > 0) ||
      (main.includes("Flux") && removed === 1 && added === 1) ||
      (main.includes("Essence") && after.rarity === "Rare") ||
      (main.includes("Alloy") && removed === 1 && added === 1) ||
      (main.includes("Quality") && diff.qualityDelta > 0) ||
      (main.includes("Socket") && diff.socketsDelta > 0);
    if (matchesPlan) return plannedConsumables;
  }

  if (newlyCorrupted) return [currency("CurrencyCorrupt")];
  if (newlyFractured) return [currency("CurrencyFractureRare")];
  if (diff.socketsDelta > 0)
    return Array(diff.socketsDelta).fill(currency("CurrencyAddEquipmentSocket"));
  if (diff.qualityDelta > 0 && added === 0 && removed === 0) {
    const qId = r.martial
      ? currency("CurrencyWeaponQuality")
      : r.armour
        ? currency("CurrencyArmourQuality")
        : r.caster
          ? currency("CurrencyMagicQuality")
          : ["LifeFlask", "ManaFlask"].includes(r.cls)
            ? currency("CurrencyFlaskQuality")
            : undefined;
    if (qId) return [qId];
  }
  if (before.rarity === "Normal" && after.rarity === "Magic")
    return [currency("CurrencyUpgradeToMagic")];
  if (before.rarity === "Magic" && after.rarity === "Magic" && added === 1 && removed === 0)
    return [currency("CurrencyAddModToMagic")];
  if (before.rarity === "Magic" && after.rarity === "Rare" && added === 1 && removed === 0)
    return [currency("CurrencyUpgradeMagicToRare")];
  if (before.rarity !== "Rare" && after.rarity === "Rare" && added >= 3)
    return [currency("CurrencyUpgradeToRare")];
  if (before.rarity === "Rare" && after.rarity === "Rare") {
    if (added === 1 && removed === 0) return [currency("CurrencyAddModToRare")];
    if (added === 2 && removed === 0)
      return [currency("CurrencyAddModToRare"), currency("OmenOnExaltAddTwoMods")];
    if (added === 0 && removed === 1) return [currency("CurrencyRemoveMod")];
    if (added === 1 && removed === 1) return [currency("CurrencyRerollRare")];
    if (added === 0 && removed === 0 && diff.changedValues.length > 0)
      return [currency("CurrencyModValues")];
  }
  return plannedConsumables;
}

export function proposeExpenses(
  r: Rules,
  sheet: PriceSheet,
  plannedConsumables: string[],
  baseChanged: boolean,
): ExpenseLine[] {
  const lines: ExpenseLine[] = [];
  if (baseChanged) {
    const baseName = r.b.base.name;
    const baseKnown =
      typeof sheet.basePrice === "number" && Number.isFinite(sheet.basePrice);
    lines.push({
      itemId: r.b.id,
      name: `База · ${baseName}`,
      quantity: 1,
      unitPrice: baseKnown ? sheet.basePrice! : null,
      priceKnown: baseKnown,
    });
    return lines;
  }
  const counts = new Map<string, number>();
  for (const id of plannedConsumables) counts.set(id, (counts.get(id) ?? 0) + 1);
  for (const [itemId, quantity] of counts) {
    const name = r.c.data.base_items[itemId]?.name ?? itemId;
    const found = lookupPrice(sheet, itemId, name);
    lines.push({
      itemId,
      name,
      quantity,
      unitPrice: found.price,
      priceKnown: found.price !== null,
    });
  }
  return lines;
}

export function createProposal(
  r: Rules,
  session: CraftSessionState,
  after: ItemState,
  sheet: PriceSheet,
  options: {
    operationId: string;
    actionLabel?: string;
    plannedConsumables?: string[];
    forecast?: CraftStepRecord["forecast"];
  },
): PendingProposal {
  const diff = diffItems(r, session.item, after);
  const inferred = diff.identical
    ? []
    : inferActualConsumables(
        r,
        session.item,
        after,
        diff,
        options.plannedConsumables ?? [],
      );
  const proposed = diff.identical
    ? []
    : proposeExpenses(r, sheet, inferred, diff.baseChanged);
  return {
    operationId: options.operationId,
    baseVersion: session.version,
    before: session.item,
    after,
    diff,
    actionLabel:
      options.actionLabel ??
      (diff.baseChanged ? "Замена базы" : "Обновление предмета"),
    proposed,
    baseMismatch: diff.baseChanged,
    forecast: options.forecast,
  };
}

// Pure state-machine commit (mirrored atomically in Go SQLite).
// Rejects stale version or duplicate operationId without double-charging!
export function applyCommitStep(
  session: CraftSessionState,
  input: {
    operationId: string;
    expectedVersion: number;
    actionLabel: string;
    before: ItemState;
    after: ItemState;
    proposed: ExpenseLine[];
    confirmed: ExpenseLine[];
    league: string;
    rates: Record<string, number>;
    calcVersion: string;
    forecast?: CraftStepRecord["forecast"];
    createdAt?: number;
  },
): { ok: true; session: CraftSessionState; duplicated?: boolean } | { ok: false; reason: string } {
  // Idempotent replay of the exact same operationId does NOT duplicate expenses!
  if (session.steps.some((s) => s.operationId === input.operationId)) {
    return {
      ok: true,
      session: { ...session, pendingProposal: undefined },
      duplicated: true,
    };
  }
  if (session.version !== input.expectedVersion) {
    return {
      ok: false,
      reason:
        "Предложение устарело: сессия уже обновилась. Повторите импорт предмета.",
    };
  }
  const confirmed = input.confirmed
    .map((line) => expenseLineSchema.parse(line))
    .filter((line) => line.quantity > 0);
  const nextVersion = session.version + 1;
  const record: CraftStepRecord = {
    operationId: input.operationId,
    seq: session.steps.length + 1,
    version: nextVersion,
    actionLabel: input.actionLabel,
    before: input.before,
    after: input.after,
    proposed: input.proposed.map((line) => expenseLineSchema.parse(line)),
    confirmed,
    league: input.league,
    rates: { ...input.rates },
    calcVersion: input.calcVersion,
    forecast: input.forecast,
    createdAt: input.createdAt ?? Math.floor(Date.now() / 1000),
  };
  return {
    ok: true,
    session: {
      ...session,
      version: nextVersion,
      item: input.after,
      steps: [...session.steps, record],
      pendingProposal: undefined,
    },
  };
}

// Edit confirmed expenses of an existing recorded step (changes total exactly once).
export function applyEditStep(
  session: CraftSessionState,
  operationId: string,
  confirmed: ExpenseLine[],
): { ok: true; session: CraftSessionState } | { ok: false; reason: string } {
  const idx = session.steps.findIndex((s) => s.operationId === operationId);
  if (idx < 0) return { ok: false, reason: "Запись шага не найдена." };
  const cleaned = confirmed
    .map((line) => expenseLineSchema.parse(line))
    .filter((line) => line.quantity > 0);
  const steps = session.steps.map((s, i) =>
    i === idx ? { ...s, confirmed: cleaned } : s,
  );
  return {
    ok: true,
    session: { ...session, version: session.version + 1, steps },
  };
}

// Pure undo of the latest confirmed step, restoring the item to its `before` snapshot.
export function applyUndoLastStep(
  session: CraftSessionState,
): { ok: true; session: CraftSessionState } | { ok: false; reason: string } {
  if (!session.steps.length) {
    return { ok: false, reason: "Нет шагов для отмены." };
  }
  const last = session.steps[session.steps.length - 1];
  return {
    ok: true,
    session: {
      ...session,
      version: session.version + 1,
      item: last.before,
      steps: session.steps.slice(0, -1),
      pendingProposal: undefined,
    },
  };
}

export function summarizeExpenses(
  steps: CraftStepRecord[],
  currentSheet?: PriceSheet,
): ExpenseTotals {
  let historicalKnown = 0;
  let currentKnown = 0;
  const historicalMissing = new Set<string>();
  const currentMissing = new Set<string>();
  const qtyMap = new Map<string, { itemId: string; name: string; quantity: number }>();
  const leagues = new Set<string>();
  const sheet = currentSheet ? priceSheetSchema.parse(currentSheet) : undefined;

  for (const step of steps) {
    if (step.league) leagues.add(step.league);
    for (const line of step.confirmed) {
      if (line.quantity <= 0) continue;
      const existing = qtyMap.get(line.itemId);
      if (existing) existing.quantity += line.quantity;
      else
        qtyMap.set(line.itemId, {
          itemId: line.itemId,
          name: line.name,
          quantity: line.quantity,
        });

      if (line.priceKnown && line.unitPrice !== null) {
        historicalKnown += line.unitPrice * line.quantity;
      } else {
        historicalMissing.add(line.name);
      }

      if (sheet) {
        const now = lookupPrice(sheet, line.itemId, line.name);
        if (now.price !== null) currentKnown += now.price * line.quantity;
        else currentMissing.add(line.name);
      }
    }
  }

  return {
    historicalKnown,
    historicalMissing: [...historicalMissing],
    currentKnown: sheet ? currentKnown : historicalKnown,
    currentMissing: sheet ? [...currentMissing] : [...historicalMissing],
    quantities: [...qtyMap.values()],
    stepsCount: steps.length,
    mixedLeagues: leagues.size > 1,
  };
}

export function defaultSession(
  baseId: string,
  catalogPatch: string,
  league = "",
): CraftSessionState {
  return {
    id: "active",
    version: 1,
    league,
    catalogPatch,
    item: {
      baseId,
      ilvl: 82,
      rarity: "Normal",
      quality: 0,
      affixes: [],
      augments: [],
      sockets: 0,
    },
    goal: [],
    limits: craftLimitsSchema.parse({}),
    manualPrices: {},
    selectedStrategy: "balanced",
    pinned: false,
    collapsed: false,
    steps: [],
  };
}
