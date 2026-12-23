import { CURRENT_GAME_PATCH, type BuildItem, type EquipSlot } from "./schema.mts";

export type ClassDef = {
  id: string;
  name: string;
  ruName: string;
  baseStr: number;
  baseDex: number;
  baseInt: number;
  baseLife: number;
  baseMana: number;
  startNodeId: number;
  ascendancies: { id: string; name: string; ruName: string; startNodeId: number }[];
};

export const POE2_CLASSES: ClassDef[] = [
  {
    id: "warrior",
    name: "Warrior",
    ruName: "Воин",
    baseStr: 15,
    baseDex: 7,
    baseInt: 7,
    baseLife: 48,
    baseMana: 36,
    startNodeId: 100,
    ascendancies: [
      { id: "titan", name: "Titan", ruName: "Титан", startNodeId: 101 },
      { id: "warbringer", name: "Warbringer", ruName: "Вестник войны", startNodeId: 102 },
      { id: "smith_of_kitava", name: "Smith of Kitava", ruName: "Кузнец Китавы", startNodeId: 103 },
    ],
  },
  {
    id: "ranger",
    name: "Ranger",
    ruName: "Охотница",
    baseStr: 7,
    baseDex: 15,
    baseInt: 7,
    baseLife: 40,
    baseMana: 40,
    startNodeId: 200,
    ascendancies: [
      { id: "deadeye", name: "Deadeye", ruName: "Снайпер", startNodeId: 201 },
      { id: "pathfinder", name: "Pathfinder", ruName: "Следопыт", startNodeId: 202 },
    ],
  },
  {
    id: "sorceress",
    name: "Sorceress",
    ruName: "Волшебница",
    baseStr: 7,
    baseDex: 7,
    baseInt: 15,
    baseLife: 38,
    baseMana: 50,
    startNodeId: 300,
    ascendancies: [
      { id: "stormweaver", name: "Stormweaver", ruName: "Ткачиха бурь", startNodeId: 301 },
      { id: "chronomancer", name: "Chronomancer", ruName: "Хрономант", startNodeId: 302 },
    ],
  },
  {
    id: "witch",
    name: "Witch",
    ruName: "Ведьма",
    baseStr: 7,
    baseDex: 7,
    baseInt: 15,
    baseLife: 38,
    baseMana: 50,
    startNodeId: 400,
    ascendancies: [
      { id: "blood_mage", name: "Blood Mage", ruName: "Маг крови", startNodeId: 401 },
      { id: "infernalist", name: "Infernalist", ruName: "Инферналист", startNodeId: 402 },
      { id: "lich", name: "Lich", ruName: "Лич", startNodeId: 403 },
    ],
  },
  {
    id: "mercenary",
    name: "Mercenary",
    ruName: "Наёмник",
    baseStr: 11,
    baseDex: 11,
    baseInt: 7,
    baseLife: 44,
    baseMana: 38,
    startNodeId: 500,
    ascendancies: [
      { id: "witchhunter", name: "Witchhunter", ruName: "Охотник на ведьм", startNodeId: 501 },
      { id: "gemling_legionnaire", name: "Gemling Legionnaire", ruName: "Легионер самоцветов", startNodeId: 502 },
      { id: "tactician", name: "Tactician", ruName: "Тактик", startNodeId: 503 },
    ],
  },
  {
    id: "monk",
    name: "Monk",
    ruName: "Монах",
    baseStr: 7,
    baseDex: 11,
    baseInt: 11,
    baseLife: 40,
    baseMana: 44,
    startNodeId: 600,
    ascendancies: [
      { id: "invoker", name: "Invoker", ruName: "Призыватель", startNodeId: 601 },
      { id: "acolyte_of_chayula", name: "Acolyte of Chayula", ruName: "Служитель Чаюлы", startNodeId: 602 },
    ],
  },
  {
    id: "huntress",
    name: "Huntress",
    ruName: "Копейщица",
    baseStr: 9,
    baseDex: 13,
    baseInt: 7,
    baseLife: 42,
    baseMana: 38,
    startNodeId: 700,
    ascendancies: [
      { id: "amazon", name: "Amazon", ruName: "Амазонка", startNodeId: 701 },
      { id: "ritualist", name: "Ritualist", ruName: "Ритуалист", startNodeId: 702 },
    ],
  },
];

export type CampaignRewardDef = {
  id: string;
  act: string;
  label: string;
  exclusiveGroup?: string;
  stats: string[];
};

export const CAMPAIGN_REWARDS: CampaignRewardDef[] = [
  { id: "act1_beira", act: "Акт 1", label: "Бейра: +10% к сопротивлению холоду", stats: ["+10% to Cold Resistance"] },
  { id: "act1_king_mists", act: "Акт 1", label: "Король в тумане: +30 к духу", stats: ["+30 to Spirit"] },
  { id: "act1_candlemass", act: "Акт 1", label: "Свечница: +20 к максимуму здоровья", stats: ["+20 to maximum Life"] },
  { id: "act2_kabala", act: "Акт 2", label: "Кабала: +2 очка пассивных навыков", stats: ["+2 Passive Skill Points"] },
  { id: "act2_relic_charm", act: "Акт 2", label: "Реликвия долины: +30% к зарядам оберегов", exclusiveGroup: "act2_relic", stats: ["+10% to Fire Resistance"] },
  { id: "act2_relic_mana", act: "Акт 2", label: "Реликвия долины: +15% к регенерации маны", exclusiveGroup: "act2_relic", stats: ["15% increased Mana Regeneration Rate"] },
  { id: "act3_ignagduk", act: "Акт 3", label: "Игнагдук: +30 к духу", stats: ["+30 to Spirit"] },
  { id: "act3_blackjaw", act: "Акт 3", label: "Черночелюсть: +10% к сопротивлению огню", stats: ["+10% to Fire Resistance"] },
  { id: "act3_venom_stun", act: "Акт 3", label: "Зелье яда: +25% к порогу оглушения", exclusiveGroup: "act3_venom", stats: ["25% increased Stun Threshold"] },
  { id: "act3_venom_ailment", act: "Акт 3", label: "Зелье яда: +30% к порогу состояний", exclusiveGroup: "act3_venom", stats: ["30% increased Ailment Threshold"] },
  { id: "act3_venom_mana", act: "Акт 3", label: "Зелье яда: +25% к регенерации маны", exclusiveGroup: "act3_venom", stats: ["25% increased Mana Regeneration Rate"] },
  { id: "cruel_spirit", act: "Жестокий", label: "Игнагдук (Жестокий): +40 к духу", stats: ["+40 to Spirit"] },
  { id: "cruel_res_lightning", act: "Жестокий", label: "Храм бурь: +10% к сопротивлению молнии", stats: ["+10% to Lightning Resistance"] },
  { id: "cruel_life", act: "Жестокий", label: "Свечница (Жестокий): +8% к максимуму здоровья", stats: ["8% increased maximum Life"] },
  { id: "cruel_venom_chaos", act: "Жестокий", label: "Зелье яда (Жестокий): +10% к сопротивлению хаосу", exclusiveGroup: "cruel_venom", stats: ["+10% to Chaos Resistance"] },
  { id: "cruel_venom_attr", act: "Жестокий", label: "Зелье яда (Жестокий): +5 ко всем характеристикам", exclusiveGroup: "cruel_venom", stats: ["+5 to all Attributes"] },
  { id: "cruel_venom_speed", act: "Жестокий", label: "Зелье яда (Жестокий): +5% к скорости умений", exclusiveGroup: "cruel_venom", stats: ["5% increased Attack and Cast Speed"] },
];

