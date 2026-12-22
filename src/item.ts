import {
  PoE2ItemParser,
  type Item,
  type ItemDamageRange,
} from "poe-item-parser";
import bases from "../data/bases.json" with { type: "json" };
import stats from "../data/trade-stats.json" with { type: "json" };
import { isAffix, modCounts, partsFor, totals } from "./totals.ts";
import {
  plainText,
  textKey as key,
  statNumber as num,
  rollRange,
} from "./item-text.mts";
import type { TradeStatus } from "./model.ts";
export { plainText };
export type Filter = {
  label: string;
  id: string;
  group: string;
  enabled: boolean;
  min?: number;
  max?: number;
  option?: string;
  roll?: number;
  tag?: string;
  alternatives?: string[];
  parts?: string[];
  tiers?: string[];
  detail?: string;
  variant?: string;
  sumIds?: string[];
  weightedSum?: boolean;
  affixKey?: string;
  template?: string;
};
export type Parsed = {
  name: string;
  base: string;
  rarity: string;
  count: number;
  filters: Filter[];
  identified: boolean;
  corrupted: boolean;
};
// Specific Trade categories only. A generic weapon/armour category would
// compare different equipment slots when the base is relaxed.
const categories = new Map(
  Object.entries({
    "Body Armours": "armour.chest",
    Boots: "armour.boots",
    Gloves: "armour.gloves",
    Helmets: "armour.helmet",
    Shields: "armour.shield",
    Bucklers: "armour.buckler",
    Foci: "armour.focus",
    Quivers: "armour.quiver",
    Rings: "accessory.ring",
    Amulets: "accessory.amulet",
    Belts: "accessory.belt",
    Bows: "weapon.bow",
    Crossbows: "weapon.crossbow",
    Wands: "weapon.wand",
    Sceptres: "weapon.sceptre",
    Staves: "weapon.staff",
    Quarterstaves: "weapon.warstaff",
    Spears: "weapon.spear",
    Talismans: "weapon.talisman",
    "One Hand Maces": "weapon.onemace",
    "Two Hand Maces": "weapon.twomace",
    "One Hand Axes": "weapon.oneaxe",
    "Two Hand Axes": "weapon.twoaxe",
    "One Hand Swords": "weapon.onesword",
    "Two Hand Swords": "weapon.twosword",
    Daggers: "weapon.dagger",
    Claws: "weapon.claw",
    Flails: "weapon.flail",
    Traps: "weapon.trap",
  }),
);
const byText = new Map<string, string[]>();
const variants = new Map<string, string>();
// Some Trade templates mix rolls with fixed conditions, e.g. per 10 vs 20 Dexterity.
const conditional = new Map<string, string[]>();
const slot = new RegExp(num.source + "|#", "g");
const multiline = new Map<string, number>();
for (const stat of stats) {
  const prefix = stat.id.split(".")[0] + "|";
  const template = key(stat.text);
  const k = prefix + template;
  if (stat.text.includes("\n")) {
    const lines = stat.text.split("\n");
    const first = prefix + key(lines[0]).replace(num, "#");
    multiline.set(first, Math.max(lines.length, multiline.get(first) ?? 0));
  }
  if (!byText.has(k) && template.includes("#") && /\d/.test(template)) {
    const shape = prefix + template.replace(num, "#");
    const candidates = conditional.get(shape) ?? [];
    candidates.push(template);
    conditional.set(shape, candidates);
  }
  const ids = byText.get(k) ?? [];
  if (!ids.includes(stat.id)) ids.push(stat.id);
  byText.set(k, ids);
  // Option IDs (e.g. skills) are choices, not additive rolls.
  if (
    stat.id.startsWith("explicit.") &&
    ids.length > 1 &&
    ids.every((id) => !id.includes("|")) &&
    stat.text.split("#").length === 2
  )
    variants.set(template, stat.text);
}
export type ModifierContext = {
  armour?: boolean;
  shield?: boolean;
  attackWeapon?: boolean;
  jewel?: boolean;
  flask?: boolean;
  charm?: boolean;
};

