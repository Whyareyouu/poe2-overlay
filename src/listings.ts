import {
  loosen,
  mergeAffixes,
  modifier,
  plainText,
  type Filter,
  type Parsed,
} from "./item";
import type { Book } from "./price";
import { overlaps, totals } from "./totals";

type Mod =
  string | { description: string; hash?: string; mods?: { tier?: string }[] };
type TradeItem = {
  ilvl?: number;
  name?: string;
  typeLine?: string;
  extended?: Record<string, unknown>;
  properties?: { name: string; values: [string, number][] }[];
} & Partial<
  Record<
    | "explicitMods"
    | "implicitMods"
    | "runeMods"
    | "enchantMods"
    | "craftedMods"
    | "fracturedMods"
    | "desecratedMods",
    Mod[]
  >
>;
export type Listing = {
  item: TradeItem;
  listing: {
    account?: { name?: string };
    indexed?: string;
    price?: { amount: number; currency: string };
  };
};
export type TradeResult = { id: string; at: number; listings: Listing[] };

const mainStats = ["dps", "es", "ar", "ev", "block", "spirit"];
// Exact copies of six-affix rares are uncommon. Keep the base, rarity,
// corruption and up to three numeric filters, preferring total defences/DPS.
export function similar(filters: Filter[]) {
  const relevant = filters.filter((f) => f.enabled && f.min && f.min > 0);
  const primary = relevant
    .filter((f) => mainStats.includes(f.id))
    .sort((a, b) => b.min! - a.min!)
    .slice(0, 2);
  const extra = relevant.filter(
    (f) =>
      f.group === "stat" &&
      f.tag !== "rune" &&
      f.tag !== "implicit" &&
      !(
        primary.length &&
        /increased (Armour|Evasion|Energy Shield|Physical Damage)|maximum Energy Shield/i.test(
          f.label,
        )
      ),
  );
  // Two different elemental rolls can be matched by any combination
  // of elements on another item. Keep single rolls specific by default.
  const elemental = filters.find(
    (f) => f.id === "pseudo.pseudo_total_elemental_resistance",
  );
  const combine =
    elemental &&
    (elemental.min ?? 0) > 0 &&
    filters.filter((f) => f.tag !== "pseudo" && overlaps(f, elemental)).length >
      1;
  const selected = new Set(primary);
  for (const f of extra) {
    if (f.sumIds && selected.size < 3) selected.add(f);
  }
  if (combine && selected.size < 3) selected.add(elemental);
  for (const f of extra) {
    if (selected.size === 3) break;
    selected.add(combine && overlaps(f, elemental) ? elemental : f);
  }
  return loosen(filters, true).map((f, i) => {
    if (f.group === "stat" || f.group === "equipment_filters")
      f.enabled = selected.has(filters[i]);
    return f;
  });
}

// Only relax an automatic search. Keep at least one numeric characteristic.
export function wider(filters: Filter[]) {
  const active = filters.filter(
    (f) => f.enabled && (f.group === "stat" || f.group === "equipment_filters"),
  );
  if (active.length < 2) return;
  const drop = active.filter((f) => f.group === "stat").at(-1) ?? active.at(-1);
  return filters.map((f) => (f === drop ? { ...f, enabled: false } : f));
}

const currencies: Record<string, string> = {
  vaal: "Vaal Orb",
  regal: "Regal Orb",
  alch: "Orb of Alchemy",
  annul: "Orb of Annulment",
  aug: "Orb of Augmentation",
  transmute: "Orb of Transmutation",
  mirror: "Mirror of Kalandra",
};
function inExalts(amount: number, currency: string, book?: Book) {
  if (currency === "exalted") return amount;
  if (!book) return;
  const rate =
    book.Rates[currency] / book.Rates.exalted ||
    book.Prices[currencies[currency]];
  if (rate > 0 && Number.isFinite(rate)) return amount * rate;
}

