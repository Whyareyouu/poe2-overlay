import { loosen, type Filter } from "./item";
import { isAffix, overlaps } from "./totals";

const casterWeapons = new Set([
  "weapon.wand",
  "weapon.staff",
  "weapon.sceptre",
]);

const deadStat =
  /\blight radius\b|\bthorns\b|\battribute requirements\b|\bstun threshold\b|^gain # (?:life|mana) per enemy killed$|^# life regeneration per second$|\breduced (?:bleeding|ignite|chill|freeze|shock|poison) duration\b|\bincreased (?:flask|charm) charges gained\b/;

// Relative priorities for a Trade search, not price multipliers. Keep the
// defining properties ahead of even a perfect roll on a secondary affix.
export function priorityFor(filters: Filter[]) {
  const category = filters.find((f) => f.id === "category")?.option;
  const casterWeapon = !!category && casterWeapons.has(category);
  const unique = filters.some(
    (f) => f.id === "rarity" && f.option === "unique",
  );
  const corrupted = filters.some(
    (f) => f.id === "corrupted" && f.option === "true",
  );
  const has = (id: string) => filters.some((f) => f.id === id);
  const dps = !casterWeapon
    ? filters.find((f) => f.id === "dps")?.min
    : undefined;
  // Compare a specialised weapon by its dominant damage type. Never
  // require both that component and the total in the same search.
  const damage =
    dps &&
    (filters.find(
      (f) => (f.id === "pdps" || f.id === "edps") && f.min! >= dps * 0.85,
    )?.id ??
      "dps");
  const weaponCrit =
    !!damage &&
    filters.some(
      (m) => isAffix(m.tag) && m.template === "#% to critical hit chance",
    );
  const defence = has("ar") || has("ev") || has("es");
  const hasPseudoFor = (f: Filter) =>
    !!f.parts && filters.some((p) => p.tag === "pseudo" && overlaps(p, f));

  function relevance(f: Filter) {
    if (f.group === "equipment_filters") {
      if (f.id === damage) return 120;
      if (f.id === "crit" && weaponCrit && (f.min ?? 0) >= 8) return 75;
      if (f.id === "spirit") return category === "weapon.sceptre" ? 100 : 90;
      if (f.id === "block") return 90;
      if (["es", "ar", "ev"].includes(f.id)) {
        if (category === "armour.chest") return 95;
        if (category === "armour.focus" && f.id === "es") return 90;
        if (category === "armour.boots" || category === "armour.gloves")
          return 40;
        return 68;
      }
      return 0;
    }
    if (f.group !== "stat" || !f.id || f.id.includes("|")) return 0;
    if (f.id === "pseudo.pseudo_number_of_uses_remaining") return 100;
    // Let Trade aggregate across bases, runes and affix sources. A rune or
    // implicit alone isn't a reason to require that property on another base.
    if (f.tag === "pseudo") {
      if (!filters.some((m) => isAffix(m.tag) && overlaps(m, f))) return 0;
    } else if (unique && corrupted && f.tag === "implicit") {
      // A corrupted unique's Vaal implicit can dominate its price.
    } else if (
      !isAffix(f.tag) ||
      (!unique && f.tag !== "fractured" && hasPseudoFor(f))
    )
      return 0;
    if (f.tag === "pseudo" && !f.sumIds) {
      if (unique) return 0;
      switch (f.id) {
        case "pseudo.pseudo_increased_movement_speed":
          return category === "armour.boots" ? 120 : 85;
        case "pseudo.pseudo_increased_energy_shield":
          return !defence
            ? category === "accessory.amulet"
              ? 85
              : 75
            : 0;
        case "pseudo.pseudo_total_energy_shield":
          return !defence ? 75 : 0;
        case "pseudo.pseudo_total_life":
          return 75;
        case "pseudo.pseudo_total_chaos_resistance":
          return 70;
        case "pseudo.pseudo_total_elemental_resistance":
          return 65;
        case "pseudo.pseudo_total_mana":
          return casterWeapon ||
            category === "accessory.amulet" ||
            category === "accessory.ring" ||
            category === "armour.focus"
            ? 55
            : 40;
        case "pseudo.pseudo_total_attributes":
          return 45;
        default:
          return 0;
      }
    }
    if (f.id === "sum:flat_attack_damage") return !damage ? 85 : 0;
    if (!f.enabled) return 0;

    const text = f.template ?? "";
    // Never spend a second slot on the ingredients of a displayed total.
    if (
      damage &&
      (/^(adds # to # \w+ damage|#% increased (physical damage|attack speed))$/.test(
        text,
      ) ||
        (weaponCrit && text === "#% to critical hit chance"))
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
    if (deadStat.test(text)) return 5;
    if (text === "bow attacks fire # additional arrows") return 115;
    if (text.startsWith("# to level of all ")) return 110;
    if (text === "#% increased movement speed")
      return category === "armour.boots" ? 120 : 85;
    if (text === "has # charm slot") return (f.min ?? 0) >= 2 ? 105 : 0;
    if (text === "# to spirit" || text === "#% increased spirit")
      return category === "accessory.amulet" || category === "weapon.sceptre"
        ? 100
        : 90;
    if (text === "#% increased maximum energy shield")
      return !defence ? (category === "accessory.amulet" ? 85 : 75) : 0;
    if (text === "# to maximum energy shield") return !defence ? 75 : 0;
    if (text === "# to maximum life") return 75;
    if (text === "#% to chaos resistance") return 70;
    if (
      text === "#% to all elemental resistances" ||
      /^#% to (?:fire|cold|lightning)(?: and (?:fire|cold|lightning|chaos))? resistances?$/.test(
        text,
      )
    )
      return 65;
    if (text === "# to maximum mana")
      return casterWeapon ||
        category === "accessory.amulet" ||
        category === "accessory.ring" ||
        category === "armour.focus"
        ? 55
        : 40;
    if (
      text === "# to all attributes" ||
      /^# to (?:strength|dexterity|intelligence)(?: and (?:strength|dexterity|intelligence))?$/.test(
        text,
      )
    )
      return 45;
    if (
      /^(?:attacks )?gain #% of (?:elemental |physical )?damage as extra \w+ damage(?: with spells)?$/.test(
        text,
      )
    )
      return 90;
    if (
      /^allies in your presence (?:deal #% increased damage|have #% increased (?:attack|cast) speed|gain #% of damage as extra \w+ damage|deal # to # added attack \w+ damage)$/.test(
        text,
      )
    )
      return category === "weapon.sceptre" ? 90 : 75;
    if (
      /^minions (?:deal #% increased damage|have #% increased (?:attack and cast speed|movement speed|critical damage bonus))$/.test(
        text,
      )
    )
      return category === "weapon.sceptre" || category === "armour.helmet"
        ? 85
        : 75;
    if (
      /^#% ((more|increased) spell damage|increased (cast|attack) speed)$/.test(
        text,
      )
    )
      return 80;
    if (
      text === "#% increased elemental damage with attacks" ||
      text === "#% increased damage with bow skills"
    )
      return 80;
    if (/^#% to (?:all )?maximum (?:fire |cold |lightning |chaos )?resistances?$/.test(text))
      return 80;
    if (text === "#% increased maximum life" || text === "#% increased maximum mana")
      return 75;
    if (
      /^#% (?:increased|to) (?:spell )?critical (?:spell )?(?:hit chance|damage bonus)(?: for (?:attacks|spells|attack damage))?$/.test(
        text,
      )
    )
      return 70;
    if (/^adds # to # \w+ damage to attacks$/.test(text))
      return category === "accessory.ring" ||
        category === "armour.gloves" ||
        category === "armour.quiver"
        ? 70
        : 65;
    if (
      /^#% increased (?:fire|cold|lightning|chaos|elemental|global physical|projectile|melee|area|attack) damage$/.test(
        text,
      )
    )
      return casterWeapon ||
        category === "armour.focus" ||
        category === "armour.quiver"
        ? 75
        : 60;
    if (text === "#% increased projectile speed")
      return category === "armour.quiver" || category === "weapon.bow"
        ? 70
        : 50;
    if (text === "#% increased rarity of items found")
      return category === "accessory.ring" ||
        category === "accessory.amulet" ||
        category === "armour.helmet" ||
        category === "armour.boots" ||
        category === "armour.gloves"
        ? 65
        : 55;
    if (text === "#% increased mana regeneration rate") return 60;
    if (
      text === "#% faster start of energy shield recharge" ||
      text === "#% increased energy shield recharge rate"
    )
      return 55;
    if (text.startsWith("# to level of ")) return 50;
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
    const fracturedBonus = !unique && f.tag === "fractured" ? 25 : 0;
    // On a named unique the variable rolls distinguish copies of the item.
    const roll = f.roll == null ? 0 : (unique ? 100 : 0) + f.roll / 20;
    return base + bonus + fracturedBonus + roll;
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

