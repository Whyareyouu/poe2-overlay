import {
  mergeAffixes,
  modifier,
  plainText,
  weaponDps,
  type Filter,
  type Parsed,
} from "./item";
import type { Book } from "./price";
import { loosenActive, priorityFor, similar, wider } from "./search";
import { totals } from "./totals";
export { loosenActive, similar, wider };

type Mod =
  | string
  | { description: string; hash?: string; mods?: { tier?: string }[] };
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
const STALE_MS = 7 * 24 * 60 * 60 * 1000;
const currencies: Record<string, string> = {
  exalted: "Exalted Orb",
  "exalted-orb": "Exalted Orb",
  chaos: "Chaos Orb",
  "chaos-orb": "Chaos Orb",
  divine: "Divine Orb",
  "divine-orb": "Divine Orb",
  vaal: "Vaal Orb",
  "vaal-orb": "Vaal Orb",
  regal: "Regal Orb",
  "regal-orb": "Regal Orb",
  alch: "Orb of Alchemy",
  "orb-of-alchemy": "Orb of Alchemy",
  annul: "Orb of Annulment",
  "orb-of-annulment": "Orb of Annulment",
  aug: "Orb of Augmentation",
  "orb-of-augmentation": "Orb of Augmentation",
  transmute: "Orb of Transmutation",
  "orb-of-transmutation": "Orb of Transmutation",
  chance: "Orb of Chance",
  "orb-of-chance": "Orb of Chance",
  artificer: "Artificer's Orb",
  "artificers-orb": "Artificer's Orb",
  gcp: "Gemcutter's Prism",
  "gemcutters-prism": "Gemcutter's Prism",
  "fracturing-orb": "Fracturing Orb",
  "lesser-jewellers-orb": "Lesser Jeweller's Orb",
  "greater-jewellers-orb": "Greater Jeweller's Orb",
  "perfect-jewellers-orb": "Perfect Jeweller's Orb",
  mirror: "Mirror of Kalandra",
  "mirror-of-kalandra": "Mirror of Kalandra",
  "mirror-shard": "Mirror Shard",
};
function inExalts(amount: number, currency: string, book?: Book) {
  if (currency === "exalted" || currency === "exalted-orb") return amount;
  if (!book) return;
  const rate =
    (book.Rates.exalted > 0 ? book.Rates[currency] / book.Rates.exalted : 0) ||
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
export function extractListingStats(item: TradeItem) {
  const values = new Map<string, number>();
  const lines: string[] = [];
  const lineKeys: (string | null)[] = [];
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
    lineKeys.push(propertyId[name] ?? null);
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
  const modCtx = {
    armour: values.has("ar") || values.has("ev") || values.has("es"),
    shield: values.has("block"),
    attackWeapon: values.has("aps"),
  };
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
      const f = modifier(line, tag, modCtx);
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
    lineKeys.push(f.affixKey ?? f.id ?? null);
  }
  for (const f of totals(modsForTotals, { localEs: values.has("es") }))
    values.set(f.id, f.min!);
  return { values, lines, lineKeys, tiers };
}

export type LineDiff = {
  /** Listing value minus your item's value (positive = listing is higher). */
  delta: number;
  /** False when lower might be better ("reduced", "less", "taken", "Requirements"). */
  clear: boolean;
};

function commonUniqueLines(
  offers: Array<{ lines: string[] }>,
  item: Parsed,
): Set<string> {
  if (item.rarity !== "Unique" || offers.length < 3) return new Set();
  const first = offers[0]!.lines;
  const rest = offers.slice(1).map((o) => new Set(o.lines));
  const nonRolling = new Set(
    item.filters
      .filter((f) => f.group === "stat" && f.roll == null)
      .map((f) => f.label),
  );
  return new Set(
    first.filter(
      (line) =>
        !line.includes(" · ") &&
        rest.every((s) => s.has(line)) &&
        (!nonRolling.size || nonRolling.has(line)),
    ),
  );
}

function median(sorted: number[]) {
  const mid = Math.floor(sorted.length / 2);
  return (sorted[mid] + sorted[sorted.length - 1 - mid]) / 2;
}

function adjustedPrice(ex: number, delta?: number) {
  // Cap the effect of unusually large rolls. At -10% a 20 ex ask implies ~27 ex.
  const factor = Math.min(1.5, Math.max(0.65, (1 - (delta ?? 0)) ** 3));
  return ex * factor;
}