export type PassiveNodeDef = {
  id: number;
  name: string;
  kind: "start" | "small" | "notable" | "keystone" | "jewel" | "ascendancy";
  x: number;
  y: number;
  neighbors: number[];
  stats: string[];
  classId?: string;
  ascendancyId?: string;
};

export const PASSIVE_NODES: PassiveNodeDef[] = [
  // Class starts
  { id: 100, name: "Старт: Воин", kind: "start", x: 200, y: 420, neighbors: [1001, 1002], stats: [], classId: "warrior" },
  { id: 200, name: "Старт: Охотница", kind: "start", x: 600, y: 420, neighbors: [2001, 2002], stats: [], classId: "ranger" },
  { id: 300, name: "Старт: Волшебница", kind: "start", x: 400, y: 120, neighbors: [3001, 3002], stats: [], classId: "sorceress" },
  { id: 400, name: "Старт: Ведьма", kind: "start", x: 310, y: 150, neighbors: [4001, 3001], stats: [], classId: "witch" },
  { id: 500, name: "Старт: Наёмник", kind: "start", x: 400, y: 500, neighbors: [1002, 2002], stats: [], classId: "mercenary" },
  { id: 600, name: "Старт: Монах", kind: "start", x: 540, y: 200, neighbors: [3002, 2001], stats: [], classId: "monk" },
  { id: 700, name: "Старт: Копейщица", kind: "start", x: 620, y: 310, neighbors: [2001, 2002], stats: [], classId: "huntress" },

  // Warrior cluster
  { id: 1001, name: "Сила +10", kind: "small", x: 230, y: 370, neighbors: [100, 1003, 1005], stats: ["+10 to Strength"] },
  { id: 1002, name: "Броня и Здоровье", kind: "small", x: 280, y: 450, neighbors: [100, 500, 1004], stats: ["+15 to maximum Life", "15% increased Armour"] },
  { id: 1003, name: "Сокрушительная мощь", kind: "notable", x: 180, y: 310, neighbors: [1001, 1006, 9001], stats: ["30% increased Physical Damage", "+15 to Strength", "10% increased Attack Speed"] },
  { id: 1004, name: "Несокрушимый бастион", kind: "notable", x: 320, y: 410, neighbors: [1002, 1005, 5001], stats: ["40% increased Armour", "+35 to maximum Life", "+10% to Fire Resistance"] },
  { id: 1005, name: "Сила +15", kind: "small", x: 280, y: 340, neighbors: [1001, 1004, 5001], stats: ["+15 to Strength"] },
  { id: 1006, name: "Кровавая магия (Keystone)", kind: "keystone", x: 120, y: 260, neighbors: [1003], stats: ["25% increased maximum Life", "+20 to Strength"] },

  // Ranger / Dex cluster
  { id: 2001, name: "Ловкость +10", kind: "small", x: 560, y: 340, neighbors: [200, 600, 700, 2003, 2005], stats: ["+10 to Dexterity"] },
  { id: 2002, name: "Уклонение и скорость", kind: "small", x: 520, y: 450, neighbors: [200, 500, 700, 2004], stats: ["15% increased Evasion Rating", "3% increased Movement Speed"] },
  { id: 2003, name: "Меткий выстрел", kind: "notable", x: 640, y: 240, neighbors: [2001, 2006, 9002], stats: ["30% increased Projectile Damage", "12% increased Attack Speed", "+15 to Dexterity"] },
  { id: 2004, name: "Грация ветра", kind: "notable", x: 480, y: 390, neighbors: [2002, 2005, 5001], stats: ["35% increased Evasion Rating", "8% increased Movement Speed", "+12% to Cold Resistance"] },
  { id: 2005, name: "Ловкость +15", kind: "small", x: 500, y: 320, neighbors: [2001, 2004, 5001], stats: ["+15 to Dexterity"] },
  { id: 2006, name: "Акробатика (Keystone)", kind: "keystone", x: 700, y: 200, neighbors: [2003], stats: ["30% increased Evasion Rating", "+10% to Lightning Resistance"] },

  // Sorceress / Witch / Int cluster
  { id: 3001, name: "Интеллект +10", kind: "small", x: 360, y: 190, neighbors: [300, 400, 3003, 3005], stats: ["+10 to Intelligence"] },
  { id: 3002, name: "Энергощит и мана", kind: "small", x: 460, y: 190, neighbors: [300, 600, 3004, 3005], stats: ["15% increased maximum Energy Shield", "+20 to maximum Mana"] },
  { id: 3003, name: "Сердце бури", kind: "notable", x: 310, y: 240, neighbors: [3001, 4001, 9003], stats: ["32% increased Spell Damage", "25% increased Lightning Damage", "10% increased Cast Speed"] },
  { id: 3004, name: "Чистый разум", kind: "notable", x: 490, y: 250, neighbors: [3002, 3006], stats: ["35% increased maximum Energy Shield", "+45 to maximum Mana", "20% increased Mana Regeneration Rate"] },
  { id: 3005, name: "Интеллект +15", kind: "small", x: 400, y: 250, neighbors: [3001, 3002, 5001], stats: ["+15 to Intelligence"] },
  { id: 3006, name: "Разум превыше материи (Keystone)", kind: "keystone", x: 570, y: 130, neighbors: [3004], stats: ["+60 to maximum Mana", "+20 to Intelligence"] },
  { id: 4001, name: "Владыка нежити", kind: "notable", x: 240, y: 190, neighbors: [400, 3003], stats: ["35% increased Minion Damage", "+20 to Spirit", "+15 to Intelligence"] },

  // Central hub
  { id: 5001, name: "Гармония стихий", kind: "notable", x: 400, y: 330, neighbors: [1004, 1005, 2004, 2005, 3005, 5002], stats: ["+12% to all Elemental Resistances", "+10 to all Attributes", "+25 to maximum Life"] },
  { id: 5002, name: "Критический расчёт", kind: "notable", x: 400, y: 390, neighbors: [5001], stats: ["40% increased Critical Hit Chance", "+25% to Critical Damage Bonus"] },

  // Jewel sockets
  { id: 9001, name: "Гнездо самоцвета (Запад)", kind: "jewel", x: 160, y: 380, neighbors: [1003], stats: [] },
  { id: 9002, name: "Гнездо самоцвета (Восток)", kind: "jewel", x: 660, y: 320, neighbors: [2003], stats: [] },
  { id: 9003, name: "Гнездо самоцвета (Север)", kind: "jewel", x: 250, y: 270, neighbors: [3003], stats: [] },

  // Ascendancy notables
  { id: 101, name: "Титан: Исполинская форма", kind: "ascendancy", x: 100, y: 480, neighbors: [], stats: ["20% increased maximum Life", "40% increased Physical Damage"], ascendancyId: "titan" },
  { id: 102, name: "Вестник войны: Боевой клич", kind: "ascendancy", x: 100, y: 520, neighbors: [], stats: ["25% increased Attack Speed", "+15% to Block Chance"], ascendancyId: "warbringer" },
  { id: 103, name: "Кузнец Китавы: Закалка огнём", kind: "ascendancy", x: 100, y: 560, neighbors: [], stats: ["+5% to maximum Fire Resistance", "+25% to Fire Resistance"], ascendancyId: "smith_of_kitava" },
  { id: 201, name: "Снайпер: Ветер перемен", kind: "ascendancy", x: 700, y: 480, neighbors: [], stats: ["+1 Additional Projectile", "20% increased Projectile Damage", "10% increased Movement Speed"], ascendancyId: "deadeye" },
  { id: 202, name: "Следопыт: Неутомимый ход", kind: "ascendancy", x: 700, y: 520, neighbors: [], stats: ["30% increased Poison Damage", "10% increased Movement Speed", "+15% to Chaos Resistance"], ascendancyId: "pathfinder" },
  { id: 301, name: "Ткачиха бурь: Буря в венах", kind: "ascendancy", x: 400, y: 55, neighbors: [], stats: ["35% increased Elemental Damage", "15% increased Cast Speed", "30% increased Mana Regeneration Rate"], ascendancyId: "stormweaver" },
  { id: 302, name: "Хрономант: Искажение времени", kind: "ascendancy", x: 460, y: 55, neighbors: [], stats: ["20% increased Cast Speed", "+30 to Spirit"], ascendancyId: "chronomancer" },
  { id: 401, name: "Маг крови: Жатва крови", kind: "ascendancy", x: 260, y: 80, neighbors: [], stats: ["+35% to Critical Damage Bonus", "25% increased Spell Damage", "+40 to maximum Life"], ascendancyId: "blood_mage" },
  { id: 402, name: "Инферналист: Демоническое пламя", kind: "ascendancy", x: 200, y: 80, neighbors: [], stats: ["40% increased Fire Damage", "+30 to Spirit"], ascendancyId: "infernalist" },
  { id: 403, name: "Лич: Некротическая мощь", kind: "ascendancy", x: 140, y: 80, neighbors: [], stats: ["45% increased Minion Damage", "25% increased maximum Energy Shield"], ascendancyId: "lich" },
  { id: 501, name: "Охотник на ведьм: Казнь еретика", kind: "ascendancy", x: 400, y: 560, neighbors: [], stats: ["35% increased Attack Damage", "+15% to all Elemental Resistances"], ascendancyId: "witchhunter" },
  { id: 502, name: "Легионер самоцветов: Вживлённые камни", kind: "ascendancy", x: 470, y: 560, neighbors: [], stats: ["+15 to all Attributes", "+10% to maximum Fire Resistance"], ascendancyId: "gemling_legionnaire" },
  { id: 503, name: "Тактик: Командный дух", kind: "ascendancy", x: 330, y: 560, neighbors: [], stats: ["+40 to Spirit", "25% increased Attack Damage"], ascendancyId: "tactician" },
  { id: 601, name: "Призыватель: Свободный дух", kind: "ascendancy", x: 600, y: 120, neighbors: [], stats: ["+40 to Spirit", "35% increased Elemental Damage", "30% increased Critical Hit Chance"], ascendancyId: "invoker" },
  { id: 602, name: "Служитель Чаюлы: Дар разлома", kind: "ascendancy", x: 660, y: 120, neighbors: [], stats: ["40% increased Chaos Damage", "+25% to Chaos Resistance"], ascendancyId: "acolyte_of_chayula" },
  { id: 701, name: "Амазонка: Критический выпад", kind: "ascendancy", x: 700, y: 380, neighbors: [], stats: ["50% increased Critical Hit Chance", "30% increased Physical Damage"], ascendancyId: "amazon" },
  { id: 702, name: "Ритуалист: Кровавый обряд", kind: "ascendancy", x: 700, y: 420, neighbors: [], stats: ["+20 to all Attributes", "25% increased Attack Damage"], ascendancyId: "ritualist" },
];

