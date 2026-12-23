import { z } from "zod";
import type { Book } from "../price.ts";
import type { Rules } from "./rules.mts";

export const priceSheetSchema = z.strictObject({
  league: z.string().default(""),
  updatedAt: z.number().nonnegative().default(0),
  stale: z.boolean().default(false),
  unit: z.enum(["Auto", "Exalted", "Chaos", "Divine"]).default("Auto"),
  rates: z.record(z.string(), z.number().positive()).default({
    exalted: 1,
    chaos: 1,
    divine: 100,
  }),
  // Market prices in Exalted Orb, keyed by catalog item name or ID.
  market: z.record(z.string(), z.number().nonnegative()).default({}),
  // Optional hourly trade volume (from GGG Currency Exchange) keyed by tail ID or name.
  volumes: z.record(z.string(), z.number().nonnegative()).optional(),
  // Price source tag ("ggg+scout", "scout", "ggg").
  priceSource: z.string().optional(),
  // Manual user overrides in Exalted Orb, keyed by catalog item ID or name.
  manual: z.record(z.string(), z.number().nonnegative()).default({}),
  // Optional price of a replacement base in Exalted Orb.
  basePrice: z.number().nonnegative().optional(),
  // Optional average net resale/salvage value on a failed attempt in Exalted Orb.
  missSalvage: z.number().nonnegative().optional(),
});

export type PriceSheet = z.infer<typeof priceSheetSchema>;

export type CostBreakdown = {
  knownCost: number;
  missingItems: string[];
  complete: boolean;
  /** Minimum hourly trade volume across priced consumables (undefined if unknown). */
  thinVolume?: number;
  items: Array<{
    id: string;
    name: string;
    quantity: number;
    unitPrice: number | null;
    volume?: number;
    source: "manual" | "market" | "missing";
  }>;
};

export function priceSheetFromBook(
  book: Book | undefined,
  overrides: {
    manual?: Record<string, number>;
    basePrice?: number;
    missSalvage?: number;
    unit?: PriceSheet["unit"];
    league?: string;
  } = {},
): PriceSheet {
  const rates: Record<string, number> = {
    exalted: book?.Rates?.exalted ?? 1,
    chaos: book?.Rates?.chaos ?? 1,
    divine: book?.Rates?.divine ?? 100,
  };
  const market: Record<string, number> = {};
  const volumes: Record<string, number> = {};
  if (book?.Prices) {
    for (const [k, v] of Object.entries(book.Prices)) {
      if (typeof v === "number" && Number.isFinite(v) && v > 0) market[k] = v;
    }
  }
  if (book?.ExchangePrices) {
    for (const [tailId, q] of Object.entries(book.ExchangePrices)) {
      if (typeof q?.Price === "number" && Number.isFinite(q.Price) && q.Price > 0) {
        if (q.Volume >= 30 || !(tailId in market)) market[tailId] = q.Price;
        if (typeof q.Volume === "number" && Number.isFinite(q.Volume) && q.Volume >= 0) {
          volumes[tailId] = q.Volume;
        }
      }
    }
  }
  // Exalted Orb itself is the base accounting unit (1 Exalted = 1).
  market["Exalted Orb"] ??= 1;
  if (rates.chaos > 0 && rates.exalted > 0)
    market["Chaos Orb"] ??= rates.chaos / rates.exalted;
  if (rates.divine > 0 && rates.exalted > 0)
    market["Divine Orb"] ??= rates.divine / rates.exalted;

  return {
    league: overrides.league ?? book?.League ?? "",
    updatedAt: book?.Updated ?? 0,
    stale: book?.Stale ?? false,
    unit: overrides.unit ?? "Auto",
    rates,
    market,
    ...(Object.keys(volumes).length ? { volumes } : {}),
    ...(book?.ExchangeSource ? { priceSource: book.ExchangeSource } : {}),
    manual: { ...(overrides.manual ?? {}) },
    basePrice: overrides.basePrice,
    missSalvage: overrides.missSalvage,
  };
}

const normalizedTableCache = new WeakMap<
  Record<string, number>,
  Map<string, number>
>();

