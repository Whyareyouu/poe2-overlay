import {
  mergeAffixes,
  modifier,
  plainText,
  weaponDps,
  type Filter,
  type Parsed,
} from "./item";
import type { Book } from "./price";
import { totals } from "./totals";
export { similar, wider } from "./search";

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
export type TradeResult = {
  id: string;
  at: number;
  total?: number;
  listings: Listing[];
};

const mainStats = ["dps", "es", "ar", "ev", "block", "spirit"];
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
  "Block chance": "block",
  "Attacks per Second": "aps",
  "Critical Hit Chance": "crit",
  Quality: "quality",
};
function stats(item: TradeItem) {
  const values = new Map<string, number>();
  const lines: string[] = [];
  const damage: string[] = [];
  const tiers = new Map<number, string[]>();
  const modsForTotals: Filter[] = [];
  for (const id of [...mainStats, "edps", "pdps", "aps", "crit"]) {
    const n = item.extended?.[id];
    if (typeof n === "number") values.set(id, n);
  }
  for (const p of Array.isArray(item.properties) ? item.properties : []) {
    if (typeof p?.name !== "string") continue;
    const name = plainText(p.name);
    if (!Array.isArray(p.values)) continue;
    const raw = p.values
      .map((v) => v?.[0])
      .filter(Boolean)
      .join(", ");
    if (!raw) continue;
    const value = Number.parseFloat(raw);
    if (propertyId[name] && Number.isFinite(value))
      values.set(propertyId[name], value);
    if (name.endsWith(" Damage") || name === "Attacks per Second")
      damage.push(name + ": " + raw);
    lines.push(name + " · " + raw);
  }
  // Trade's extended DPS can include projected quality. Compare the actual
  // ranges on both sides, falling back to extended for incomplete listings.
  if (damage.length && values.has("aps")) {
    const actual = weaponDps(damage.join("\n"));
    if (
      (!values.get("pdps") || actual.pdps) &&
      (!values.get("edps") || actual.edps)
    )
      for (const [id, n] of Object.entries(actual)) if (n) values.set(id, n);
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

function median(sorted: number[]) {
  const mid = Math.floor(sorted.length / 2);
  return (sorted[mid] + sorted[sorted.length - 1 - mid]) / 2;
}

export function compare(
  result: TradeResult,
  item: Parsed,
  rows: Filter[],
  book?: Book,
  closest = false,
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
        // Missing comparison values stay visible, but cannot pass a sum-only filter.
        if (n == null) return !targets.some(({ filter }) => filter === f);
        return (f.min != null && n < f.min) || (f.max != null && n > f.max);
      })
    )
      continue;
    const missing: string[] = [];
    let difference = 0;
    let distance = 0;
    for (const { filter, n } of targets) {
      const other = valueFor(filter);
      if (other == null) missing.push(filter.label);
      else {
        const change = (other - n) / Math.abs(n);
        difference += change;
        distance += Math.abs(change);
      }
    }
    const delta =
      targets.length && !missing.length
        ? difference / targets.length
        : undefined;
    const ex = inExalts(price.amount, price.currency, book);
    let excluded: string | undefined;
    if (missing.length) excluded = "Не удалось сравнить " + missing.join(", ");
    else if (!ex) excluded = "Нет курса для " + price.currency;
    else if (item.count !== 1)
      excluded = "Оценка доступна для единичных предметов";
    offers.push({
      price,
      delta,
      ex,
      distance: targets.length ? distance / targets.length : 0,
      matched: targets.length - missing.length,
      excluded,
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
  if (closest && targets.length) {
    // Signed differences cancel each other. Use absolute differences for
    // similarity and retain price order for ties and manual searches.
    offers.sort(
      (a, b) =>
        Number(!!a.excluded) - Number(!!b.excluded) ||
        b.matched - a.matched ||
        a.distance - b.distance,
    );
    const fifth = offers[4];
    if (fifth && !fifth.excluded) {
      const limit = Math.max(0.1, fifth.distance);
      for (const offer of offers)
        if (!offer.excluded && offer.distance > limit + Number.EPSILON)
          offer.excluded = "Есть пять более близких аналогов";
    }
  }
  const prices: number[] = [];
  const rawPrices: number[] = [];
  for (const { excluded, ex, delta } of offers) {
    if (excluded || !ex) continue;
    // Cap the effect of unusually large rolls. At -10% a 20 ex ask implies ~27 ex.
    const factor = Math.min(1.5, Math.max(0.65, (1 - (delta ?? 0)) ** 3));
    rawPrices.push(ex);
    prices.push(ex * factor);
  }
  prices.sort((a, b) => a - b);
  rawPrices.sort((a, b) => a - b);
  const estimate = prices.length
    ? {
        value: median(prices),
        raw: median(rawPrices),
        low: prices[Math.floor(prices.length / 4)],
        high: prices[prices.length - 1 - Math.floor(prices.length / 4)],
        count: prices.length,
        adjusted: targets.length > 0,
      }
    : undefined;
  return {
    offers,
    estimate,
    targetCount: targets.length,
    total: result.total,
    loaded: result.listings.length,
  };
}
export type Comparison = ReturnType<typeof compare>;

// A qualitative guide to the sample, not a statistical confidence interval.
export function reliability(
  {
    count,
    low,
    high,
    value,
  }: { count: number; low: number; high: number; value: number },
  widened: boolean,
) {
  const spread = (high - low) / value;
  if (count < 4 || spread > 1) return "low";
  if (!widened && count >= 8 && spread <= 0.35) return "high";
  return "medium";
}