const propertyId: Record<string, string> = {
  "Energy Shield": "es",
  Armour: "ar",
  "Evasion Rating": "ev",
  Evasion: "ev",
  Spirit: "spirit",
  "Block Chance": "block",
  "Attacks per Second": "aps",
  "Critical Hit Chance": "crit",
  Quality: "quality",
};
function stats(item: TradeItem) {
  const values = new Map<string, number>();
  const lines: string[] = [];
  const tiers = new Map<number, string[]>();
  const modsForTotals: Filter[] = [];
  for (const id of [...mainStats, "edps", "pdps", "aps", "crit"]) {
    const n = item.extended?.[id];
    if (typeof n === "number") values.set(id, n);
  }
  for (const p of Array.isArray(item.properties) ? item.properties : []) {
    if (typeof p?.name !== "string") continue;
    const name = plainText(p.name);
    const raw = p.values?.[0]?.[0];
    if (!raw) continue;
    const value = Number.parseFloat(raw);
    if (propertyId[name] && Number.isFinite(value))
      values.set(propertyId[name], value);
    lines.push(name + " · " + raw);
  }
  for (const tag of [
    "explicit",
    "implicit",
    "rune",
    "enchant",
    "crafted",
    "fractured",
    "desecrated",
  ] as const) {
    const mods = item[`${tag}Mods`];
    if (!Array.isArray(mods)) continue;
    for (const m of mods) {
      const description = typeof m === "string" ? m : m?.description;
      if (typeof description !== "string") continue;
      const line = plainText(description);
      const f = modifier(line, tag);
      if (typeof m !== "string" && Array.isArray(m.mods)) {
        f.tiers = m.mods.flatMap((mod) =>
          typeof mod?.tier === "string" && /^[PS]\d+$/.test(mod.tier)
            ? [mod.tier]
            : [],
        );
      }
      modsForTotals.push(f);
      const id =
        typeof m !== "string" && typeof m.hash === "string"
          ? m.hash.replace(/^stat\./, "")
          : f.id;
      if (id && f.min != null) {
        values.set(id, f.min);
        if (f.variant) values.set(f.id, f.min);
      }
    }
  }
  for (const f of mergeAffixes(modsForTotals)) {
    if (f.affixKey && f.min != null) values.set(f.affixKey, f.min);
    if (f.tiers?.length) tiers.set(lines.length, f.tiers);
    lines.push(f.label);
  }
  for (const f of totals(modsForTotals)) values.set(f.id, f.min!);
  return { values, lines, tiers };
}

export function compare(
  result: TradeResult,
  item: Parsed,
  rows: Filter[],
  book?: Book,
) {
  const targets = rows.flatMap((f, i) => {
    const n = item.filters[i].min;
    return f.enabled &&
      n &&
      !(f.tag === "pseudo" && !f.parts) &&
      (f.group === "stat" ||
        (f.group === "equipment_filters" && f.id !== "rune_sockets"))
      ? [{ filter: f, n }]
      : [];
  });
  const prices: number[] = [];
  const combined = rows.filter((f) => f.enabled && f.sumIds);
  const offers = [];
  for (const entry of result.listings) {
    const price = entry?.listing?.price;
    if (
      typeof price?.currency !== "string" ||
      !price.currency ||
      !Number.isFinite(price.amount) ||
      price.amount <= 0 ||
      !entry.item
    )
      continue;
    const { values, lines, tiers } = stats(entry.item);
    // Prefer the summed line. A Trade hash can still identify a modifier
    // when the listing description doesn't match the local stat catalog.
    const valueFor = (f: Filter) =>
      (f.affixKey ? values.get(f.affixKey) : undefined) ?? values.get(f.id);
    if (
      combined.some((f) => {
        const n = valueFor(f);
        return (
          n == null ||
          (f.min != null && n < f.min) ||
          (f.max != null && n > f.max)
        );
      })
    )
      continue;
    const differences = targets.flatMap(({ filter, n }) => {
      const other = valueFor(filter);
      return other == null ? [] : [(other - n) / Math.abs(n)];
    });
    const delta = differences.length
      ? differences.reduce((a, b) => a + b, 0) / differences.length
      : undefined;
    const ex = inExalts(price.amount, price.currency, book);
    // Heuristic, not a fitted model. At -10% a 20 ex ask implies ~27 ex.
    // Cap the multiplier so a single unusual roll cannot dominate.
    if (ex && item.count === 1 && (!targets.length || delta != null)) {
      const factor = Math.min(1.5, Math.max(0.65, (1 - (delta ?? 0)) ** 3));
      prices.push(ex * factor);
    }
    offers.push({
      price,
      delta,
      lines,
      tiers,
      quality: values.get("quality"),
      ilvl: typeof entry.item.ilvl === "number" ? entry.item.ilvl : undefined,
      account:
        typeof entry.listing.account?.name === "string"
          ? entry.listing.account.name
          : undefined,
      indexed: entry.listing.indexed,
      name: [entry.item.name, entry.item.typeLine].filter(Boolean).join(" "),
    });
  }
  prices.sort((a, b) => a - b);
  const mid = Math.floor(prices.length / 2);
  const estimate = prices.length
    ? {
        value: (prices[mid] + prices[prices.length - 1 - mid]) / 2,
        low: prices[Math.floor(prices.length / 4)],
        high: prices[prices.length - 1 - Math.floor(prices.length / 4)],
        count: prices.length,
        adjusted: targets.length > 0,
      }
    : undefined;
  return { offers, estimate };
}
export type Comparison = ReturnType<typeof compare>;
