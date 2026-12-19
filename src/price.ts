export type Book = {
  League: string;
  Leagues: string[];
  Rates: Record<string, number>;
  Prices: Record<string, number>;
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
export function money(value: number | undefined, mode: string, book?: Book) {
  if (!value || value <= 0 || !Number.isFinite(value)) return "?";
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
  if (!Number.isFinite(ratio) || !ratio) return "?";
  const n = value / ratio;
  return (
    (n < 0.01 ? "<0.01" : String(Number(n.toFixed(n >= 100 ? 1 : 2)))) +
    " " +
    (unit === "Divine" ? "div" : unit === "Chaos" ? "c" : "ex")
  );
}
export function compact(value: number | undefined, mode: string, b?: Book) {
  const text = money(value, mode, b);
  if (text === "?") return text;
  const [v, unit] = text.split(" ");
  const amount = Number(v);
  const amountText =
    amount >= 1e6
      ? +(amount / 1e6).toPrecision(3) + "M"
      : amount >= 1000
        ? +(amount / 1000).toPrecision(3) + "k"
        : Number.isFinite(amount)
          ? String(+amount.toPrecision(3))
          : v;
  return amountText + unit[0];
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
export function quote(b: Book | undefined, names: string[], count = 1) {
  for (const name of names) {
    const q = b?.Prices[name];
    if (typeof q === "number" && q > 0 && count > 0) return q * count;
  }
}
