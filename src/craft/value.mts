import { plainText } from "../item-text.mts";
import type { Objective } from "./objective.mts";
import { limits as slotLimits, remainingSlots, type ItemState, type Rules } from "./rules.mts";

export type BuildTheme = "any" | "phys" | "ele" | "attack" | "spell" | "minion";

export const THEME_LABELS: Record<BuildTheme, string> = {
  any: "Универсальный",
  phys: "Физ. урон",
  ele: "Стихийный",
  attack: "Атаки",
  spell: "Чары",
  minion: "Приспешники",
};

export interface ModWorth {
  /** 3 = топ спрос, 2 = хороший, 1 = проходной, 0 = мусорный слот. */
  stars: 0 | 1 | 2 | 3;
  theme: BuildTheme;
  why: string;
}

export interface JudgedAffix {
  modId: string;
  label: string;
  side: "prefix" | "suffix" | "";
  tier: number | null;
  tierCount: number;
  worth: ModWorth;
  verdict: "good" | "low" | "filler" | "unknown";
  why: string;
}

export interface ItemRating {
  theme: BuildTheme;
  themes: BuildTheme[];
  label: "great" | "good" | "ok" | "weak" | "empty";
  labelText: string;
  mods: JudgedAffix[];
  good: number;
  low: number;
  filler: number;
  open: { prefix: number; suffix: number };
  summary: string;
}

export interface CraftProposal {
  id: "start" | "good" | "top";
  name: string;
  about: string;
  theme: BuildTheme;
  keptModIds: string[];
  targetModIds: string[];
  targetLabels: string[];
  goal: Objective;
}

const MARTIAL = [
  "Claws",
  "Daggers",
  "One Hand Swords",
  "One Hand Axes",
  "One Hand Maces",
  "Spears",
  "Flails",
  "Bows",
  "Two Hand Swords",
  "Two Hand Axes",
  "Two Hand Maces",
  "Quarterstaves",
  "Crossbows",
  "Talismans",
];
const CASTER = ["Wands", "Staves"];
const SHIELD = ["Shields", "Bucklers"];
const WORN = ["Body Armours", "Helmets", "Gloves", "Boots", ...SHIELD, "Foci"];
const VALUED = new Set([
  ...MARTIAL,
  ...CASTER,
  ...WORN,
  "Sceptres",
  "Quivers",
  "Belts",
  "Rings",
  "Amulets",
  "Jewels",
]);

export function normalizeModText(text: string): string {
  return plainText(text)
    .replace(/\(-?[\d.]+--?[\d.]+\)/g, "#")
    .replace(/\d+(?:\.\d+)?/g, "#")
    .replace(/\n/g, " / ")
    .trim();
}

export function themesForClass(cls: string): BuildTheme[] {
  if (MARTIAL.includes(cls)) return ["phys", "ele"];
  if (CASTER.includes(cls)) return ["spell"];
  if (cls === "Sceptres") return ["minion"];
  if (cls === "Foci") return ["spell", "minion"];
  if (cls === "Quivers") return ["attack"];
  if (cls === "Rings" || cls === "Gloves") return ["attack", "spell"];
  if (cls === "Amulets" || cls === "Jewels") return ["attack", "spell", "minion"];
  if (cls === "Helmets") return ["any", "minion"];
  return ["any"];
}

export function fitsTheme(modTheme: BuildTheme, want: BuildTheme): boolean {
  return (
    modTheme === "any" ||
    modTheme === want ||
    (modTheme === "attack" && (want === "phys" || want === "ele"))
  );
}

interface WorthRule {
  classes: string[] | null;
  re: RegExp;
  stars: ModWorth["stars"];
  theme: BuildTheme;
  why: string;
}

const rule = (
  classes: string[] | null,
  re: RegExp,
  stars: ModWorth["stars"],
  theme: BuildTheme,
  why: string,
): WorthRule => ({ classes, re, stars, theme, why });