export type GemCatalogEntry = {
  id: string;
  name: string;
  ruName: string;
  isSupport: boolean;
  tags: string[];
  /** Primary attribute(s) */
  attr: "str" | "dex" | "int" | "hybrid";
  /** For active gems: base requirement at level 1 and per-level scaling */
  reqLevelBase: number;
  reqStrBase: number;
  reqDexBase: number;
  reqIntBase: number;
  /** PoE 2 cumulative support gem attribute cost (typically 5 per support) */
  supportCost?: { str?: number; dex?: number; int?: number };
  spiritCost?: number;
  manaCost?: number;
  castTime?: number;
  critChance?: number;
  damageEffectiveness?: number;
  projectiles?: number;
  aoeRadius?: number;
  isWeaponAttack?: boolean;
  isMinion?: boolean;
  isAura?: boolean;
  baseDamage?: {
    physical?: [number, number];
    fire?: [number, number];
    cold?: [number, number];
    lightning?: [number, number];
    chaos?: [number, number];
  };
  /** Permanent aura or support modifiers */
  mods?: string[];
  moreDamagePct?: number;
  moreSpeedPct?: number;
  addedCritPct?: number;
  addedProjectiles?: number;
  igniteChance?: number;
  bleedChance?: number;
  poisonChance?: number;
  minionActions?: { name: string; baseMin: number; baseMax: number; aps: number; crit: number; count: number }[];
};