const armourClasses = new Set([
  "Body Armours",
  "Boots",
  "Gloves",
  "Helmets",
  "Shields",
  "Bucklers",
  "Foci",
]);
const shieldClasses = new Set(["Shields", "Bucklers"]);
const attackWeaponClasses = new Set([
  "Bows",
  "Crossbows",
  "Quarterstaves",
  "Spears",
  "Talismans",
  "One Hand Maces",
  "Two Hand Maces",
  "One Hand Axes",
  "Two Hand Axes",
  "One Hand Swords",
  "Two Hand Swords",
  "Daggers",
  "Claws",
  "Flails",
  "Traps",
]);
const armourLocalTemplates = new Set([
  "#% increased armour",
  "# to armour",
  "#% increased evasion rating",
  "# to evasion rating",
  "# to maximum energy shield",
]);
const shieldLocalTemplates = new Set(["#% increased block chance"]);
const weaponLocalTemplates = new Set([
  "#% increased attack speed",
  "# to accuracy rating",
  "culling strike",
]);

function lookupStat(prefix: string, template: string, ctx?: ModifierContext) {
  if (ctx) {
    if (
      (ctx.armour && armourLocalTemplates.has(template)) ||
      (ctx.shield && shieldLocalTemplates.has(template)) ||
      (ctx.attackWeapon && weaponLocalTemplates.has(template))
    ) {
      const local = byText.get(prefix + template + " (local)");
      if (local) return local;
    }
    if (ctx.jewel) {
      const jewel = byText.get(prefix + template + " (jewel)");
      if (jewel) return jewel;
    }
    if (ctx.flask) {
      const flask = byText.get(prefix + template + " (flask)");
      if (flask) return flask;
    }
    if (ctx.charm) {
      const charm = byText.get(prefix + template + " (charm)");
      if (charm) return charm;
    }
  }
  return (
    byText.get(prefix + template) ?? byText.get(prefix + template + " (global)")
  );
}

function matchStat(label: string, tag: string, ctx?: ModifierContext) {
  const prefix = tag + "|";
  const exact = lookupStat(prefix, label, ctx);
  if (exact) return { ids: exact, template: label, nums: [] };
  const numbers = label.match(num) ?? [];
  const template = label.replace(num, "#");
  // In "-# seconds" the minus belongs to the template, not the roll.
  if (/^-\d/.test(label)) {
    const ids = lookupStat(prefix, "-" + template, ctx);
    if (ids)
      return {
        ids,
        template: "-" + template,
        nums: numbers.map((n, i) => (i === 0 ? -Number(n) : Number(n))),
      };
  }
  for (const candidate of conditional.get(prefix + template) ?? []) {
    const slots = candidate.match(slot)!;
    if (slots.every((s, i) => s === "#" || s === numbers[i]))
      return {
        ids: lookupStat(prefix, candidate, ctx),
        template: candidate,
        nums: numbers.filter((_, i) => slots[i] === "#").map(Number),
      };
  }
  return {
    ids: lookupStat(prefix, template, ctx),
    template,
    nums: numbers.map(Number),
  };
}
const unscalable = / — Unscalable Value$/gim;
export function withoutSource(line: string) {
  return line
    .replace(unscalable, "")
    .replace(
      /(?: \((?:implicit|rune|enchant|desecrated|fractured|crafted|augmented)\))+$/i,
      "",
    );
}
export function modifier(
  line: string,
  tag: string,
  ctx?: ModifierContext,
): Filter {
  const range = line.match(
    /([+-]?\d+(?:\.\d+)?)\(([+-]?\d+(?:\.\d+)?)-([+-]?\d+(?:\.\d+)?)\)/,
  );
  // Advanced copy shows the original value after a corrupted roll and
  // "(...)" after an option. Neither is a second searchable value.
  const stripped = line
    .replace(rollRange, "")
    .replace(/(?<=\d)\([+-]?\d+(?:\.\d+)?\)|\((?:\.\.\.|…)\)/g, "")
    .replace(unscalable, "")
    .trim();
  const label = withoutSource(stripped)
    .replace(
      /^Bow Attacks fire an additional Arrow$/i,
      "Bow Attacks fire 1 additional Arrows",
    )
    .replace(/^Has (\d+) Charm Slots$/i, "Has $1 Charm Slot");
  const normalized = key(label);
  const direct = matchStat(normalized, tag, ctx);
  // Trade has its own reduced/loss stats as well as inverted gain stats.
  const neg = !direct.ids && /^lose |\breduced /.test(normalized);
  const { ids, template, nums } = neg
    ? matchStat(
        normalized
          .replace(/^lose /, "gain ")
          .replace(/\breduced /, "increased "),
        tag,
        ctx,
      )
    : direct;
  const value = nums.length
    ? (nums.reduce((a, b) => a + b, 0) / nums.length) * (neg ? -1 : 1)
    : undefined;
  let roll: number | undefined;
  if (
    range &&
    +range[3] > +range[2] &&
    +range[1] >= +range[2] &&
    +range[1] <= +range[3]
  )
    roll = Math.round(
      (100 * (+range[1] - +range[2])) / (+range[3] - +range[2]),
    );
  const variant =
    value != null && ids?.length ? variants.get(template) : undefined;
  // Match the entire stat, including units and conditions. Source prefixes
  // differ between Trade IDs even when the rolls contribute to one stat.
  const affixKey =
    isAffix(tag) &&
    nums.length === 1 &&
    !/\d|\breduced |^lose |^-#/.test(template) &&
    (ids || byText.has("explicit|" + template)) &&
    !ids?.some((id) => id.includes("|")) &&
    !/\b(more|less)\b/i.test(template)
      ? "affix:" + template
      : undefined;
  return {
    label: stripped,
    detail: stripped !== line ? line : undefined,
    id: ids?.[0] ?? "",
    alternatives: ids,
    group: "stat",
    tag,
    template,
    affixKey,
    variant,
    parts: partsFor(template) ?? (variant ? [variant] : undefined),
    min: value,
    roll,
    enabled: !!ids && ids.length === 1 && !variant,
  };
}