const WORTH_RULES: WorthRule[] = [
  // Мусорные слоты
  rule(null, /^#% reduced Attribute Requirements$/i, 0, "any", "не добавляет ценности"),
  rule(null, /Light Radius/i, 0, "any", "радиус обзора не ценится"),
  rule(null, /^Gain # (Life|Mana) per enemy killed$/i, 0, "any", "слишком слабый эффект"),
  rule(null, /Thorns/i, 0, "any", "нужен единичным билдам"),
  rule(null, /^Bears the Mark/i, 0, "any", "служебный мод для Abyss"),
  // Оружие ближнего/дальнего боя
  rule(MARTIAL, /^#% increased Physical Damage$/i, 3, "phys", "основа физ. урона оружия"),
  rule(MARTIAL, /^Adds # to # Physical Damage$/i, 3, "phys", "плоский физ. урон под %"),
  rule(MARTIAL, /^#% increased Physical Damage \/ \+# to Accuracy/i, 2, "phys", "гибридный физ. урон"),
  rule(MARTIAL, /as Extra Physical Damage$/i, 3, "phys", "прямой множитель урона"),
  rule(MARTIAL, /^Adds # to # (Fire|Cold|Lightning) Damage$/i, 3, "ele", "основа стихийного оружия"),
  rule(MARTIAL, /Gain #% of Damage as Extra (Fire|Cold|Lightning) Damage$/i, 3, "ele", "прямой множитель стихийного урона"),
  rule(MARTIAL, /^#% increased Elemental Damage with Attacks$/i, 2, "ele", "усиливает стихийные атаки"),
  rule(MARTIAL, /^#% increased Attack Speed$/i, 3, "attack", "ключевая скорость атаки"),
  rule(MARTIAL, /Level of all (Attack|Melee|Projectile) Skills$/i, 3, "attack", "+уровни умений — топ суффикс"),
  rule(MARTIAL, /Critical Hit Chance|Critical Damage Bonus/i, 3, "attack", "ключевой мод для крита"),
  rule(MARTIAL, /additional (Arrow|Projectile|bolt)s?/i, 3, "attack", "доп. снаряды кратно повышают урон"),
  // Кастерское оружие и фокусы
  rule(CASTER, /^#% (more|increased) Spell Damage$/i, 3, "spell", "основа урона чар"),
  rule([...CASTER, "Foci"], /Level of all (\w+ )?Spell Skills/i, 3, "spell", "+уровни чар — главный мод"),
  rule([...CASTER, "Foci"], /^#% increased Cast Speed/i, 3, "spell", "ключевая скорость сотворения"),
  rule([...CASTER, "Foci"], /Critical (Hit Chance for Spells|Spell Damage Bonus)/i, 3, "spell", "основа крит-чар"),
  rule(CASTER, /as Extra (Fire|Cold|Lightning|Chaos) Damage/i, 2, "spell", "доп. урон чар"),
  // Скипетры и приспешники
  rule(["Sceptres"], /^#% increased Spirit$/i, 3, "minion", "больше приспешников и аур"),
  rule(["Sceptres", "Foci", "Helmets", "Amulets"], /Level of all Minion Skills$/i, 3, "minion", "главный мод для саммонеров"),
  rule(["Sceptres"], /^Allies in your Presence/i, 2, "minion", "усиливает приспешников"),
  rule(["Jewels"], /^Minions (deal|have #% increased)/i, 3, "minion", "урон приспешников"),
  // Колчаны
  rule(["Quivers"], /Level of all Projectile Skills$/i, 3, "attack", "+уровни снарядов — топ суффикс"),
  rule(["Quivers"], /Damage with Bow Skills|Attack Speed|Critical/i, 3, "attack", "ключевой урон для лука"),
  rule(["Quivers"], /^Adds # to # /i, 2, "attack", "плоский урон атак"),
  // Перчатки, ботинки, бижутерия
  rule(["Gloves"], /^#% increased Attack Speed$|Level of all Melee Skills$/i, 3, "attack", "топ мод для перчаток"),
  rule(["Gloves"], /^Adds # to # /i, 2, "attack", "плоский урон к атакам"),
  rule(["Boots"], /^#% increased Movement Speed$/i, 3, "any", "обязательный мод на ботинках"),
  rule(["Rings"], /^Adds # to # .*Attacks$/i, 3, "attack", "плоский урон на кольце"),
  rule(["Rings", "Amulets"], /^#% increased Cast Speed$/i, 3, "spell", "скорость каста на бижутерии"),
  rule(["Rings", "Amulets"], /all Elemental Resistances$/i, 3, "any", "три сопротивления в одном слоте"),
  rule(["Amulets"], /Level of all (Skills|Spell Skills|Melee Skills|Projectile Skills)$/i, 3, "any", "+уровни умений на амулете"),
  rule(["Amulets"], /^#% increased (maximum Life|maximum Energy Shield|Global Armour)/i, 2, "any", "процентная защита"),
  // Общие сильные моды
  rule(null, /^\+# to Spirit$/i, 3, "any", "Spirit нужен почти каждому билду"),
  rule(SHIELD, /Block chance|all Maximum/i, 3, "any", "ключевой защитный мод щита"),
  rule(null, /to Maximum (Fire|Cold|Lightning|Chaos) Resistance$/i, 3, "any", "повышает кап сопротивлений"),
  rule(null, /to (Fire|Cold|Lightning) and Chaos Resistances$/i, 2, "any", "два сопротивления в одном слоте"),
  rule(null, /to (Fire|Cold|Lightning|Chaos) Resistance$/i, 2, "any", "сопротивление"),
  rule(null, /^\+# to maximum Life/i, 2, "any", "здоровье нужно всем"),
  rule(WORN, /Energy Shield|Armour|Evasion/i, 2, "any", "базовая защита"),
  rule(null, /^#% increased Rarity of Items found$/i, 2, "any", "повышает редкость дропа"),
  rule(["Rings", "Amulets", "Foci", ...CASTER], /maximum Mana$/i, 2, "spell", "мана для кастеров"),
  rule(null, /^\+# to all Attributes$/i, 2, "any", "закрывает требования к статам"),
  rule(["Jewels"], /Critical|Attack Speed|Cast Speed|maximum Energy Shield|Movement Speed/i, 3, "any", "топ мод для самоцвета"),
];

export function worthOfMod(cls: string, text: string): ModWorth {
  const norm = normalizeModText(text);
  for (const r of WORTH_RULES) {
    if (r.classes && !r.classes.includes(cls)) continue;
    if (r.re.test(norm)) {
      return { stars: r.stars, theme: r.theme, why: r.why };
    }
  }
  return { stars: 1, theme: "any", why: "ситуативный мод" };
}

function isHighTier(tier: number | null, total: number): boolean {
  return tier === null || tier <= 3 || tier <= total * 0.45;
}

function spellElement(text: string): string | null {
  const m = /Level of all (Fire|Cold|Lightning|Chaos|Physical) Spell Skills|^#% increased (Fire|Cold|Lightning|Chaos) Damage$/i.exec(
    normalizeModText(text),
  );
  return m?.[1] ?? m?.[2] ?? null;
}

const RATING_LABELS: Record<ItemRating["label"], string> = {
  great: "Отличная база",
  good: "Хорошая вещь",
  ok: "Средняя",
  weak: "Слабая",
  empty: "Чистая база",
};

export function rateItem(
  r: Rules,
  item: ItemState,
  wantTheme?: BuildTheme,
): ItemRating | null {
  if (!VALUED.has(r.cls)) return null;
  const themes = themesForClass(r.cls);
  const familyCounts = new Map<string, number>();
  const tierMap = new Map<string, { tier: number | null; family: string }>();
  for (const t of r.b.normal) {
    tierMap.set(t.modId, { tier: t.tierByLevel, family: t.family });
    familyCounts.set(t.family, (familyCounts.get(t.family) ?? 0) + 1);
  }

  const judgeFor = (theme: BuildTheme): JudgedAffix[] =>
    item.affixes.map((a) => {
      const m = r.mods[a.modId];
      if (!m) {
        return {
          modId: a.modId,
          label: a.modId,
          side: "",
          tier: null,
          tierCount: 1,
          worth: { stars: 1, theme: "any", why: "" },
          verdict: "unknown",
          why: "не найден в каталоге",
        };
      }
      const label = plainText(m.text || m.name || a.modId);
      const side =
        m.generation_type === "prefix" || m.generation_type === "suffix"
          ? m.generation_type
          : "";
      const worth = worthOfMod(r.cls, m.text || m.name || "");
      const info = tierMap.get(a.modId);
      const tier = info?.tier ?? null;
      const tierCount = info ? (familyCounts.get(info.family) ?? 1) : 1;
      const useful = worth.stars >= 2 && fitsTheme(worth.theme, theme);
      const verdict: JudgedAffix["verdict"] = useful
        ? isHighTier(tier, tierCount)
          ? "good"
          : "low"
        : "filler";
      const why =
        verdict === "good"
          ? worth.why
          : verdict === "low"
            ? `востребован, но низкий тир (T${tier} из ${tierCount})`
            : worth.stars >= 2
              ? `нужен для «${THEME_LABELS[worth.theme]}», не сочетается с основой`
              : worth.why;
      return { modId: a.modId, label, side, tier, tierCount, worth, verdict, why };
    });

  const power = (list: JudgedAffix[]) =>
    list.reduce(
      (sum, j) =>
        sum +
        (j.verdict === "good"
          ? j.worth.stars === 3
            ? 1.25
            : 1
          : j.verdict === "low"
            ? 0.3
            : 0),
      0,
    );

  const scored = themes
    .map((theme) => ({ theme, mods: judgeFor(theme) }))
    .sort((a, b) => power(b.mods) - power(a.mods));
  const picked = scored.find((x) => x.theme === wantTheme) ?? scored[0]!;
  const score = power(picked.mods) * (r.cls === "Jewels" ? 1.5 : 1);
  const good = picked.mods.filter((m) => m.verdict === "good").length;
  const low = picked.mods.filter((m) => m.verdict === "low").length;
  const filler = picked.mods.filter((m) => m.verdict === "filler").length;
  const label: ItemRating["label"] = !picked.mods.length
    ? "empty"
    : score >= 5
      ? "great"
      : score >= 3.5
        ? "good"
        : score >= 2
          ? "ok"
          : "weak";

  const rareLike: ItemState =
    item.rarity === "Rare" || r.magicOnly ? item : { ...item, rarity: "Rare" };
  const free = remainingSlots(r, rareLike);
  const open = {
    prefix: Math.max(0, free.prefix),
    suffix: Math.max(0, free.suffix),
  };
  const parts: string[] = [];
  if (good) parts.push(`${good} хор.`);
  if (low) parts.push(`${low} низк. тир`);
  if (filler) parts.push(`${filler} проходн.`);
  const slotsText =
    open.prefix + open.suffix > 0
      ? `Свободно: ${open.prefix}P / ${open.suffix}S`
      : "Слоты заполнены";
  const summary = !picked.mods.length
    ? `Чистая база — подходит для крафта с нуля. ${slotsText}.`
    : `Моды: ${parts.join(", ") || "нет оценённых"}. ${slotsText}.`;

  return {
    theme: picked.theme,
    themes,
    label,
    labelText: RATING_LABELS[label],
    mods: picked.mods,
    good,
    low,
    filler,
    open,
    summary,
  };
}

export function proposeGoals(
  r: Rules,
  item: ItemState,
  wantTheme?: BuildTheme,
): CraftProposal[] {
  if (!VALUED.has(r.cls) || r.magicOnly) return [];
  const rating = rateItem(r, item, wantTheme);
  if (!rating) return [];
  const theme = rating.theme;
  const rareCap = slotLimits(r, { ...item, rarity: "Rare" });
  const totalSlots = rareCap.prefix + rareCap.suffix;
  const small = totalSlots < 6;

  // Group normal rollable mods by family, sorted from best tier (1) to worst.
  const byFamily = new Map<
    string,
    Array<{ modId: string; tier: number; weight: number; level: number; side: "prefix" | "suffix"; groups: string[]; text: string }>
  >();
  const ilvl = item.ilvl ?? 100;
  for (const t of r.b.normal) {
    const m = r.mods[t.modId];
    if (!m || m.required_level > ilvl) continue;
    if (t.side !== "prefix" && t.side !== "suffix") continue;
    const list = byFamily.get(t.family) ?? [];
    const w =
      typeof t.weight === "number"
        ? t.weight
        : (t.weight?.value ?? 100);
    list.push({
      modId: t.modId,
      tier: t.tierByLevel ?? 99,
      weight: w,
      level: m.required_level,
      side: t.side,
      groups: m.groups,
      text: m.text || m.name || t.modId,
    });
    byFamily.set(t.family, list);
  }
  for (const list of byFamily.values()) {
    list.sort((a, b) => a.tier - b.tier || b.level - a.level);
  }

  const levels = [
    {
      id: "start" as const,
      name: "Стартовый",
      about: "Бюджетный вариант — быстро и недорого.",
      size: small ? 2 : 3,
      share: 0.5,
      worst: 4,
      starBoost: 3,
    },
    {
      id: "good" as const,
      name: "Хороший",
      about: "Рабочая вещь под эндгейм или продажу.",
      size: small ? 3 : 4,
      share: 0.35,
      worst: 3,
      starBoost: 8,
    },
    {
      id: "top" as const,
      name: "Топ-уровень",
      about: "Все слоты полезные, высокие тиры.",
      size: Math.min(5, totalSlots),
      share: 0.2,
      worst: 2,
      starBoost: 20,
    },
  ];

  const proposals: CraftProposal[] = [];
  for (const lv of levels) {
    const used = { prefix: 0, suffix: 0 };
    const usedGroups = new Set<string>();
    const keptModIds: string[] = [];
    const targetModIds: string[] = [];
    const targetLabels: string[] = [];
    let chosenElement: string | null = null;

    const canPut = (side: "prefix" | "suffix", groups: string[], text: string) => {
      if (used[side] >= rareCap[side]) return false;
      if (groups.some((g) => usedGroups.has(g))) return false;
      const el = theme === "spell" ? spellElement(text) : null;
      if (el && chosenElement && el !== chosenElement) return false;
      return true;
    };
    const put = (
      modId: string,
      side: "prefix" | "suffix",
      groups: string[],
      text: string,
      keep: boolean,
    ) => {
      used[side]++;
      for (const g of groups) usedGroups.add(g);
      const el = theme === "spell" ? spellElement(text) : null;
      if (el) chosenElement = el;
      targetModIds.push(modId);
      targetLabels.push(plainText(text));
      if (keep) keptModIds.push(modId);
    };

    const tierCap = (count: number) =>
      Math.max(1, Math.min(lv.worst, Math.ceil(count * lv.share)));

    // Keep fractured or already good mods on the item.
    for (const j of rating.mods) {
      const a = item.affixes.find((x) => x.modId === j.modId);
      const m = r.mods[j.modId];
      if (!a || !m || (j.side !== "prefix" && j.side !== "suffix")) continue;
      if (
        a.fractured ||
        (j.verdict === "good" && (j.tier === null || j.tier <= tierCap(j.tierCount) + 1))
      ) {
        if (canPut(j.side, m.groups, m.text || m.name || "")) {
          put(j.modId, j.side, m.groups, m.text || m.name || j.modId, true);
        }
      }
    }

    // Fill remaining slots with best valued candidates for this theme.
    const candidates: Array<{
      modId: string;
      side: "prefix" | "suffix";
      groups: string[];
      text: string;
      score: number;
    }> = [];
    for (const tiers of byFamily.values()) {
      const lead = tiers[0];
      if (!lead) continue;
      const worth = worthOfMod(r.cls, lead.text);
      if (worth.stars < 2 || !fitsTheme(worth.theme, theme)) continue;
      const idx = Math.min(tiers.length, tierCap(tiers.length)) - 1;
      const pick = tiers[Math.max(0, idx)]!;
      const score =
        (worth.stars === 3 ? lv.starBoost : 1) * Math.max(10, pick.weight);
      candidates.push({
        modId: pick.modId,
        side: pick.side,
        groups: pick.groups,
        text: pick.text,
        score,
      });
    }
    candidates.sort((a, b) => b.score - a.score);

    for (const c of candidates) {
      if (targetModIds.length >= Math.max(lv.size, keptModIds.length)) break;
      if (canPut(c.side, c.groups, c.text)) {
        put(c.modId, c.side, c.groups, c.text, false);
      }
    }

    if (!targetModIds.length) continue;
    // Skip duplicate target sets.
    if (
      proposals.some(
        (p) =>
          p.targetModIds.length === targetModIds.length &&
          p.targetModIds.every((id) => targetModIds.includes(id)),
      )
    ) {
      continue;
    }

    const goal: Objective = targetModIds.map((modId) => ({
      priority: "required",
      count: 1,
      protect: keptModIds.includes(modId),
      choices: [
        {
          kind: "mod",
          modId,
          better: true,
          fractured: false,
          minimum: [],
        },
      ],
    }));

    proposals.push({
      id: lv.id,
      name: lv.name,
      about: lv.about,
      theme,
      keptModIds,
      targetModIds,
      targetLabels,
      goal,
    });
  }

  return proposals;
}