export const GEM_CATALOG: GemCatalogEntry[] = [
  // Active Spells
  {
    id: "spark",
    name: "Spark",
    ruName: "Искра",
    isSupport: false,
    tags: ["Spell", "Projectile", "Lightning"],
    attr: "int",
    reqLevelBase: 1,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 10,
    manaCost: 14,
    castTime: 0.65,
    critChance: 9,
    damageEffectiveness: 0.75,
    projectiles: 4,
    baseDamage: { lightning: [8, 142] },
  },
  {
    id: "comet",
    name: "Comet",
    ruName: "Комета",
    isSupport: false,
    tags: ["Spell", "AoE", "Cold"],
    attr: "int",
    reqLevelBase: 22,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 25,
    manaCost: 34,
    castTime: 1.4,
    critChance: 11,
    damageEffectiveness: 1.8,
    aoeRadius: 2.6,
    baseDamage: { cold: [195, 290] },
  },
  {
    id: "fireball",
    name: "Fireball",
    ruName: "Огненный шар",
    isSupport: false,
    tags: ["Spell", "Projectile", "AoE", "Fire"],
    attr: "int",
    reqLevelBase: 14,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 18,
    manaCost: 22,
    castTime: 0.85,
    critChance: 8,
    damageEffectiveness: 1.25,
    projectiles: 1,
    aoeRadius: 1.8,
    igniteChance: 0.5,
    baseDamage: { fire: [120, 185] },
  },
  {
    id: "unearth",
    name: "Unearth",
    ruName: "Раскопка",
    isSupport: false,
    tags: ["Spell", "Minion", "Physical", "AoE"],
    attr: "int",
    reqLevelBase: 1,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 12,
    manaCost: 18,
    castTime: 0.75,
    critChance: 7,
    damageEffectiveness: 1.0,
    aoeRadius: 2.0,
    isMinion: true,
    baseDamage: { physical: [55, 88] },
    minionActions: [
      { name: "Атака костяного конструкта", baseMin: 42, baseMax: 68, aps: 1.35, crit: 5, count: 6 },
      { name: "Рывок конструкта", baseMin: 60, baseMax: 95, aps: 0.45, crit: 7, count: 6 },
    ],
  },
  // Active Attacks
  {
    id: "lightning_arrow",
    name: "Lightning Arrow",
    ruName: "Стрела молнии",
    isSupport: false,
    tags: ["Attack", "Projectile", "Lightning", "Bow"],
    attr: "dex",
    reqLevelBase: 1,
    reqStrBase: 0,
    reqDexBase: 12,
    reqIntBase: 0,
    manaCost: 12,
    castTime: 0.7,
    critChance: 7,
    damageEffectiveness: 1.35,
    projectiles: 1,
    isWeaponAttack: true,
    baseDamage: { lightning: [24, 96] },
  },
  {
    id: "poisonburst_arrow",
    name: "Poisonburst Arrow",
    ruName: "Ядовитая стрела",
    isSupport: false,
    tags: ["Attack", "Projectile", "Chaos", "Bow", "AoE"],
    attr: "dex",
    reqLevelBase: 1,
    reqStrBase: 0,
    reqDexBase: 12,
    reqIntBase: 0,
    manaCost: 13,
    castTime: 0.75,
    critChance: 6,
    damageEffectiveness: 1.15,
    projectiles: 1,
    aoeRadius: 1.6,
    isWeaponAttack: true,
    poisonChance: 1.0,
    baseDamage: { chaos: [38, 62] },
  },
  {
    id: "boneshatter",
    name: "Boneshatter",
    ruName: "Дробление костей",
    isSupport: false,
    tags: ["Attack", "Melee", "Physical", "AoE"],
    attr: "str",
    reqLevelBase: 1,
    reqStrBase: 14,
    reqDexBase: 0,
    reqIntBase: 0,
    manaCost: 15,
    castTime: 0.9,
    critChance: 6,
    damageEffectiveness: 1.65,
    aoeRadius: 2.2,
    isWeaponAttack: true,
    bleedChance: 0.35,
    baseDamage: { physical: [85, 135] },
  },
  {
    id: "tempest_flurry",
    name: "Tempest Flurry",
    ruName: "Шквал бури",
    isSupport: false,
    tags: ["Attack", "Melee", "Lightning", "Quarterstaff"],
    attr: "hybrid",
    reqLevelBase: 6,
    reqStrBase: 0,
    reqDexBase: 10,
    reqIntBase: 10,
    manaCost: 11,
    castTime: 0.55,
    critChance: 10,
    damageEffectiveness: 1.2,
    isWeaponAttack: true,
    baseDamage: { lightning: [30, 84] },
  },
  // Spirit / Aura Skills
  {
    id: "archmage",
    name: "Archmage",
    ruName: "Архимаг",
    isSupport: false,
    tags: ["Buff", "Aura", "Spirit", "Lightning"],
    attr: "int",
    reqLevelBase: 30,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 40,
    spiritCost: 100,
    isAura: true,
    mods: ["40% increased Lightning Damage", "25% increased Spell Damage"],
  },
  {
    id: "herald_of_thunder",
    name: "Herald of Thunder",
    ruName: "Вестник грома",
    isSupport: false,
    tags: ["Buff", "Aura", "Spirit", "Lightning"],
    attr: "dex",
    reqLevelBase: 10,
    reqStrBase: 0,
    reqDexBase: 18,
    reqIntBase: 12,
    spiritCost: 30,
    isAura: true,
    mods: ["20% increased Lightning Damage", "Adds 15 to 45 Lightning Damage"],
  },
  {
    id: "herald_of_ice",
    name: "Herald of Ice",
    ruName: "Вестник льда",
    isSupport: false,
    tags: ["Buff", "Aura", "Spirit", "Cold"],
    attr: "dex",
    reqLevelBase: 10,
    reqStrBase: 0,
    reqDexBase: 18,
    reqIntBase: 12,
    spiritCost: 30,
    isAura: true,
    mods: ["20% increased Cold Damage", "Adds 20 to 35 Cold Damage"],
  },
  {
    id: "grim_feast",
    name: "Grim Feast",
    ruName: "Мрачный пир",
    isSupport: false,
    tags: ["Buff", "Aura", "Spirit"],
    attr: "int",
    reqLevelBase: 10,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 22,
    spiritCost: 30,
    isAura: true,
    mods: ["25% increased maximum Energy Shield"],
  },
  {
    id: "wind_dancer",
    name: "Wind Dancer",
    ruName: "Танец ветра",
    isSupport: false,
    tags: ["Buff", "Aura", "Spirit"],
    attr: "dex",
    reqLevelBase: 10,
    reqStrBase: 0,
    reqDexBase: 22,
    reqIntBase: 0,
    spiritCost: 30,
    isAura: true,
    mods: ["35% increased Evasion Rating"],
  },
  {
    id: "blasphemy",
    name: "Blasphemy",
    ruName: "Богохульство",
    isSupport: false,
    tags: ["Buff", "Aura", "Spirit", "Curse"],
    attr: "int",
    reqLevelBase: 20,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 32,
    spiritCost: 60,
    isAura: true,
    mods: ["20% increased Spell Damage", "15% increased Chaos Damage"],
  },
  {
    id: "scavenged_plating",
    name: "Scavenged Plating",
    ruName: "Собранная броня",
    isSupport: false,
    tags: ["Buff", "Aura", "Spirit"],
    attr: "str",
    reqLevelBase: 10,
    reqStrBase: 22,
    reqDexBase: 0,
    reqIntBase: 0,
    spiritCost: 30,
    isAura: true,
    mods: ["40% increased Armour"],
  },

  // Support Gems
  {
    id: "arcane_tempo",
    name: "Arcane Tempo",
    ruName: "Чародейский ритм",
    isSupport: true,
    tags: ["Support", "Spell"],
    attr: "int",
    reqLevelBase: 1,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 0,
    supportCost: { int: 5 },
    moreSpeedPct: 25,
  },
  {
    id: "considered_casting",
    name: "Considered Casting",
    ruName: "Обдуманное сотворение",
    isSupport: true,
    tags: ["Support", "Spell"],
    attr: "int",
    reqLevelBase: 1,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 0,
    supportCost: { int: 5 },
    moreDamagePct: 40,
    moreSpeedPct: -15,
  },
  {
    id: "controlled_destruction",
    name: "Controlled Destruction",
    ruName: "Контролируемое разрушение",
    isSupport: true,
    tags: ["Support", "Spell"],
    attr: "int",
    reqLevelBase: 1,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 0,
    supportCost: { int: 5 },
    moreDamagePct: 30,
  },
  {
    id: "brutality",
    name: "Brutality",
    ruName: "Жестокость",
    isSupport: true,
    tags: ["Support", "Physical"],
    attr: "str",
    reqLevelBase: 1,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 0,
    supportCost: { str: 5 },
    moreDamagePct: 35,
  },
  {
    id: "martial_tempo",
    name: "Martial Tempo",
    ruName: "Боевой ритм",
    isSupport: true,
    tags: ["Support", "Attack"],
    attr: "dex",
    reqLevelBase: 1,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 0,
    supportCost: { dex: 5 },
    moreSpeedPct: 25,
  },
  {
    id: "scattershot",
    name: "Scattershot",
    ruName: "Залп",
    isSupport: true,
    tags: ["Support", "Projectile"],
    attr: "dex",
    reqLevelBase: 1,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 0,
    supportCost: { dex: 5 },
    addedProjectiles: 2,
    moreDamagePct: -20,
    moreSpeedPct: -20,
  },
  {
    id: "primal_armament",
    name: "Primal Armament",
    ruName: "Первобытное вооружение",
    isSupport: true,
    tags: ["Support", "Attack", "Elemental"],
    attr: "str",
    reqLevelBase: 1,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 0,
    supportCost: { str: 5 },
    moreDamagePct: 25,
  },
  {
    id: "heft",
    name: "Heft",
    ruName: "Тяжесть",
    isSupport: true,
    tags: ["Support", "Physical"],
    attr: "str",
    reqLevelBase: 1,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 0,
    supportCost: { str: 10 },
    moreDamagePct: 30,
  },
  {
    id: "inevitable_critical",
    name: "Inevitable Critical",
    ruName: "Неизбежный крит",
    isSupport: true,
    tags: ["Support", "Critical"],
    attr: "int",
    reqLevelBase: 1,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 0,
    supportCost: { int: 5 },
    addedCritPct: 4,
  },
  {
    id: "clarity",
    name: "Clarity",
    ruName: "Ясность ума",
    isSupport: true,
    tags: ["Support", "Spirit"],
    attr: "int",
    reqLevelBase: 1,
    reqStrBase: 0,
    reqDexBase: 0,
    reqIntBase: 0,
    supportCost: { int: 5 },
    spiritCost: 10,
    mods: ["30% increased Mana Regeneration Rate"],
  },
];

