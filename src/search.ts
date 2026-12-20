import { loosen, type Filter } from "./item";
import { isAffix, overlaps } from "./totals";

// Relative priorities for a Trade search, not price multipliers. Keep the
// defining properties ahead of even a perfect roll on a secondary affix.
function priorityFor(filters: Filter[]) {
  const category = filters.find((f) => f.id === "category")?.option;
  const unique = filters.some(
    (f) => f.id === "rarity" && f.option === "unique",
  );
  const has = (id: string) => filters.some((f) => f.id === id);
  const dps = filters.find((f) => f.id === "dps")?.min;
  // Compare a specialised weapon by its dominant damage type. Never
  // require both that component and the total in the same search.
  const damage =
    dps &&
    (filters.find(
      (f) => (f.id === "pdps" || f.id === "edps") && f.min! >= dps * 0.85,
    )?.id ??
      "dps");
  const defence = has("ar") || has("ev") || has("es");

  function relevance(f: Filter) {
    if (f.group === "equipment_filters") {
      if (f.id === damage) return 120;
      if (f.id === "spirit" || f.id === "block") return 90;
      if (["es", "ar", "ev"].includes(f.id)) {
        if (category === "armour.chest") return 95;
        if (category === "armour.boots" || category === "armour.gloves")
          return 40;
        return 68;
      }
      return 0;
    }
    if (f.group !== "stat" || !f.id || f.id.includes("|")) return 0;
    // Let Trade aggregate across bases, runes and affix sources. A rune or
    // implicit alone isn't a reason to require that property on another base.
    if (f.tag === "pseudo") {
      if (!filters.some((m) => isAffix(m.tag) && overlaps(m, f))) return 0;
    } else if (!isAffix(f.tag) || (!unique && f.parts)) return 0;
    if (f.tag === "pseudo" && !f.sumIds) {
      if (unique) return 0;
      switch (f.id) {
        case "pseudo.pseudo_increased_movement_speed":
          return category === "armour.boots" ? 120 : 85;
        case "pseudo.pseudo_total_life":
          return 75;
        case "pseudo.pseudo_total_chaos_resistance":
          return 70;
        case "pseudo.pseudo_total_elemental_resistance":
          return 65;
        case "pseudo.pseudo_total_attributes":
          return 45;
        case "pseudo.pseudo_total_mana":
          return 40;
        default:
          return 0;
      }
    }
    if (!f.enabled) return 0;

    const text = f.template ?? "";
    // Never spend a second slot on the ingredients of a displayed total.
    if (
      damage &&
      /^(adds # to # \w+ damage|#% increased (physical damage|attack speed))$/.test(
        text,
      )
    )
      return 0;
    if (
      defence &&
      /^(# to |#% increased )(armour|evasion|maximum energy shield|energy shield)(, evasion)?( and (evasion|energy shield))?( rating)?$/.test(
        text,
      )
    )
      return 0;
    if (has("spirit") && /(?:to|increased) spirit$/.test(text)) return 0;
    if (has("block") && /(?:to|increased) block chance$/.test(text)) return 0;
    if (
      text.startsWith("# to level of all ") ||
      text === "bow attacks fire # additional arrows"
    )
      return 110;
    if (text === "# to spirit") return 90;
    if (
      /^#% ((more|increased) spell damage|increased (cast|attack) speed)$/.test(
        text,
      )
    )
      return 80;
    if (
      /^#% (increased|to) (spell )?critical (hit chance|damage bonus)|^adds # to # \w+ damage to attacks$/.test(
        text,
      )
    )
      return 65;
    if (text === "#% increased rarity of items found") return 55;
    return 25;
  }

  return (f: Filter) => {
    if (!f.min || f.min <= 0) return 0;
    const base = relevance(f);
    if (!base) return 0;
    const tier = Math.min(
      ...(f.tiers ?? []).map((t) => Number(t.slice(1)) || Infinity),
    );
    const bonus = Number.isFinite(tier) ? Math.max(-18, (4 - tier) * 6) : 0;
    // On a named unique the variable rolls distinguish copies of the item.
    const roll = f.roll == null ? 0 : (unique ? 100 : 0) + f.roll / 20;
    return base + bonus + roll;
  };
}

function ranked(filters: Filter[]) {
  const priority = priorityFor(filters);
  return filters
    .map((filter) => ({ filter, score: priority(filter) }))
    .filter(({ score }) => score > 0)
    .sort(
      (a, b) =>
        b.score - a.score ||
        b.filter.min! - a.filter.min! ||
        a.filter.id.localeCompare(b.filter.id),
    );
}

export function similar(filters: Filter[], broad = true) {
  const selected: Filter[] = [];
  const category = filters.find((f) => f.id === "category");
  for (const { filter, score } of ranked(filters)) {
    // On a well-rolled rare, a fourth strong property can separate a
    // valuable combination from common three-stat listings.
    if (selected.length === 3 && (!category || score < 70)) break;
    if (selected.some((f) => overlaps(f, filter))) continue;
    selected.push(filter);
    if (selected.length === 4) break;
  }
  // One common stat alone is not enough to compare unrelated bases.
  const byClass = selected.length >= 2 && !!category;
  const normal = filters.some(
    (r) => r.id === "rarity" && r.option === "normal",
  );
  const rows = loosen(filters, broad);
  rows.forEach((f, i) => {
    if (f.id === "category") f.enabled = byClass;
    if (f.id === "type") f.enabled = !byClass;
    if (f.group === "stat" || f.group === "equipment_filters")
      f.enabled =
        f.id === "rune_sockets" ? normal : selected.includes(filters[i]);
  });
  return rows;
}

// Only called on automatic searches. Never discard the last characteristic
// of a rare. A named unique can still be priced by its exact identity.
export function wider(filters: Filter[]) {
  const active = ranked(filters).filter(({ filter }) => filter.enabled);
  if (!active.length) return;
  if (
    active.length === 1 &&
    !filters.some((f) => f.id === "name" && f.enabled)
  ) {
    if (!filters.some((f) => f.id === "category" && !f.enabled)) return;
    return filters.map((f) =>
      f.id === "category" || f.id === "type"
        ? { ...f, enabled: f.id === "category" }
        : f,
    );
  }
  const drop = active.at(-1)!.filter;
  return filters.map((f) => (f === drop ? { ...f, enabled: false } : f));
}