export function compare(
  result: TradeResult,
  item: Parsed,
  rows: Filter[],
  book?: Book,
  closest = false,
) {
  const priority = priorityFor(item.filters);
  const targets = rows.flatMap((f, i) => {
    const n = item.filters[i].min;
    return f.enabled &&
      n &&
      !(f.tag === "pseudo" && !f.parts) &&
      (f.group === "stat" ||
        (f.group === "equipment_filters" && f.id !== "rune_sockets"))
      ? [{ filter: f, n, weight: Math.max(25, priority(item.filters[i])) }]
      : [];
  });
  const combined = rows.filter((f) => f.enabled && f.sumIds);
  const myValues = new Map<string, number>();
  for (const f of item.filters) {
    if (f.min != null && Number.isFinite(f.min)) {
      if (f.affixKey) myValues.set(f.affixKey, f.min);
      if (f.id) myValues.set(f.id, f.min);
    }
  }
  const now = result.at > 1e11 ? result.at : Date.now();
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
    const { values, lines, lineKeys, tiers } = extractListingStats(entry.item);
    // Prefer the summed line or weighted group sum. A Trade hash can still
    // identify a modifier when the listing description differs locally.
    const valueFor = (f: Filter) => {
      if (f.weightedSum && f.sumIds?.length) {
        let sum = 0;
        let found = false;
        for (const id of f.sumIds) {
          const v = values.get(id);
          if (v != null) {
            sum += v;
            found = true;
          }
        }
        return found ? sum : undefined;
      }
      return (
        (f.affixKey ? values.get(f.affixKey) : undefined) ?? values.get(f.id)
      );
    };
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
    let weightedDistance = 0;
    let totalWeight = 0;
    for (const { filter, n, weight } of targets) {
      const other = valueFor(filter);
      if (other == null) missing.push(filter.label);
      else {
        const rawChange = (other - n) / Math.abs(n);
        const change = Math.max(-0.5, Math.min(0.6, rawChange));
        difference += change;
        weightedDistance += Math.abs(rawChange) * weight;
        totalWeight += weight;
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
    const indexedTs = entry.listing.indexed
      ? Date.parse(entry.listing.indexed)
      : NaN;
    const stale = Number.isFinite(indexedTs) && now - indexedTs > STALE_MS;
    const lineDiffs = new Map<number, LineDiff>();
    for (let li = 0; li < lines.length; li++) {
      const k = lineKeys[li];
      if (!k) continue;
      const mine = myValues.get(k);
      const theirs = values.get(k);
      if (mine == null || theirs == null) continue;
      const delta = Math.round((theirs - mine) * 100) / 100;
      const clear =
        mine >= 0 &&
        theirs >= 0 &&
        !/\b(reduced|less|taken|requirements?)\b/i.test(lines[li]!);
      lineDiffs.set(li, { delta, clear });
    }
    offers.push({
      price,
      delta,
      ex,
      distance: totalWeight ? weightedDistance / totalWeight : 0,
      matched: targets.length - missing.length,
      excluded,
      stale,
      lines,
      lineDiffs,
      tiers,
      quality: values.get("quality"),
      ilvl: typeof entry.item.ilvl === "number" ? entry.item.ilvl : undefined,
      account:
        typeof entry.listing.account?.name === "string"
          ? entry.listing.account.name
          : undefined,
      indexed: entry.listing.indexed,
      name: [entry.item.name, entry.item.typeLine].filter(Boolean).join(" "),
      rawListing: entry,
    });
  }
  if (closest && targets.length) {
    // Signed differences cancel each other. Rank by priority-weighted absolute
    // distance while retaining price order for ties and manual searches.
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
  // Robust log-price outlier rejection (modified Z-score via MAD) to strip
  // price-fixing bait on the low end and troll listings on the high end.
  let outliers = 0;
  const usable = offers.filter((o) => !o.excluded && o.ex);
  if (usable.length >= 5) {
    const scored = usable.map((offer) => {
      const adj = adjustedPrice(offer.ex!, offer.delta);
      return { offer, adj, log: Math.log(adj) };
    });
    const sortedLogs = scored.map((s) => s.log).sort((a, b) => a - b);
    const medLog = median(sortedLogs);
    const medPrice = Math.exp(medLog);
    const absDevs = sortedLogs
      .map((x) => Math.abs(x - medLog))
      .sort((a, b) => a - b);
    const mad = Math.max(median(absDevs), 0.12);
    const flagged = scored
      .map((s) => ({
        ...s,
        z: (0.6745 * (s.log - medLog)) / mad,
      }))
      .filter(
        (s) =>
          (s.z < -3 && s.adj < medPrice * 0.35) ||
          (s.z > 3.5 && s.adj > medPrice * 3.5),
      )
      .sort((a, b) => Math.abs(b.z) - Math.abs(a.z))
      .slice(0, Math.floor((usable.length - 3) / 2));
    for (const f of flagged) {
      f.offer.excluded =
        f.z < 0
          ? "Аномально низкая цена (возможен прайсфикс)"
          : "Аномально высокая цена";
      outliers++;
    }
  }
  const prices: number[] = [];
  const rawPrices: number[] = [];
  let staleCount = 0;
  for (const { excluded, ex, delta, stale } of offers) {
    if (excluded || !ex) continue;
    rawPrices.push(ex);
    prices.push(adjustedPrice(ex, delta));
    if (stale) staleCount++;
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
        outliers,
        stale: staleCount,
      }
    : undefined;
  return {
    offers,
    commonLines: commonUniqueLines(offers, item),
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
    stale = 0,
  }: {
    count: number;
    low: number;
    high: number;
    value: number;
    stale?: number;
  },
  widened: boolean,
) {
  const spread = (high - low) / value;
  if (count < 4 || spread > 1) return "low";
  if (
    !widened &&
    count >= 8 &&
    spread <= 0.35 &&
    stale / count < 0.75
  )
    return "high";
  return "medium";
}