export type UniqueCatalogEntry = {
  id: string;
  name: string;
  baseName: string;
  slotHint: EquipSlot | "Ring" | "Weapon" | "Offhand";
  ilvl: number;
  requirements: { level?: number; str?: number; dex?: number; int?: number };
  properties: BuildItem["properties"];
  implicits?: { template: string; min: number; max: number; defaultVal: number }[];
  explicits: { template: string; min: number; max: number; defaultVal: number }[];
  knownDivergence?: string;
};

export const UNIQUE_CATALOG: UniqueCatalogEntry[] = [
  {
    id: "everlasting_gaze",
    name: "The Everlasting Gaze",
    baseName: "Azure Amulet",
    slotHint: "Amulet",
    ilvl: 75,
    requirements: { level: 48 },
    properties: {},
    implicits: [{ template: "{v}% increased Mana Regeneration Rate", min: 20, max: 30, defaultVal: 25 }],
    explicits: [
      { template: "+{v} to maximum Mana", min: 40, max: 60, defaultVal: 50 },
      { template: "{v}% increased Mana Regeneration Rate", min: 30, max: 50, defaultVal: 40 },
      { template: "+{v} to maximum Energy Shield", min: 120, max: 180, defaultVal: 150 },
    ],
  },
  {
    id: "ingenuity",
    name: "Ingenuity",
    baseName: "Utility Belt",
    slotHint: "Belt",
    ilvl: 82,
    requirements: { level: 64 },
    properties: {},
    explicits: [
      { template: "+{v} to all Attributes", min: 15, max: 25, defaultVal: 20 },
      { template: "+{v}% to all Elemental Resistances", min: 10, max: 20, defaultVal: 15 },
    ],
    knownDivergence: "Масштабирование бонусов колец Ingenuity рассчитывается приближённо в статической модели.",
  },
  {
    id: "widowhail",
    name: "Widowhail",
    baseName: "Crude Bow",
    slotHint: "Weapon1",
    ilvl: 70,
    requirements: { level: 1, dex: 15 },
    properties: { physMin: 18, physMax: 34, critChance: 5, aps: 1.25, twoHanded: true },
    explicits: [
      { template: "{v}% increased Projectile Damage", min: 150, max: 250, defaultVal: 200 },
    ],
  },
  {
    id: "ghostwrithe",
    name: "Ghostwrithe",
    baseName: "Tattered Robe",
    slotHint: "BodyArmour",
    ilvl: 65,
    requirements: { level: 24, int: 45 },
    properties: { energyShield: 165 },
    explicits: [
      { template: "+{v} to maximum Energy Shield", min: 80, max: 120, defaultVal: 100 },
      { template: "+{v}% to Chaos Resistance", min: 25, max: 35, defaultVal: 30 },
    ],
  },
  {
    id: "enfolding_dawn",
    name: "Enfolding Dawn",
    baseName: "Pilgrim Vestments",
    slotHint: "BodyArmour",
    ilvl: 50,
    requirements: { level: 12, int: 25 },
    properties: { energyShield: 80, spirit: 100 },
    explicits: [
      { template: "+{v} to Spirit", min: 80, max: 100, defaultVal: 100 },
      { template: "+{v}% to all Elemental Resistances", min: 8, max: 15, defaultVal: 12 },
    ],
  },
  {
    id: "dream_fragments",
    name: "Dream Fragments",
    baseName: "Sapphire Ring",
    slotHint: "Ring",
    ilvl: 78,
    requirements: { level: 52 },
    properties: {},
    implicits: [{ template: "+{v}% to Cold Resistance", min: 20, max: 30, defaultVal: 25 }],
    explicits: [
      { template: "{v}% increased maximum Mana", min: 15, max: 20, defaultVal: 20 },
      { template: "{v}% increased Mana Regeneration Rate", min: 30, max: 50, defaultVal: 40 },
    ],
  },
  {
    id: "pillar_of_the_caged_god",
    name: "Pillar of the Caged God",
    baseName: "Long Quarterstaff",
    slotHint: "Weapon1",
    ilvl: 60,
    requirements: { level: 16, str: 20, dex: 20, int: 20 },
    properties: { physMin: 28, physMax: 52, critChance: 10, aps: 1.4, twoHanded: true },
    explicits: [
      { template: "+{v} to Strength", min: 15, max: 30, defaultVal: 20 },
      { template: "+{v} to Dexterity", min: 15, max: 30, defaultVal: 20 },
      { template: "+{v} to Intelligence", min: 15, max: 30, defaultVal: 20 },
      { template: "{v}% increased Attack Damage", min: 40, max: 80, defaultVal: 60 },
    ],
  },
  {
    id: "wanderlust",
    name: "Wanderlust",
    baseName: "Wrapped Sandals",
    slotHint: "Boots",
    ilvl: 40,
    requirements: { level: 1 },
    properties: { energyShield: 32 },
    explicits: [
      { template: "{v}% increased Movement Speed", min: 20, max: 20, defaultVal: 20 },
      { template: "+{v} to maximum Energy Shield", min: 15, max: 25, defaultVal: 20 },
    ],
  },
];

