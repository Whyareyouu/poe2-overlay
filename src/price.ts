export type Book = {
  League: string;
  Leagues: string[];
  Rates: Record<string, number>;
  Prices: Record<string, number>;
  UniqueCategories?: Record<string, string>;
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
function priceKey(b: Book, names: string[]) {
  for (const name of names) {
    const q = b.Prices[name];
    if (typeof q === "number" && q > 0) return name;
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