export function normalizePriceKey(s: string): string {
  return s
    .trim()
    .toLowerCase()
    .replace(/[\u2018\u2019`´]/g, "'")
    .replace(/\s+/g, " ");
}

function normalizedTable(table: Record<string, number>) {
  let map = normalizedTableCache.get(table);
  if (!map) {
    map = new Map();
    for (const [k, v] of Object.entries(table)) {
      if (typeof v === "number" && Number.isFinite(v)) {
        map.set(normalizePriceKey(k), v);
      }
    }
    normalizedTableCache.set(table, map);
  }
  return map;
}

export function lookupPrice(
  sheet: PriceSheet,
  id: string,
  name: string,
): { price: number | null; volume?: number; source: "manual" | "market" | "missing" } {
  const tailId = id.includes("/") ? id.slice(id.lastIndexOf("/") + 1) : id;
  const vol = sheet.volumes?.[tailId] ?? sheet.volumes?.[id] ?? sheet.volumes?.[name];
  for (const key of [id, tailId, name]) {
    const manual = sheet.manual[key];
    if (typeof manual === "number" && Number.isFinite(manual) && manual >= 0)
      return { price: manual, source: "manual" };
  }
  const manualNorm = normalizedTable(sheet.manual);
  for (const key of [id, tailId, name]) {
    const manual = manualNorm.get(normalizePriceKey(key));
    if (typeof manual === "number" && Number.isFinite(manual) && manual >= 0)
      return { price: manual, source: "manual" };
  }
  for (const key of [id, tailId, name]) {
    const market = sheet.market[key];
    if (typeof market === "number" && Number.isFinite(market) && market > 0)
      return { price: market, volume: vol, source: "market" };
  }
  const marketNorm = normalizedTable(sheet.market);
  for (const key of [id, tailId, name]) {
    const market = marketNorm.get(normalizePriceKey(key));
    if (typeof market === "number" && Number.isFinite(market) && market > 0)
      return { price: market, volume: vol, source: "market" };
  }
  return { price: null, source: "missing" };
}

export function actionCost(
  r: Rules,
  sheet: PriceSheet,
  consumables: string[],
): CostBreakdown {
  const counts = new Map<string, number>();
  for (const id of consumables) counts.set(id, (counts.get(id) ?? 0) + 1);
  let knownCost = 0;
  let thinVolume = Infinity;
  const missingItems: string[] = [];
  const items: CostBreakdown["items"] = [];
  for (const [id, quantity] of counts) {
    const name = r.c.data.base_items[id]?.name ?? id;
    const found = lookupPrice(sheet, id, name);
    if (found.price === null) {
      missingItems.push(name);
    } else {
      knownCost += found.price * quantity;
      if (found.volume !== undefined && found.volume < thinVolume) {
        thinVolume = found.volume;
      }
    }
    items.push({
      id,
      name,
      quantity,
      unitPrice: found.price,
      ...(found.volume !== undefined ? { volume: found.volume } : {}),
      source: found.source,
    });
  }
  return {
    knownCost,
    missingItems,
    complete: missingItems.length === 0,
    ...(Number.isFinite(thinVolume) ? { thinVolume } : {}),
    items,
  };
}

export function baseReplacementCost(
  r: Rules,
  sheet: PriceSheet,
): { knownCost: number; complete: boolean; missingItems: string[] } {
  if (
    typeof sheet.basePrice === "number" &&
    Number.isFinite(sheet.basePrice) &&
    sheet.basePrice >= 0
  ) {
    return { knownCost: sheet.basePrice, complete: true, missingItems: [] };
  }
  const baseName = r.b.base.name;
  const manualNorm = normalizedTable(sheet.manual);
  const manual =
    sheet.manual[r.b.id] ??
    sheet.manual[baseName] ??
    manualNorm.get(normalizePriceKey(baseName));
  if (typeof manual === "number" && Number.isFinite(manual) && manual >= 0) {
    return { knownCost: manual, complete: true, missingItems: [] };
  }
  return {
    knownCost: 0,
    complete: false,
    missingItems: [`База «${baseName}»`],
  };
}

export function formatExalted(
  value: number | null | undefined,
  sheet?: PriceSheet,
): string {
  if (value === null || value === undefined || !Number.isFinite(value))
    return "—";
  if (value === 0) return "0 Ex";
  const unit = sheet?.unit ?? "Auto";
  const ex = sheet?.rates.exalted || 1;
  const chaosRatio = (sheet?.rates.chaos || ex) / ex;
  const divineRatio = (sheet?.rates.divine || 100 * ex) / ex;
  const pick =
    unit === "Auto"
      ? value >= divineRatio && divineRatio > 1
        ? "Divine"
        : value >= chaosRatio && chaosRatio > 1.05
          ? "Chaos"
          : "Exalted"
      : unit;
  const ratio =
    pick === "Divine" ? divineRatio : pick === "Chaos" ? chaosRatio : 1;
  const converted = value / (ratio || 1);
  const digits = converted >= 100 ? 0 : converted >= 10 ? 1 : 2;
  const suffix = pick === "Divine" ? "Div" : pick === "Chaos" ? "Ch" : "Ex";
  return `${Number(converted.toFixed(digits))} ${suffix}`;
}