export type BaseItemCatalogEntry = {
  baseName: string;
  slotHint: EquipSlot | "Ring" | "Weapon" | "Offhand" | "Jewel";
  properties: BuildItem["properties"];
  requirements: BuildItem["requirements"];
  implicit?: string;
};

export const BASE_ITEMS_CATALOG: BaseItemCatalogEntry[] = [
  { baseName: "Attuned Wand", slotHint: "Weapon", properties: { critChance: 9 }, requirements: { level: 65, int: 110 }, implicit: "30% increased Spell Damage" },
  { baseName: "Dualstring Bow", slotHint: "Weapon", properties: { physMin: 58, physMax: 108, critChance: 5, aps: 1.25, twoHanded: true }, requirements: { level: 65, dex: 120 }, implicit: "+1 Additional Projectile" },
  { baseName: "Gothic Quarterstaff", slotHint: "Weapon", properties: { physMin: 64, physMax: 118, critChance: 11, aps: 1.4, twoHanded: true }, requirements: { level: 65, dex: 75, int: 75 } },
  { baseName: "Cultist Greathammer", slotHint: "Weapon", properties: { physMin: 110, physMax: 175, critChance: 5, aps: 1.05, twoHanded: true }, requirements: { level: 68, str: 140 } },
  { baseName: "Broadhead Quiver", slotHint: "Offhand", properties: {}, requirements: { level: 60 }, implicit: "Adds 8 to 16 Physical Damage" },
  { baseName: "Omen Sceptre", slotHint: "Offhand", properties: { spirit: 100 }, requirements: { level: 62, str: 40, int: 85 } },
  { baseName: "Tawhoan Focus", slotHint: "Offhand", properties: { energyShield: 145 }, requirements: { level: 65, int: 115 } },
  { baseName: "Tower Shield", slotHint: "Offhand", properties: { armour: 380, block: 26 }, requirements: { level: 65, str: 120 } },
  { baseName: "Hunter Hood", slotHint: "Helm", properties: { evasion: 220 }, requirements: { level: 65, dex: 95 } },
  { baseName: "Kamasan Tiara", slotHint: "Helm", properties: { energyShield: 160 }, requirements: { level: 65, int: 95 } },
  { baseName: "Conqueror Plate", slotHint: "BodyArmour", properties: { armour: 650 }, requirements: { level: 68, str: 130 } },
  { baseName: "Scout's Vest", slotHint: "BodyArmour", properties: { evasion: 540 }, requirements: { level: 66, dex: 120 } },
  { baseName: "Hexer's Robe", slotHint: "BodyArmour", properties: { energyShield: 360 }, requirements: { level: 68, int: 130 } },
  { baseName: "Plate Gauntlets", slotHint: "Gloves", properties: { armour: 190 }, requirements: { level: 60, str: 80 } },
  { baseName: "Sirenscale Gloves", slotHint: "Gloves", properties: { evasion: 140, energyShield: 75 }, requirements: { level: 64, dex: 55, int: 55 } },
  { baseName: "Drakeskin Boots", slotHint: "Boots", properties: { evasion: 210 }, requirements: { level: 64, dex: 90 } },
  { baseName: "Jade Amulet", slotHint: "Amulet", properties: {}, requirements: { level: 40 }, implicit: "+15 to Dexterity" },
  { baseName: "Solar Amulet", slotHint: "Amulet", properties: {}, requirements: { level: 52 }, implicit: "+15 to Spirit" },
  { baseName: "Ruby Ring", slotHint: "Ring", properties: {}, requirements: { level: 24 }, implicit: "+25% to Fire Resistance" },
  { baseName: "Sapphire Ring", slotHint: "Ring", properties: {}, requirements: { level: 24 }, implicit: "+25% to Cold Resistance" },
  { baseName: "Topaz Ring", slotHint: "Ring", properties: {}, requirements: { level: 24 }, implicit: "+25% to Lightning Resistance" },
  { baseName: "Heavy Belt", slotHint: "Belt", properties: {}, requirements: { level: 40 }, implicit: "+25 to Strength" },
  { baseName: "Sapphire Jewel", slotHint: "Jewel", properties: {}, requirements: {} },
];