const MARKET_POOL = 20_000;
const ENOUGH_LISTINGS = 5;

// Rough per-filter hit probability on a rolled Rare, used to avoid sending
// over-constrained queries that are statistically guaranteed to return 0 hits.
export function estimateFilterChance(f: Filter): number {
  if (f.group === "equipment_filters") return 0.3;
  if (f.id === "pseudo.pseudo_total_elemental_resistance") {
    const v = f.min ?? 0;
    return v <= 30 ? 0.5 : v <= 60 ? 0.28 : v <= 90 ? 0.1 : 0.03;
  }
  if (f.id === "pseudo.pseudo_total_life" || f.id === "pseudo.pseudo_total_mana") {
    return 0.26;
  }
  if (f.tag === "fractured") return 0.05;
  if (f.tag === "desecrated") return 0.08;
  const tier = Math.min(
    ...(f.tiers ?? []).map((t) => Number(t.slice(1)) || Infinity),
  );
  if (Number.isFinite(tier)) {
    if (tier === 1) return 0.06;
    if (tier === 2) return 0.14;
    if (tier === 3) return 0.2;
    return 0.26;
  }
  const text = f.template ?? "";
  if (
    text.startsWith("# to level of all ") ||
    text === "bow attacks fire # additional arrows" ||
    text === "# to spirit"
  ) {
    return 0.06;
  }
  return 0.22;
}

export function isRareCombination(selected: Filter[]): boolean {
  if (selected.length <= 2) return false;
  let combined = 1;
  for (const f of selected) combined *= estimateFilterChance(f);
  return MARKET_POOL * combined < ENOUGH_LISTINGS;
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
  // Probabilistic pre-filtering: if the selected combination is so rare that
  // Trade would almost certainly return 0 listings, drop the weakest non-core
  // stat filter before spending a search request.
  while (selected.length > 2 && isRareCombination(selected)) {
    const dropIdx = [...selected]
      .reverse()
      .findIndex((f) => f.group !== "equipment_filters");
    if (dropIdx < 0) break;
    selected.splice(selected.length - 1 - dropIdx, 1);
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

// Soft relaxation: widen active numeric bounds by 10% while keeping every
// defining characteristic intact before dropping any modifier.
export function loosenActive(filters: Filter[], original: Filter[]) {
  const broadened = loosen(original, true);
  let changed = false;
  const next = filters.map((f, i) => {
    if (!f.enabled) return { ...f };
    const b = broadened[i];
    if (b && (b.min !== f.min || b.max !== f.max)) {
      changed = true;
      return { ...f, min: b.min, max: b.max };
    }
    return { ...f };
  });
  return changed ? next : undefined;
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