function readModifier(
  lines: string[],
  i: number,
  tag: string,
  unique: boolean,
  ctx?: ModifierContext,
) {
  const line = lines[i];
  const f = modifier(line, tag, ctx);
  // A single Trade option can span several clipboard lines. Only consume
  // a continuation on a full catalogue match within this modifier.
  if (unique) {
    const first = tag + "|" + key(withoutSource(f.label)).replace(num, "#");
    const count = multiline.get(first) ?? 1;
    for (let n = Math.min(count, lines.length - i); n > 1; n--) {
      const part = lines.slice(i, i + n);
      if (part.some((s) => !s || s.startsWith("{") || s.startsWith("---")))
        continue;
      const combined = modifier(part.join("\n"), tag, ctx);
      if (combined.id) return { filter: combined, sourceLines: part };
    }
  }
  return { filter: f, sourceLines: [line] };
}

export type ModifierBlock = {
  header?: string;
  tag: string;
  flags?: {
    crafted?: boolean;
    fractured?: boolean;
    desecrated?: boolean;
    implicit?: boolean;
    rune?: boolean;
    enchant?: boolean;
  };
  side?: "prefix" | "suffix";
  tier?: number;
  lines: string[];
};

function modHeader(line: string) {
  const tags = [
    ...line.matchAll(
      /\b(Implicit|Rune|Augment|Enchant|Crafted|Desecrated|Fractured)\b/gi,
    ),
  ].map((m) => {
    const k = m[1].toLowerCase();
    return k === "augment" ? "rune" : k;
  });
  const tag = tags[0] ?? "explicit";
  const flags = {
    crafted: tags.includes("crafted") || undefined,
    fractured: tags.includes("fractured") || undefined,
    desecrated: tags.includes("desecrated") || undefined,
    implicit: tags.includes("implicit") || undefined,
    rune: tags.includes("rune") || undefined,
    enchant: tags.includes("enchant") || undefined,
  };
  const side = line.match(/\b(Prefix|Suffix) Modifier/i)?.[1][0].toUpperCase();
  const tier = line.match(/\bTier:\s*(\d+)/i)?.[1] ?? "";
  return { tag, flags, tiers: side ? [side + tier] : undefined };
}