export const RUNE_CATALOG: { id: string; name: string; mod: string }[] = [
  { id: "iron_rune", name: "Железная руна", mod: "20% increased Physical Damage" },
  { id: "storm_rune", name: "Руна бури", mod: "+12% to Lightning Resistance" },
  { id: "desert_rune", name: "Руна пустыни", mod: "+12% to Fire Resistance" },
  { id: "glacial_rune", name: "Ледяная руна", mod: "+12% to Cold Resistance" },
  { id: "soul_core_life", name: "Ядро души (Здоровье)", mod: "+25 to maximum Life" },
  { id: "soul_core_spirit", name: "Ядро души (Дух)", mod: "+15 to Spirit" },
  { id: "soul_core_es", name: "Ядро души (Энергощит)", mod: "15% increased maximum Energy Shield" },
];

export const CONSTRUCTOR_MOD_TEMPLATES: {
  id: string;
  label: string;
  template: string;
  tiers: { tier: number; min: number; max: number }[];
}[] = [
  { id: "life", label: "Максимум здоровья", template: "+{v} to maximum Life", tiers: [{ tier: 1, min: 100, max: 130 }, { tier: 2, min: 75, max: 99 }, { tier: 3, min: 50, max: 74 }] },
  { id: "mana", label: "Максимум маны", template: "+{v} to maximum Mana", tiers: [{ tier: 1, min: 90, max: 120 }, { tier: 2, min: 60, max: 89 }, { tier: 3, min: 35, max: 59 }] },
  { id: "es", label: "Энергощит (плоский)", template: "+{v} to maximum Energy Shield", tiers: [{ tier: 1, min: 70, max: 100 }, { tier: 2, min: 45, max: 69 }, { tier: 3, min: 25, max: 44 }] },
  { id: "spirit", label: "Дух", template: "+{v} to Spirit", tiers: [{ tier: 1, min: 45, max: 60 }, { tier: 2, min: 30, max: 44 }, { tier: 3, min: 15, max: 29 }] },
  { id: "str", label: "Сила", template: "+{v} to Strength", tiers: [{ tier: 1, min: 30, max: 40 }, { tier: 2, min: 20, max: 29 }, { tier: 3, min: 10, max: 19 }] },
  { id: "dex", label: "Ловкость", template: "+{v} to Dexterity", tiers: [{ tier: 1, min: 30, max: 40 }, { tier: 2, min: 20, max: 29 }, { tier: 3, min: 10, max: 19 }] },
  { id: "int", label: "Интеллект", template: "+{v} to Intelligence", tiers: [{ tier: 1, min: 30, max: 40 }, { tier: 2, min: 20, max: 29 }, { tier: 3, min: 10, max: 19 }] },
  { id: "fire_res", label: "Сопротивление огню", template: "+{v}% to Fire Resistance", tiers: [{ tier: 1, min: 36, max: 45 }, { tier: 2, min: 26, max: 35 }, { tier: 3, min: 16, max: 25 }] },
  { id: "cold_res", label: "Сопротивление холоду", template: "+{v}% to Cold Resistance", tiers: [{ tier: 1, min: 36, max: 45 }, { tier: 2, min: 26, max: 35 }, { tier: 3, min: 16, max: 25 }] },
  { id: "light_res", label: "Сопротивление молнии", template: "+{v}% to Lightning Resistance", tiers: [{ tier: 1, min: 36, max: 45 }, { tier: 2, min: 26, max: 35 }, { tier: 3, min: 16, max: 25 }] },
  { id: "chaos_res", label: "Сопротивление хаосу", template: "+{v}% to Chaos Resistance", tiers: [{ tier: 1, min: 23, max: 30 }, { tier: 2, min: 16, max: 22 }, { tier: 3, min: 10, max: 15 }] },
  { id: "spell_dmg", label: "Урон чар (%)", template: "{v}% increased Spell Damage", tiers: [{ tier: 1, min: 70, max: 95 }, { tier: 2, min: 45, max: 69 }, { tier: 3, min: 25, max: 44 }] },
  { id: "phys_dmg", label: "Физический урон (%)", template: "{v}% increased Physical Damage", tiers: [{ tier: 1, min: 110, max: 140 }, { tier: 2, min: 75, max: 109 }, { tier: 3, min: 40, max: 74 }] },
  { id: "elem_dmg", label: "Урон от стихий (%)", template: "{v}% increased Elemental Damage", tiers: [{ tier: 1, min: 45, max: 65 }, { tier: 2, min: 28, max: 44 }, { tier: 3, min: 15, max: 27 }] },
  { id: "cast_speed", label: "Скорость сотворения чар (%)", template: "{v}% increased Cast Speed", tiers: [{ tier: 1, min: 18, max: 25 }, { tier: 2, min: 12, max: 17 }, { tier: 3, min: 6, max: 11 }] },
  { id: "atk_speed", label: "Скорость атаки (%)", template: "{v}% increased Attack Speed", tiers: [{ tier: 1, min: 18, max: 25 }, { tier: 2, min: 12, max: 17 }, { tier: 3, min: 6, max: 11 }] },
  { id: "crit_chance", label: "Шанс крит. удара (%)", template: "{v}% increased Critical Hit Chance", tiers: [{ tier: 1, min: 30, max: 45 }, { tier: 2, min: 18, max: 29 }, { tier: 3, min: 10, max: 17 }] },
  { id: "crit_bonus", label: "Бонус крит. урона (%)", template: "+{v}% to Critical Damage Bonus", tiers: [{ tier: 1, min: 28, max: 38 }, { tier: 2, min: 18, max: 27 }, { tier: 3, min: 10, max: 17 }] },
  { id: "ms", label: "Скорость передвижения (%)", template: "{v}% increased Movement Speed", tiers: [{ tier: 1, min: 30, max: 35 }, { tier: 2, min: 20, max: 25 }, { tier: 3, min: 10, max: 15 }] },
];

