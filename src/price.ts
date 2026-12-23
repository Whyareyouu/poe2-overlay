export type ExchangeQuote = {
  Price: number;
  Volume: number;
  Hour: number;
};
export type Book = {
  League: string;
  Leagues: string[];
  Rates: Record<string, number>;
  Prices: Record<string, number>;
  UniqueCategories?: Record<string, string>;
  ExchangePrices?: Record<string, ExchangeQuote>;
  ExchangeSource?: string;
  Updated: number;
  Stale: boolean;
};
export type Estimate = {
  Value: number;
  Low: number;
  High: number | null;
  Count: number;
  Median: number | null;
  AsOf: string;
};
export function money(
  value: number | undefined,
  mode: string,
  book?: Book,
  compact = false,
) {
  if (!value || value <= 0 || !Number.isFinite(value)) return;
  const rates = book?.Rates;
  const c = rates ? rates.chaos / rates.exalted : Infinity,
    d = rates ? rates.divine / rates.exalted : Infinity;
  const unit =
    mode === "Auto"
      ? value >= d
        ? "Divine"
        : value >= c
          ? "Chaos"
          : "Exalted"
      : mode;
  const ratio = unit === "Divine" ? d : unit === "Chaos" ? c : 1;
  if (!Number.isFinite(ratio) || !ratio) return;
  const n = value / ratio;
  const rounded = Number(n.toFixed(n >= 100 ? 1 : 2));
  const amount =
    n < 0.01 ? "<0.01" : compact ? compactAmount(rounded) : String(rounded);
  return { amount, currency: unit.toLowerCase() };
}
function compactAmount(amount: number) {
  if (amount >= 1e6) return +(amount / 1e6).toPrecision(3) + "M";
  if (amount >= 1000) return +(amount / 1000).toPrecision(3) + "k";
  return String(+amount.toPrecision(3));
}
export function age(b: Book) {
  return (
    (b.Stale ? "Кеш · " : "") +
    new Date(b.Updated * 1000).toLocaleString("ru-RU", {
      day: "numeric",
      month: "short",
      hour: "2-digit",
      minute: "2-digit",
    })
  );
}
function normalizeKey(s: string) {
  return s.replace(/[\u2018\u2019`]/g, "'").trim().toLowerCase();
}

const foldedIndex = new WeakMap<Book, Map<string, string>>();

function priceKey(b: Book, names: string[]) {
  for (const name of names) {
    if (!name) continue;
    const q = b.Prices[name];
    if (typeof q === "number" && q > 0) return name;
  }
  let idx = foldedIndex.get(b);
  if (!idx) {
    idx = new Map<string, string>();
    for (const [k, v] of Object.entries(b.Prices)) {
      if (typeof v === "number" && v > 0) idx.set(normalizeKey(k), k);
    }
    foldedIndex.set(b, idx);
  }
  for (const name of names) {
    if (!name) continue;
    const hit = idx.get(normalizeKey(name));
    if (hit) return hit;
  }
}

export function quote(b: Book | undefined, names: string[], count = 1) {
  if (!b || count <= 0) return;
  const key = priceKey(b, names);
  if (key) return b.Prices[key] * count;
}

export function itemQuote(
  book: Book | undefined,
  item: import("./item").Parsed,
) {
  const level = item.filters.find((f) => f.id === "gem_level")?.min;
  if (level && item.base.startsWith("Uncut "))
    return quote(book, [item.base + " (Level " + level + ")"], item.count);
  return quote(book, [item.name, item.base], item.count);
}

export function uniqueQuote(
  book: Book | undefined,
  item: import("./item").Parsed,
) {
  if (!book || !item.identified) return;
  const key = priceKey(book, [item.name + " " + item.base, item.name]);
  if (!key) return;
  const category = book.UniqueCategories?.[key];
  let label = "Базовая цена без учёта роллов";
  if (category === "jewel") {
    label = "Нижняя цена среди самоцветов с осквернением и без";
  } else if (category) {
    label = item.corrupted
      ? "Нижняя цена неосквернённой версии"
      : "Нижняя цена без учёта роллов";
  }
  return { label, value: book.Prices[key] * item.count };
}

export type UnidentifiedUniqueOption = {
  name: string;
  price: number;
};

/**
 * Returns all known Unique items sharing the given base type from the market book,
 * sorted from most expensive to cheapest, along with min/max price bounds.
 */
export function unidentifiedUniques(
  book: Book | undefined,
  base: string,
):
  | {
      candidates: UnidentifiedUniqueOption[];
      min: number;
      max: number;
    }
  | undefined {
  if (!book || !base || !book.UniqueCategories) return;
  const suffix = " " + normalizeKey(base);
  const wantSpecial = /^(runemastered|runeforged) /i.test(base.trim());
  const byName = new Map<string, number>();

  for (const key of Object.keys(book.UniqueCategories)) {
    const price = book.Prices[key];
    if (typeof price !== "number" || !Number.isFinite(price) || price <= 0)
      continue;
    const norm = normalizeKey(key);
    if (!norm.endsWith(suffix) || norm.length <= suffix.length) continue;
    const name = key.slice(0, key.length - base.length - 1).trim();
    if (!name) continue;
    if (!wantSpecial && /\b(Runemastered|Runeforged)\b/i.test(name)) continue;
    const prev = byName.get(name);
    if (prev === undefined || price > prev) byName.set(name, price);
  }

  if (!byName.size) return;
  const candidates = [...byName.entries()]
    .map(([name, price]) => ({ name, price }))
    .sort((a, b) => b.price - a.price || a.name.localeCompare(b.name));
  const prices = candidates.map((c) => c.price);
  return {
    candidates,
    min: Math.min(...prices),
    max: Math.max(...prices),
  };
}
