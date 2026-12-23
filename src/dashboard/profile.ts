export type Gear = {
  name: string;
  base: string;
  slot: string;
  mods: string[];
  icon?: string;
};
export type RawAccountBuildData = {
  equipmentPresent: boolean;
  equipment: Record<string, unknown>[];
  passivesPresent: boolean;
  passiveHashes: number[];
  jewelsPresent: boolean;
  jewels: Record<string, unknown>[];
  skillsPresent: boolean;
  skills: Record<string, unknown>[];
};
export type Hero = {
  name: string;
  class: string;
  ascendancy?: string;
  level: number;
  league: string;
  experience?: number;
  gear: Gear[];
  stats: Record<string, number>;
  rawBuildData?: RawAccountBuildData;
};
export type Account = {
  configured: boolean;
  linked: boolean;
  names: string[];
  hero?: Hero;
};
const slots: Record<string, string> = {
  Weapon: "Оружие",
  Offhand: "Левая рука",
  Helm: "Шлем",
  BodyArmour: "Нагрудник",
  Boots: "Обувь",
  Gloves: "Перчатки",
  Ring: "Кольцо",
  Ring2: "Кольцо",
  Amulet: "Амулет",
  Belt: "Пояс",
};
function record(v: unknown): Record<string, unknown> {
  return v && typeof v === "object" ? (v as Record<string, unknown>) : {};
}
export function parseHero(raw: unknown): Hero {
  const c = record(record(raw).character ?? raw);
  if (
    typeof c.name !== "string" ||
    !c.name.trim() ||
    typeof c.class !== "string" ||
    !c.class.trim() ||
    typeof c.level !== "number" ||
    !Number.isInteger(c.level) ||
    c.level < 1 ||
    c.level > 100
  )
    throw Error("Нужен JSON персонажа PoE 2 с полями name, class и level.");
  const gear: Gear[] = [];
  if (Array.isArray(c.equipment))
    for (const item of c.equipment.slice(0, 40)) {
      const v = record(item),
        base = String(v.baseType || v.typeLine || "");
      const slot = String(v.inventoryId || "Предмет");
      if (!base) continue;
      const mods = [v.implicitMods, v.explicitMods, v.runeMods]
        .flat()
        .filter((x): x is string => typeof x === "string");
      gear.push({
        name: String(v.name || base),
        base,
        slot: Object.hasOwn(slots, slot) ? slots[slot] : slot,
        mods,
        icon:
          typeof v.icon === "string" &&
          /^https:\/\/web\.poecdn\.com\/[^\s]+$/.test(v.icon)
            ? v.icon
            : undefined,
      });
    }
  const stats: Record<string, number> = {};
  for (const [k, v] of Object.entries(record(c.stats)))
    if (typeof v === "number" && Number.isFinite(v)) stats[k] = v;

  const equipmentPresent = Array.isArray(c.equipment);
  const rawEquipment = equipmentPresent
    ? (c.equipment as unknown[]).slice(0, 40).map(record)
    : [];

  const passivesObj = record(c.passives);
  const passivesPresent = Array.isArray(passivesObj.hashes);
  const passiveHashes = passivesPresent
    ? (passivesObj.hashes as unknown[]).filter(
        (x): x is number => typeof x === "number" && Number.isInteger(x),
      )
    : [];

  const jewelsPresent =
    Array.isArray(c.jewels) ||
    Array.isArray(passivesObj.jewels) ||
    (passivesObj.jewel_data !== undefined &&
      typeof passivesObj.jewel_data === "object" &&
      passivesObj.jewel_data !== null);
  const rawJewels: Record<string, unknown>[] = Array.isArray(c.jewels)
    ? (c.jewels as unknown[]).map(record)
    : Array.isArray(passivesObj.jewels)
      ? (passivesObj.jewels as unknown[]).map(record)
      : [];

  const socketedGems: Record<string, unknown>[] = [];
  for (const eq of rawEquipment) {
    if (Array.isArray(eq.socketedItems)) {
      for (const s of eq.socketedItems) socketedGems.push(record(s));
    }
  }
  const skillsPresent =
    Array.isArray(c.skills) ||
    Array.isArray(c.gems) ||
    socketedGems.length > 0;
  const rawSkills: Record<string, unknown>[] = Array.isArray(c.skills)
    ? (c.skills as unknown[]).map(record)
    : Array.isArray(c.gems)
      ? (c.gems as unknown[]).map(record)
      : socketedGems;

  return {
    name: c.name.trim(),
    class: c.class.trim(),
    ascendancy: [c.ascendancy, c.ascendancyClass, c.ascendancyName]
      .find((v): v is string => typeof v === "string" && !!v.trim())
      ?.trim(),
    level: c.level,
    league: String(c.league || ""),
    experience: typeof c.experience === "number" ? c.experience : undefined,
    gear,
    stats,
    rawBuildData: {
      equipmentPresent,
      equipment: rawEquipment,
      passivesPresent,
      passiveHashes,
      jewelsPresent,
      jewels: rawJewels,
      skillsPresent,
      skills: rawSkills,
    },
  };
}
export const examples: Hero[] = [
  {
    name: "Vaelora",
    class: "Охотница",
    ascendancy: "Следопыт",
    level: 87,
    league: "Conquerors of Wraeclast",
    stats: {
      life: 2846,
      mana: 818,
      energyShield: 425,
      fire: 75,
      cold: 75,
      lightning: 68,
      chaos: 42,
      str: 96,
      dex: 287,
      int: 114,
      xp: 64.8,
    },
    gear: [
      ["Tempest Song", "Dualstring Bow", "Оружие"],
      ["Havoc Flight", "Broadhead Quiver", "Колчан"],
      ["Dusk Visor", "Hunter Hood", "Шлем"],
      ["Storm Ward", "Scout’s Vest", "Нагрудник"],
      ["Viper Stride", "Drakeskin Boots", "Обувь"],
      ["Blood Coil", "Ruby Ring", "Кольцо"],
      ["Doom Locket", "Jade Amulet", "Амулет"],
      ["Iron Grasp", "Plate Gauntlets", "Перчатки"],
    ].map(([name, base, slot]) => ({ name, base, slot, mods: [] })),
  },
  {
    name: "Eldrin",
    class: "Монах",
    level: 52,
    league: "Standard",
    ascendancy: "Служитель Чаюлы",
    stats: {
      life: 1580,
      mana: 690,
      energyShield: 312,
      fire: 48,
      cold: 67,
      lightning: 75,
      chaos: 28,
      str: 72,
      dex: 134,
      int: 155,
      xp: 39,
    },
    gear: [],
  },
  {
    name: "Serapha",
    class: "Witch",
    ascendancy: "Blood Mage",
    level: 92,
    league: "Monastery of the Keepers",
    stats: {
      life: 3380,
      mana: 940,
      energyShield: 1020,
      fire: 75,
      cold: 70,
      lightning: 75,
      chaos: 54,
      str: 105,
      dex: 90,
      int: 302,
      xp: 46,
    },
    gear: [],
  },
];
export function artwork(base: string) {
  const primary = base.split(" + ")[0].trim();
  const key = primary.replace(/['’]/g, "").replaceAll(" ", "_");
  if (
    [
      "Dualstring_Bow",
      "Broadhead_Quiver",
      "Hunter_Hood",
      "Scouts_Vest",
      "Drakeskin_Boots",
      "Ruby_Ring",
      "Jade_Amulet",
      "Plate_Gauntlets",
      "Exalted_Orb",
      "Divine_Orb",
      "Chaos_Orb",
    ].includes(key)
  )
    return "./dashboard/" + key + ".webp";
  const plain = primary.replace(/^(?:Lesser|Greater|Perfect)\s+/i, "");
  if (plain === "Exalted Orb") return "./dashboard/Exalted_Orb.webp";
  if (plain === "Chaos Orb") return "./dashboard/Chaos_Orb.webp";
  if (plain === "Divine Orb") return "./dashboard/Divine_Orb.webp";
  if (plain === "Orb of Augmentation") return "./craft-art/augment.png";
  if (plain === "Orb of Transmutation") return "./craft-art/transmute.png";
  if (/^Omen of Whittling$/i.test(primary)) return "./craft-art/whittling.png";
  if (/^Omen of /i.test(primary)) return "./craft-art/dextral.png";
  if (/\b(?:Jawbone|Rib|Collarbone)\b/i.test(primary))
    return "./craft-art/abyss.png";
  return undefined;
}