export function findClass(classIdOrName: string): ClassDef {
  const norm = classIdOrName.trim().toLowerCase();
  return (
    POE2_CLASSES.find(
      (c) =>
        c.id === norm ||
        c.name.toLowerCase() === norm ||
        c.ruName.toLowerCase() === norm ||
        c.ascendancies.some(
          (a) =>
            a.id === norm ||
            a.name.toLowerCase() === norm ||
            a.ruName.toLowerCase() === norm,
        ),
    ) ?? POE2_CLASSES[0]
  );
}

export function findAscendancy(
  classDef: ClassDef,
  ascName?: string,
): string {
  if (!ascName) return "";
  const norm = ascName.trim().toLowerCase();
  const hit = classDef.ascendancies.find(
    (a) =>
      a.id === norm ||
      a.name.toLowerCase() === norm ||
      a.ruName.toLowerCase() === norm,
  );
  return hit?.id ?? "";
}

export function findGem(gemIdOrName: string): GemCatalogEntry | undefined {
  const norm = gemIdOrName.trim().toLowerCase();
  return GEM_CATALOG.find(
    (g) =>
      g.id === norm ||
      g.name.toLowerCase() === norm ||
      g.ruName.toLowerCase() === norm,
  );
}

export function findPassiveNode(id: number): PassiveNodeDef | undefined {
  return PASSIVE_NODES.find((n) => n.id === id);
}

export function buildCatalogPatchVersion(): string {
  return CURRENT_GAME_PATCH;
}

export function candidateSlotsForItem(item: Pick<BuildItem, "slotHint" | "baseName">): EquipSlot[] {
  if (item.slotHint === "Ring") return ["Ring1", "Ring2"];
  if (item.slotHint === "Weapon") return ["Weapon1", "Weapon2"];
  if (item.slotHint === "Offhand") return ["Offhand1", "Offhand2"];
  if (
    item.slotHint &&
    item.slotHint !== "Jewel"
  ) {
    return [item.slotHint];
  }
  const b = item.baseName.toLowerCase();
  if (/\bring\b/.test(b)) return ["Ring1", "Ring2"];
  if (/\bamulet\b/.test(b)) return ["Amulet"];
  if (/\bbelt\b/.test(b)) return ["Belt"];
  if (/\b(?:boots|greaves|sandals|slippers)\b/.test(b)) return ["Boots"];
  if (/\b(?:gloves|gauntlets|mitts|bracers)\b/.test(b)) return ["Gloves"];
  if (/\b(?:helm|hood|tiara|crown|cap|mask|circlet|burgonet)\b/.test(b)) return ["Helm"];
  if (/\b(?:armour|plate|vest|robe|coat|garb|regalia|brigandine|vestments|cuirass|jacket)\b/.test(b))
    return ["BodyArmour"];
  if (/\b(?:quiver|shield|focus|buckler|sceptre)\b/.test(b)) return ["Offhand1", "Offhand2"];
  return ["Weapon1", "Weapon2"];
}

export function buildUniqueItem(
  entry: UniqueCatalogEntry,
  rolls?: Record<number, number>,
): BuildItem {
  return {
    id: `uniq-${entry.id}-${Date.now()}`,
    name: entry.name,
    baseName: entry.baseName,
    slotHint: entry.slotHint,
    rarity: "Unique",
    ilvl: entry.ilvl,
    quality: 0,
    corrupted: false,
    sockets: 0,
    runes: [],
    implicits: (entry.implicits ?? []).map((m) => ({
      text: m.template.replace("{v}", String(m.defaultVal)),
      value: m.defaultVal,
      min: m.min,
      max: m.max,
      kind: "implicit",
    })),
    explicits: entry.explicits.map((m, i) => {
      const val = rolls?.[i] ?? m.defaultVal;
      return {
        text: m.template.replace("{v}", String(val)),
        value: val,
        min: m.min,
        max: m.max,
        kind: "explicit",
      };
    }),
    enchants: [],
    fractured: [],
    properties: { ...entry.properties },
    requirements: { ...entry.requirements },
    source: "unique",
  };
}