export function mergeAffixes(mods: Filter[]): Filter[] {
  const groups = new Map<string | Filter, Filter[]>();
  for (const f of mods) {
    const key = f.affixKey ?? f;
    const group = groups.get(key);
    if (group) group.push(f);
    else groups.set(key, [f]);
  }
  return [...groups.values()].map((sources) => {
    const first = sources[0];
    if (sources.length === 1) return first;
    const min = Number(sources.reduce((sum, f) => sum + f.min!, 0).toFixed(3));
    const ids = [...new Set(sources.flatMap((f) => f.alternatives ?? []))];
    const mixed = sources.some((f) => f.tag !== first.tag);
    const base = sources.find((f) => f.id) ?? first;
    let label = withoutSource(first.label);
    if (min >= 0)
      label = label
        .replace(/^Lose /i, "Gain ")
        .replace(/\breduced /i, "increased ");
    const amount = /\breduced\b|^Lose /i.test(label) ? -min : min;
    return {
      ...base,
      min,
      label: label.replace(
        num,
        (n) => (n.startsWith("+") && amount >= 0 ? "+" : "") + amount,
      ),
      tiers: sources.flatMap((f) => f.tiers ?? []),
      detail: sources
        .map((f) => [...(f.tiers ?? []), f.detail ?? f.label].join(" · "))
        .join("\n"),
      roll: undefined,
      sumIds: mixed && ids.length ? ids : undefined,
    };
  });
}
const mean = (ranges?: ItemDamageRange[]) =>
  ranges?.reduce(
    (s, r) => s + (r.min + (Number.isFinite(r.max) ? r.max! : r.min)) / 2,
    0,
  ) ?? 0;
export function chaosDamage(input: string) {
  const chaos = input.match(/^Chaos Damage: (\d+)-(\d+)/m);
  return chaos ? { min: +chaos[1], max: +chaos[2] } : undefined;
}
export function weaponDps(
  input: string,
  item: Item = new PoE2ItemParser(input).getItem(),
) {
  return damageDps(item, chaosDamage(input));
}
export function damageDps(
  item: Pick<
    Item,
    | "attacksPerSecond"
    | "physicalDamage"
    | "elementalDamage"
    | "fireDamage"
    | "coldDamage"
    | "lightningDamage"
  >,
  chaos?: ItemDamageRange,
) {
  const aps = item.attacksPerSecond ?? 0;
  const phys = mean(item.physicalDamage) * aps;
  const ele =
    (item.elementalDamage
      ? mean(item.elementalDamage)
      : mean(item.fireDamage) +
        mean(item.coldDamage) +
        mean(item.lightningDamage)) * aps;
  const total = phys + ele + (chaos ? mean([chaos]) * aps : 0);
  return {
    dps: Math.floor(total),
    pdps: Math.floor(phys),
    edps: Math.floor(ele),
  };
}
export function parse(text: string): Parsed {
  return parseDescription(text).parsed;
}

