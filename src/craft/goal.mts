import {
  type Rules,
  type ItemState,
  type Target,
  blocked,
  unknown,
  combinationIssue,
  sourceIssue,
  stateIssue,
  rareIssue,
  forcedFracture,
  pool,
} from "./rules.mts";

// Structural feasibility for a set of exact tiers, independent of prices and roll odds.
// Current removable affixes can be replaced. Fractured affixes must coexist with the goal.
export function checkGoal(r: Rules, item: ItemState, targets: Target[]) {
  const issue = stateIssue(r, item);
  if (issue) return issue;
  const seen = new Set<string>();
  const missing: Target[] = [];
  for (const t of targets) {
    if (seen.has(t.modId)) return blocked("Одно свойство указано дважды.");
    seen.add(t.modId);
    if (
      item.corruption === t.modId ||
      item.affixes.some(
        (a) => a.modId === t.modId && (!t.via || a.via === t.via),
      )
    )
      continue;
    const problem = sourceIssue(r, item, t);
    if (problem) return problem;
    missing.push(t);
  }
  if (!missing.length)
    return { status: "met" as const, reason: "Все свойства уже есть." };
  if (item.mirrored || item.sanctified || item.doubleCorrupted)
    return blocked("Предмет больше нельзя изменять.");
  if (item.corrupted)
    return unknown(
      "Обычный крафт закрыт. Исход повторного коррапта не подтверждён.",
    );
  const corruption = missing.filter((t) => r.corrupted.has(t.modId));
  if (corruption.length > 1)
    return unknown("Не подтверждена комбинация нескольких свойств коррапта.");
  const additions = missing.filter((t) => !r.corrupted.has(t.modId));
  const required = item.affixes.filter(
    (a) =>
      a.fractured ||
      (seen.has(a.modId) && !missing.some((t) => t.modId === a.modId)),
  );
  const final = {
    ...item,
    hidden: undefined,
    affixes: [...required, ...additions],
  };
  const magic = { ...final, rarity: "Magic" as const };
  const rare =
    item.rarity === "Rare" ||
    additions.some((a) => a.via || r.desecrated.has(a.modId)) ||
    !!combinationIssue(r, magic);
  if (rare && item.rarity !== "Rare") {
    const problem = rareIssue(r, item);
    if (problem) return problem;
  }
  const problem = combinationIssue(r, {
    ...final,
    rarity: rare ? "Rare" : "Magic",
  });
  if (problem) return problem;
  const locked = required.filter((a) => a.fractured);
  const fromLocked = {
    ...final,
    rarity: rare ? ("Rare" as const) : ("Magic" as const),
    affixes: locked,
  };
  for (const a of additions) {
    if (a.via) continue;
    if (!pool(r, fromLocked, [a.modId]).length)
      return blocked("Теги закреплённых свойств исключают этот модификатор.");
  }
  const upgrades = additions.filter(
    (t) => t.via && r.guaranteed.get(t.via)?.upgrade,
  );
  if (upgrades.length > 1 || (upgrades.length && item.rarity === "Rare"))
    return blocked("Повышение с Magic до Rare возможно только один раз.");
  if (
    additions.some((t) => forcedFracture(r, t)) &&
    required.some((a) => a.fractured)
  )
    return blocked("Уже есть закреплённое свойство.");
  const preparation: string[] = [];
  if (item.hidden)
    preparation.push("Раскройте скрытое свойство и выберите вариант.");
  if (additions.length && item.rarity === "Normal")
    preparation.push(
      "Поднимите редкость до Magic с помощью Orb of Transmutation.",
    );
  if (rare && item.rarity !== "Rare")
    preparation.push(
      upgrades.length
        ? "Поднимите редкость до Rare с помощью " +
            r.c.data.base_items[upgrades[0].via!].name +
            "."
        : "Поднимите редкость до Rare с помощью Regal Orb.",
    );
  const withExisting: ItemState = {
    ...item,
    hidden: undefined,
    rarity: rare ? "Rare" : "Magic",
  };
  if (
    additions.some((a) => !a.via && !pool(r, withExisting, [a.modId]).length) ||
    combinationIssue(r, {
      ...withExisting,
      affixes: [...item.affixes, ...additions],
    })
  )
    preparation.push("Освободите место или удалите конфликтующее свойство.");
  if (additions.some((t) => r.desecrated.has(t.modId)))
    preparation.push("Проведите десекрацию и раскройте свойство.");
  if (additions.some((t) => t.via && !r.guaranteed.get(t.via)?.upgrade)) {
    preparation.push("Оставьте заменяемое свойство для расходника.");
  }
  if (corruption.length)
    preparation.push("Завершите остальные изменения до применения Vaal Orb.");
  return preparation.length
    ? { status: "prepare" as const, reason: preparation.join(" "), preparation }
    : { status: "possible" as const, reason: "Свойства совместимы." };
}

export function goalSources(r: Rules) {
  const mods = [...r.normal, ...r.desecrated, ...r.corrupted].map(
    (modId) => ({ modId }) as Target,
  );
  for (const [via, rule] of r.guaranteed)
    for (const modId of rule.mods) mods.push({ modId, via });
  return mods;
}

export function goalOptions(r: Rules, item: ItemState) {
  const issue = stateIssue(r, item);
  if (issue) return issue;
  return goalSources(r)
    .map((t) => ({ ...t, ...checkGoal(r, item, [t]) }))
    .filter((x) => x.status !== "blocked" && x.status !== "unknown");
}
