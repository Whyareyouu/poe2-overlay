import type { Parsed } from "../item";

export interface NonGearTip {
  id: string;
  title: string;
  risk: "none" | "high";
  summary: string;
  currencies: string[];
  blocked?: string;
}

const STARLIT_ORES: Record<string, string> = {
  "Starlit Ore": "Serle's Grit",
  "Venerable Starlit Ore": "Eyes of the Runefather",
  "Warding Starlit Ore": "Duality",
  "Revered Starlit Ore": "The Unleashed",
  "Veridical Starlit Ore": "Eventide Petals",
};

/**
 * Actionable crafting guidance for non-equipment items (Skill/Spirit/Uncut Gems,
 * Soul Cores, Starlit Ores) and Vaal Infuser quality overcap hints.
 */
export function nonGearGuides(item: Parsed): NonGearTip[] {
  const tips: NonGearTip[] = [];
  const name = item.name || item.base;
  const base = item.base || item.name;
  const cls = item.filters.find((f) => f.id === "category")?.option ?? "";
  const isSkillGem =
    item.rarity === "Gem" &&
    !/Support Gem/i.test(base) &&
    !/^Uncut /i.test(base);
  const isUncut = /^Uncut (Skill|Spirit) Gem/i.test(base);
  const isSoulCore = /Soul Core/i.test(base) || /Soul Core/i.test(name);
  const oreUnique = STARLIT_ORES[name] ?? STARLIT_ORES[base];

  if (isUncut) {
    tips.push({
      id: "uncut-level",
      title: "Повысить уровень камня",
      risk: "none",
      summary:
        "Правый клик по Uncut Gem поднимает существующий камень сразу до указанного уровня.",
      currencies: [base],
    });
    return tips;
  }

  if (isSkillGem) {
    const level = item.filters.find((f) => f.id === "gem_level")?.min ?? null;
    const quality = item.filters.find((f) => f.id === "quality")?.min ?? 0;
    const sockets = item.filters.find((f) => f.id === "gem_sockets")?.min ?? 0;

    tips.push({
      id: "gem-level",
      title: "Уровень до 20",
      risk: "none",
      summary:
        "Uncut Skill/Spirit Gem (или Thaumaturgic Flux для Kalguuran-камней) поднимает уровень сразу до 20 (работает даже на Corrupted).",
      currencies: ["Uncut Skill Gem (Level 20)", "Uncut Spirit Gem (Level 20)"],
      blocked: level !== null && level >= 20 ? `Уже уровень ${level}` : undefined,
    });
    tips.push({
      id: "gem-sockets",
      title: "Гнёзда поддержки (3 / 4 / 5)",
      risk: "none",
      summary:
        "Lesser → 3, Greater → 4, Perfect Jeweller's Orb → сразу 5 гнёзд (промежуточные не нужны).",
      currencies: [
        "Lesser Jeweller's Orb",
        "Greater Jeweller's Orb",
        "Perfect Jeweller's Orb",
      ],
      blocked: item.corrupted
        ? "Камень осквернён"
        : sockets >= 5
          ? "Уже 5 гнёзд"
          : undefined,
    });
    tips.push({
      id: "gem-quality",
      title: "Качество до 20%",
      risk: "none",
      summary:
        "Gemcutter's Prism повышает качество камня до 20%. Делайте до осквернения.",
      currencies: ["Gemcutter's Prism"],
      blocked: item.corrupted
        ? "Камень осквернён"
        : quality >= 20
          ? `Уже ${quality}%`
          : undefined,
    });
    tips.push({
      id: "gem-vaal",
      title: "Попытка на 21 уровень (Vaal Orb)",
      risk: "high",
      summary:
        "Vaal Orb (+ Omen of Corruption для гарантированного исхода): ±1 уровень, ±1 гнездо или −7..+3% качества.",
      currencies: ["Vaal Orb", "Omen of Corruption"],
      blocked: item.corrupted ? "Уже осквернён" : undefined,
    });
    if (item.corrupted) {
      tips.push({
        id: "gem-double-corrupt",
        title: "Второе осквернение (Crystallised Corruption)",
        risk: "high",
        summary:
          "Меняет осквернённый камень ещё раз (не повторяя исход) или уничтожает его (~50% риск).",
        currencies: ["Crystallised Corruption"],
      });
    }
    return tips;
  }

  if (isSoulCore) {
    tips.push({
      id: "soul-core-gamble",
      title: "Риск с Core Destabiliser",
      risk: "high",
      summary:
        "Удваивает Soul Core, превращает в случайный/Thesis Core или уничтожает его.",
      currencies: ["Core Destabiliser"],
    });
    return tips;
  }

  if (oreUnique) {
    tips.push({
      id: "starlit-ore",
      title: `Перековка в ${oreUnique}`,
      risk: "none",
      summary: `На Verisium Anvil эта руда превращается в уникальный предмет «${oreUnique}». Сравните цены руды и уника перед ковкой.`,
      currencies: [name],
    });
    return tips;
  }

  // Quality overcap hint for maxed non-corrupted gear.
  const quality = item.filters.find((f) => f.id === "quality")?.min ?? 0;
  if (
    !item.corrupted &&
    quality >= 20 &&
    quality < 30 &&
    (cls.startsWith("weapon.") || cls.startsWith("armour.") || cls === "accessory.ring" || cls === "accessory.amulet")
  ) {
    const infuser =
      cls === "accessory.ring" || cls === "accessory.amulet"
        ? "Vaal Catalysing Infuser"
        : cls.startsWith("armour.")
          ? "Vaal Armourer's Infuser"
          : cls === "weapon.wand" || cls === "weapon.staff" || cls === "weapon.sceptre"
            ? "Vaal Arcanist's Infuser"
            : "Vaal Blacksmith's Infuser";
    tips.push({
      id: "vaal-infuser",
      title: "Оверкап качества (+10%)",
      risk: "high",
      summary: `${infuser} может поднять качество выше 20% (до +10%), но может осквернить предмет — используйте в самом конце крафта.`,
      currencies: [infuser],
    });
  }

  return tips;
}
