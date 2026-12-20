export type Deal = {
  id: string;
  item: string;
  base: string;
  player: string;
  value: number;
  unit: string;
  at: number;
};
export function filterDeals(
  rows: Deal[],
  search: string,
  side: number,
  days: number,
  unit: string,
  now = new Date(),
) {
  const start = new Date(now);
  start.setHours(0, 0, 0, 0);
  start.setDate(start.getDate() - days + 1);
  const query = search.trim().toLowerCase();
  return rows
    .filter(
      (r) =>
        r.unit === unit &&
        (!days || r.at >= start.getTime()) &&
        (!side || Math.sign(r.value) === side) &&
        [r.item, r.player, r.base].some((t) => t.toLowerCase().includes(query)),
    )
    .sort((a, b) => b.at - a.at);
}
export function totals(deals: Deal[]) {
  let earned = 0,
    spent = 0;
  for (const { value } of deals)
    if (value > 0) earned += Math.round(value * 10000);
    else spent -= Math.round(value * 10000);
  return [earned / 10000, spent / 10000, (earned - spent) / 10000];
}
export function csv(rows: Deal[]) {
  const escape = (s: string) =>
    '"' + s.replace(/^([\s]*[=+@-])/, "'$1").replaceAll('"', '""') + '"';
  return [
    "Предмет;База;Игрок;Сумма;Валюта;Время UTC",
    ...rows.map((r) =>
      [
        escape(r.item),
        escape(r.base),
        escape(r.player),
        r.value,
        escape(r.unit),
        new Date(r.at).toISOString(),
      ].join(";"),
    ),
  ].join("\r\n");
}