export function parseDescription(text: string) {
  const blocks: ModifierBlock[] = [];
  const input = plainText(text);
  const item = new PoE2ItemParser(input).getItem();
  const rarity = item.itemRarity ?? "";
  const names = item.itemName.lines.map((s) => s.trim()).filter(Boolean);
  if (!rarity || !names.length || !input.includes("--------"))
    throw Error("Не удалось разобрать описание предмета");
  const name = names[0],
    rawBase = names.at(-1)!;
  let base = rawBase;
  if (rarity === "Magic")
    base =
      bases.find((b) => (" " + rawBase + " ").includes(" " + b + " ")) ??
      rawBase;
  if (rarity === "Normal" && rawBase.startsWith("Superior ")) {
    const plain = rawBase.slice("Superior ".length);
    if (bases.includes(plain)) base = plain;
  }
  const uncut = /^Uncut (Skill|Spirit|Support) Gem$/.test(base);
  const gemLevel =
    uncut || rarity === "Gem"
      ? Number(input.split("--------")[1]?.match(/^Level: (\d+)/m)?.[1])
      : undefined;
  const count = Number(
    input.match(/^Stack Size: ([\d,]+)/m)?.[1]?.replaceAll(",", "") ?? 1,
  );
  const filters: Filter[] = [];
  function field(
    group: string,
    id: string,
    label: string,
    v?: number,
    enabled = false,
    upper = false,
  ) {
    if (v !== undefined && Number.isFinite(v))
      filters.push({
        group,
        id,
        label: label + " · " + v,
        enabled,
        ...(upper ? { max: v } : { min: v }),
      });
  }
  function option(
    group: string,
    id: string,
    label: string,
    value: string,
    enabled = true,
  ) {
    filters.push({ group, id, label, enabled, option: value });
  }
  if (rarity === "Unique" && names.length > 1)
    option("identity", "name", name, name);
  option("identity", "type", base, base);
  const category = categories.get(item.itemClass?.trim() ?? "");
  if (category && rarity === "Rare" && item.identified)
    option(
      "type_filters",
      "category",
      "Класс · " + item.itemClass,
      category,
      false,
    );
  if (["Normal", "Magic", "Rare", "Unique"].includes(rarity))
    option("type_filters", "rarity", rarity, rarity.toLowerCase());
  field(
    "type_filters",
    "ilvl",
    "Item Level",
    item.itemLevel,
    rarity === "Normal",
  );
  field("type_filters", "quality", "Quality", item.quality, rarity === "Gem");
  if (gemLevel) {
    filters.push({
      group: "misc_filters",
      id: "gem_level",
      label: "Gem Level · " + gemLevel,
      min: gemLevel,
      max: gemLevel,
      enabled: true,
    });
  }
  field(
    "req_filters",
    "lvl",
    "Requires Level",
    (gemLevel ? undefined : item.requirements?.level) ??
      Number(input.match(/Requires:?.*?Level (\d+)/)?.[1]),
    false,
    true,
  );
  for (const [id, n] of [
    ["str", item.requirements?.strength],
    ["dex", item.requirements?.dexterity],
    ["int", item.requirements?.intelligence],
  ] as const)
    field("req_filters", id, id.toUpperCase(), n, false, true);
  field(
    "map_filters",
    "map_tier",
    "Waystone Tier",
    Number(input.match(/(?:Waystone|Map) Tier: (\d+)/)?.[1]),
    true,
  );
  const tabletUses = Number(input.match(/^Uses Remaining: (\d+)/m)?.[1]);
  if (Number.isFinite(tabletUses) && tabletUses > 0) {
    filters.push({
      group: "stat",
      tag: "pseudo",
      id: "pseudo.pseudo_number_of_uses_remaining",
      label: `Uses Remaining · ${tabletUses}`,
      min: tabletUses,
      enabled: true,
    });
  }
  const eq = "equipment_filters";
  if (item.sockets && rarity === "Gem")
    field("misc_filters", "gem_sockets", "Gem Sockets", item.sockets, true);
  else if (item.sockets)
    field(eq, "rune_sockets", "Rune Sockets", item.sockets, true);
  const { dps, pdps, edps } = weaponDps(input, item);
  if (dps) field(eq, "dps", "Total DPS", dps, true);
  if (pdps) field(eq, "pdps", "Physical DPS", pdps);
  if (edps) field(eq, "edps", "Elemental DPS", edps);
  field(eq, "aps", "Attacks per Second", item.attacksPerSecond);
  field(
    eq,
    "crit",
    "Critical Hit Chance",
    Number(input.match(/Critical Hit Chance: ([\d.]+)/)?.[1]),
  );
  for (const [id, label, v] of [
    ["ar", "Armour", item.stats.armour],
    ["es", "Energy Shield", item.stats.energyShield],
    ["ev", "Evasion", item.stats.evasionRating],
    ["spirit", "Spirit", item.stats.spirit],
    [
      "block",
      "Block",
      item.blockChance ?? Number(input.match(/^Block Chance: (\d+)%/m)?.[1]),
    ],
  ] as const)
    field(eq, id, label, v, true);
  let hasFracturedMod = false;
  if (item.identified && rarity !== "Gem" && !uncut) {
    const itemClass = item.itemClass?.trim() ?? "";
    const modCtx: ModifierContext = {
      armour:
        armourClasses.has(itemClass) ||
        item.stats.armour != null ||
        item.stats.evasionRating != null ||
        item.stats.energyShield != null,
      shield:
        shieldClasses.has(itemClass) ||
        item.blockChance != null ||
        /^Block Chance: \d+%/m.test(input),
      attackWeapon:
        attackWeaponClasses.has(itemClass) || item.attacksPerSecond != null,
      jewel: itemClass === "Jewels",
      flask: /Flasks$/i.test(itemClass),
      charm: itemClass === "Charms",
    };
    const known = new Set(item.affixes);
    let header: ReturnType<typeof modHeader> | undefined;
    let block: ModifierBlock | undefined;
    const mods: Filter[] = [];
    const lines = input.split("\n").map((line) => line.trim());
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i];
      if (line.startsWith("---")) {
        header = undefined;
        block = undefined;
      }
      if (line.startsWith("{") && line.endsWith("}")) {
        header = modHeader(line);
        const tier = header.tiers?.[0];
        block = {
          header: line,
          tag: header.tag,
          flags: { ...header.flags },
          side: tier ? (tier.startsWith("P") ? "prefix" : "suffix") : undefined,
          tier: tier && tier.length > 1 ? Number(tier.slice(1)) : undefined,
          lines: [],
        };
        blocks.push(block);
        continue;
      }
      if (
        !line ||
        line.startsWith("(") ||
        /^(-{3}|Note:|Item |Rarity:|Stack Size:|Corrupted$|Twice Corrupted$|Mirrored$|Sanctified$|Fractured Item$|Uses Remaining:|Quality(?:\s*\([^)]+\))?:|Requirements:|Sockets:|Waystone Tier:)/.test(
          line,
        )
      )
        continue;
      const suffixTags = [
        ...line.matchAll(
          / \((implicit|rune|enchant|desecrated|crafted|fractured)\)/gi,
        ),
      ].map((m) => m[1].toLowerCase());
      const tag =
        suffixTags.at(-1) ??
        (line.startsWith("Grants Skill: Level ")
          ? "skill"
          : (header?.tag ?? "explicit"));
      if (names.includes(line)) continue;
      if (tag === "fractured" || suffixTags.includes("fractured"))
        hasFracturedMod = true;
      const lineFlags = {
        crafted:
          suffixTags.includes("crafted") || header?.flags?.crafted || undefined,
        fractured:
          suffixTags.includes("fractured") ||
          header?.flags?.fractured ||
          undefined,
        desecrated:
          suffixTags.includes("desecrated") ||
          header?.flags?.desecrated ||
          undefined,
        implicit:
          suffixTags.includes("implicit") ||
          header?.flags?.implicit ||
          undefined,
        rune: suffixTags.includes("rune") || header?.flags?.rune || undefined,
        enchant:
          suffixTags.includes("enchant") || header?.flags?.enchant || undefined,
      };
      const { filter: f, sourceLines } = readModifier(
        lines,
        i,
        tag,
        rarity === "Unique",
        modCtx,
      );
      i += sourceLines.length - 1;
      f.tiers = header?.tiers?.slice();
      // Trade may merge identical lines. Keep their physical origin for crafting.
      if (block) {
        block.lines.push(...sourceLines);
        block.flags = {
          crafted: block.flags?.crafted || lineFlags.crafted,
          fractured: block.flags?.fractured || lineFlags.fractured,
          desecrated: block.flags?.desecrated || lineFlags.desecrated,
          implicit: block.flags?.implicit || lineFlags.implicit,
          rune: block.flags?.rune || lineFlags.rune,
          enchant: block.flags?.enchant || lineFlags.enchant,
        };
        if (block.tag === "explicit" && tag !== "skill") block.tag = tag;
      } else if (
        f.id ||
        tag !== "explicit" ||
        (known.has(line) && line !== "Sanctified")
      ) {
        blocks.push({ tag, flags: lineFlags, lines: sourceLines });
      }
      if (
        f.id ||
        header?.tiers ||
        tag !== "explicit" ||
        (known.has(line) &&
          /\d/.test(line) &&
          !line.includes(":") &&
          rarity !== "Currency")
      )
        mods.push(f);
    }
    filters.push(
      ...mergeAffixes(mods),
      ...totals(mods, { localEs: item.stats.energyShield != null }),
      ...modCounts(mods, rarity, input),
    );
  }
  if (["Rare", "Magic", "Unique", "Normal", "Gem"].includes(rarity) && !uncut)
    option(
      "misc_filters",
      "corrupted",
      item.corrupted ? "Corrupted" : "Not Corrupted",
      String(!!item.corrupted),
    );
  if (/^Fractured Item$/m.test(input) || hasFracturedMod)
    option("misc_filters", "fractured_item", "Fractured", "true");
  if (/^Sanctified$/m.test(input))
    option("misc_filters", "sanctified", "Sanctified", "true");
  if (!item.identified)
    option("misc_filters", "identified", "Unidentified", "false");
  if (item.mirrored) option("misc_filters", "mirrored", "Mirrored", "true");
  const parsed: Parsed = {
    name,
    base,
    rarity,
    count,
    filters,
    identified: !!item.identified,
    corrupted: !!item.corrupted,
  };
  return { parsed, item, blocks };
}
export function loosen(filters: Filter[], broad: boolean) {
  return filters.map((f) => {
    if (
      !broad ||
      f.option ||
      f.id === "ilvl" ||
      f.id === "gem_level" ||
      f.id === "gem_sockets" ||
      f.template === "has # charm slot" ||
      /\bto Level of |^Bow Attacks fire |\bto (?:all )?maximum (?:fire |cold |lightning |chaos )?resistances?\b/i.test(
        f.label,
      ) ||
      f.id === "rune_sockets" ||
      f.id === "map_tier" ||
      f.id.startsWith("pseudo.pseudo_number_of_")
    )
      return { ...f };
    const shift = (n: number, s: number) =>
      Number((n + s * Math.abs(n) * 0.1).toFixed(2));
    return {
      ...f,
      min: f.min === undefined ? undefined : shift(f.min, -1),
      max: f.max === undefined ? undefined : shift(f.max, 1),
    };
  });
}
export function tradeQuery(
  filters: Filter[],
  status: TradeStatus = "available",
) {
  const grouped: Record<string, { filters: Record<string, unknown> }> = {};
  const mods: object[] = [];
  const groups: object[] = [{ type: "and", filters: mods }];
  const query: Record<string, unknown> = {
    status: { option: status },
    filters: grouped,
    stats: groups,
  };
  for (const f of filters) {
    if (!f.enabled || !f.id) continue;
    if (f.group === "identity") {
      query[f.id] = f.option;
      continue;
    }
    if (f.min !== undefined && f.max !== undefined && f.min > f.max)
      throw Error("Минимум больше максимума");
    const value =
      f.option !== undefined
        ? { option: f.option }
        : { min: f.min, max: f.max };
    const aliases = f.sumIds ?? (f.variant ? f.alternatives : undefined);
    if (aliases?.length) {
      // Multi-source sums and combined flat attack stats use Trade's native
      // weighted sum so the server filters the real total instead of guessing.
      const sources = new Set(aliases.map((id) => id.split(".")[0])).size;
      if ((f.weightedSum || sources > 1) && (f.min != null || f.max != null)) {
        groups.push({
          type: "weight",
          value: { min: f.min, max: f.max },
          filters: aliases.map((id) => ({
            id,
            value: { weight: 1 },
            disabled: false,
          })),
        });
      } else {
        groups.push({
          type: "count",
          value: { min: 1 },
          filters: aliases.map((id) => ({ id, value, disabled: false })),
        });
      }
    } else if (f.group === "stat")
      mods.push({ id: f.id, value, disabled: false });
    else (grouped[f.group] ??= { filters: {} }).filters[f.id] = value;
  }
  grouped.trade_filters = {
    filters: {
      collapse: { option: "true" },
      sale_type: { option: "priced" },
    },
  };
  return { query, sort: { price: "asc" } };
}
export function tradeURL(
  filters: Filter[],
  league: string,
  id?: string,
  status: TradeStatus = "available",
) {
  return (
    "https://www.pathofexile.com/trade2/search/poe2/" +
    encodeURIComponent(league) +
    (id
      ? "/" + encodeURIComponent(id)
      : "?q=" + encodeURIComponent(JSON.stringify(tradeQuery(filters, status))))
  );
}
