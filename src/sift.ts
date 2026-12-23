import type { Filter } from "./item";
import { extractListingStats, type Listing, type TradeResult } from "./listings";

export type AskWant = {
  id: string;
  group: Filter["group"];
  min?: number;
  max?: number;
  option?: string;
  affixKey?: string;
  sumIds?: string[];
  weightedSum?: boolean;
};

export type SearchAsk = {
  league: string;
  corrupted: string | null;
  rarity: string | null;
  category: string | null;
  type: string | null;
  name: string | null;
  wants: AskWant[];
};

export function askFromFilters(league: string, rows: Filter[]): SearchAsk {
  const active = rows.filter((f) => f.enabled);
  const opt = (id: string) => active.find((f) => f.id === id)?.option ?? null;
  const wants: AskWant[] = [];
  for (const f of active) {
    if (f.group === "identity" || f.id === "corrupted") continue;
    wants.push({
      id: f.id,
      group: f.group,
      min: f.min,
      max: f.max,
      option: f.option,
      affixKey: f.affixKey,
      sumIds: f.sumIds,
      weightedSum: f.weightedSum,
    });
  }
  return {
    league,
    corrupted: opt("corrupted"),
    rarity: opt("rarity"),
    category: opt("category"),
    type: opt("type"),
    name: opt("name"),
    wants,
  };
}

function isNarrowerWant(next: AskWant, sent: AskWant): boolean {
  if (next.id !== sent.id || next.group !== sent.group) return false;
  if (sent.option !== undefined && next.option !== sent.option) return false;
  if (sent.min !== undefined && (next.min === undefined || next.min < sent.min - 1e-6))
    return false;
  if (sent.max !== undefined && (next.max === undefined || next.max > sent.max + 1e-6))
    return false;
  return true;
}

// Filters that cannot be reliably verified locally from listing JSON.
function isBlindFilter(w: AskWant): boolean {
  if (w.group === "misc_filters" && w.id !== "ilvl" && w.id !== "quality") return true;
  if (w.group === "equipment_filters" && w.id === "rune_sockets") return true;
  if (w.id.includes("|")) return true;
  return false;
}

/**
 * Returns true if every listing matching `next` is already guaranteed to be
 * included in the results returned for `sent`. When true, we can re-filter
 * the already downloaded listings locally without spending a Trade search.
 */
export function coversAsk(sent: SearchAsk, next: SearchAsk): boolean {
  if (sent.league !== next.league) return false;
  if (sent.corrupted !== next.corrupted) return false;
  if (sent.name !== next.name) return false;
  if (sent.rarity && sent.rarity !== next.rarity) return false;
  // Moving from specific base `type` to broader `category` is wider, not narrower.
  if (sent.type && sent.type !== next.type) return false;
  if (sent.category && !next.category && !next.type) return false;
  // Blind filters cannot be added locally; they must match what was sent.
  for (const w of next.wants) {
    if (
      isBlindFilter(w) &&
      !sent.wants.some((o) => isNarrowerWant(w, o) && isNarrowerWant(o, w))
    ) {
      return false;
    }
  }
  return sent.wants.every((o) => next.wants.some((w) => isNarrowerWant(w, o)));
}

function matchesWant(listing: Listing, w: AskWant): boolean {
  if (isBlindFilter(w)) return true;
  if (w.id === "ilvl") {
    const n = listing.item?.ilvl;
    if (typeof n !== "number") return true;
    return (
      (w.min === undefined || n >= w.min - 1e-6) &&
      (w.max === undefined || n <= w.max + 1e-6)
    );
  }
  const { values } = extractListingStats(listing.item);
  let val: number | undefined;
  if (w.weightedSum && w.sumIds?.length) {
    let sum = 0;
    let found = false;
    for (const id of w.sumIds) {
      const v = values.get(id);
      if (v != null) {
        sum += v;
        found = true;
      }
    }
    if (found) val = sum;
  } else {
    val = (w.affixKey ? values.get(w.affixKey) : undefined) ?? values.get(w.id);
  }
  if (val === undefined) return false;
  if (w.min !== undefined && val < w.min - 1e-6) return false;
  if (w.max !== undefined && val > w.max + 1e-6) return false;
  return true;
}

/**
 * Locally filters an already-fetched TradeResult against a narrower `next` ask.
 */
export function siftTradeResult(
  result: TradeResult,
  sent: SearchAsk,
  next: SearchAsk,
): TradeResult {
  const extraWants = next.wants.filter(
    (w) => !sent.wants.some((o) => isNarrowerWant(o, w)),
  );
  const needType = next.type && !sent.type ? next.type : null;
  const listings = result.listings.filter((entry) => {
    if (!entry?.item) return false;
    if (needType && entry.item.typeLine !== needType) return false;
    return extraWants.every((w) => matchesWant(entry, w));
  });
  return {
    ...result,
    listings,
  };
}
