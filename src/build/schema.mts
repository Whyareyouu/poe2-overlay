import { z } from "zod";

export const CURRENT_GAME_PATCH = "0.3.0";

export const EQUIP_SLOTS = [
  "Weapon1",
  "Offhand1",
  "Weapon2",
  "Offhand2",
  "Helm",
  "BodyArmour",
  "Gloves",
  "Boots",
  "Amulet",
  "Ring1",
  "Ring2",
  "Belt",
] as const;

export type EquipSlot = (typeof EQUIP_SLOTS)[number];

export const SLOT_LABELS: Record<EquipSlot, string> = {
  Weapon1: "Оружие 1",
  Offhand1: "Левая рука 1",
  Weapon2: "Оружие 2",
  Offhand2: "Левая рука 2",
  Helm: "Шлем",
  BodyArmour: "Нагрудник",
  Gloves: "Перчатки",
  Boots: "Обувь",
  Amulet: "Амулет",
  Ring1: "Кольцо 1",
  Ring2: "Кольцо 2",
  Belt: "Пояс",
};

export type ItemRarity = "Normal" | "Magic" | "Rare" | "Unique";

export type ItemMod = {
  text: string;
  tier?: number;
  value?: number;
  min?: number;
  max?: number;
  kind?: "implicit" | "explicit" | "rune" | "enchant" | "fractured" | "corrupted";
};

export type ItemProperties = {
  armour?: number;
  evasion?: number;
  energyShield?: number;
  spirit?: number;
  block?: number;
  physMin?: number;
  physMax?: number;
  fireMin?: number;
  fireMax?: number;
  coldMin?: number;
  coldMax?: number;
  lightningMin?: number;
  lightningMax?: number;
  chaosMin?: number;
  chaosMax?: number;
  critChance?: number;
  aps?: number;
  twoHanded?: boolean;
};

export type ItemRequirements = {
  level?: number;
  str?: number;
  dex?: number;
  int?: number;
};

export type BuildItem = {
  id: string;
  name: string;
  baseName: string;
  baseId?: string;
  slotHint?: EquipSlot | "Ring" | "Weapon" | "Offhand" | "Jewel";
  rarity: ItemRarity;
  ilvl: number;
  quality: number;
  corrupted: boolean;
  sockets: number;
  runes: string[];
  implicits: ItemMod[];
  explicits: ItemMod[];
  enchants: ItemMod[];
  fractured: ItemMod[];
  properties: ItemProperties;
  requirements: ItemRequirements;
  rawText?: string;
  source?:
    | "constructor"
    | "unique"
    | "clipboard"
    | "trade"
    | "craft"
    | "account"
    | "pob2";
  icon?: string;
};

export type PendingRangeField = {
  id: string;
  label: string;
  template: string;
  min: number;
  max: number;
  value?: number;
};

export type TryOnRequest = {
  item: BuildItem;
  source: "trade" | "craft" | "clipboard";
  candidateSlots: EquipSlot[];
  pendingRanges?: PendingRangeField[];
};

export type PassiveTreeSet = {
  id: string;
  name: string;
  classId: string;
  ascendancyId: string;
  allocatedNodeIds: number[];
  jewels: Record<string, BuildItem>;
  treeVersion: string;
};

export type EquipmentSet = {
  id: string;
  name: string;
  activeWeaponSet: 1 | 2;
  slots: Record<EquipSlot, BuildItem | null>;
};

export type GemInstance = {
  id: string;
  gemId: string;
  name: string;
  level: number;
  quality: number;
  enabled: boolean;
  isSupport: boolean;
};

export type SkillGroup = {
  id: string;
  label: string;
  enabled: boolean;
  includeInFullDps: boolean;
  slot?: EquipSlot;
  mainGem: GemInstance;
  supports: GemInstance[];
};

export type SkillSet = {
  id: string;
  name: string;
  groups: SkillGroup[];
};

export type BuildConfig = {
  id: string;
  name: string;
  treeId: string | null;
  equipmentId: string | null;
  skillSetId: string | null;
};

export type MissingDataFlags = {
  passiveTree?: boolean;
  skills?: boolean;
  equipment?: boolean;
  jewels?: boolean;
};

export type BuildDocument = {
  schema: 1;
  id: string;
  name: string;
  patchVersion: string;
  source: "scratch" | "account" | "pob2";
  classId: string;
  level: number;
  campaignRewards: string[];
  trees: PassiveTreeSet[];
  lastTreeByClass: Record<string, string>;
  equipmentSets: EquipmentSet[];
  skillSets: SkillSet[];
  configs: BuildConfig[];
  activeConfigId: string | null;
  activeTreeId: string | null;
  activeEquipmentId: string | null;
  activeSkillSetId: string | null;
  selectedSkillGroupId: string | null;
  missingData: MissingDataFlags;
  createdAt: number;
  updatedAt: number;
};

export type WraeclastBuildFile = {
  format: "wraeclast-lens-build";
  schema: 1;
  exportedAt: number;
  build: BuildDocument;
};

export type BuildSummary = {
  id: string;
  name: string;
  classId: string;
  level: number;
  patchVersion: string;
  hasDraft: boolean;
  createdAt: number;
  updatedAt: number;
};

export type RequirementIssue = {
  targetType: "item" | "skill" | "support";
  targetId: string;
  targetName: string;
  slot?: EquipSlot;
  groupId?: string;
  reason: string;
  deficits: {
    level?: number;
    str?: number;
    dex?: number;
    int?: number;
  };
};

export type SpiritReservationEntry = {
  groupId: string;
  skillName: string;
  cost: number;
  enabled: boolean;
};

export type SpiritStatus = {
  total: number;
  reserved: number;
  available: number;
  deficit: number;
  entries: SpiritReservationEntry[];
};

export type DamageRange = {
  min: number;
  max: number;
};

export type DamageBreakdown = {
  physical: DamageRange;
  fire: DamageRange;
  cold: DamageRange;
  lightning: DamageRange;
  chaos: DamageRange;
};

export type MinionActionStats = {
  name: string;
  dps: number;
  averageHit: number;
  attacksPerSecond: number;
  critChance: number;
  count: number;
};

export type SkillCalcResult = {
  groupId: string;
  gemId: string;
  name: string;
  active: boolean;
  inactiveReason?: string;
  enabled: boolean;
  includeInFullDps: boolean;
  isAura: boolean;
  isManual: boolean;
  isMinion: boolean;
  spiritCost: number;
  manaCost: number;
  totalDps: number;
  hitDps: number;
  igniteDps: number;
  bleedDps: number;
  poisonDps: number;
  averageHit: number;
  usesPerSecond: number;
  castTime: number;
  critChance: number;
  critBonus: number;
  hitChance: number;
  projectiles: number;
  aoeRadius: number;
  damage: DamageBreakdown;
  minionActions?: MinionActionStats[];
  activeSupports: string[];
  disabledSupports: { id: string; name: string; reason: string }[];
  approximate?: boolean;
  approximateReason?: string;
};

export type CharacterStats = {
  life: number;
  lifeRegen: number;
  mana: number;
  manaRegen: number;
  energyShield: number;
  esRechargeRate: number;
  spiritTotal: number;
  spiritReserved: number;
  spiritAvailable: number;
  str: number;
  dex: number;
  int: number;
  armour: number;
  physDamageReduction: number;
  evasion: number;
  evadeChance: number;
  blockChance: number;
  stunThreshold: number;
  ailmentThreshold: number;
  fireRes: number;
  fireResUncapped: number;
  fireResMax: number;
  coldRes: number;
  coldResUncapped: number;
  coldResMax: number;
  lightningRes: number;
  lightningResUncapped: number;
  lightningResMax: number;
  chaosRes: number;
  chaosResUncapped: number;
  chaosResMax: number;
  movementSpeed: number;
  globalCritChance: number;
  globalCritBonus: number;
  attackSpeedMod: number;
  castSpeedMod: number;
  accuracy: number;
  itemRarity: number;
  charmSlots: number;
  passivePointsUsed: number;
  passivePointsTotal: number;
};

export type FullDpsResult = {
  totalDps: number;
  directDps: number;
  igniteDps: number;
  bleedDps: number;
  poisonDps: number;
  includedGroupIds: string[];
  timeConflictWarning?: string;
  approximate?: boolean;
  approximateReason?: string;
};

export type StatDelta = {
  before: number;
  after: number;
  diff: number;
  percent: number | null;
  approximate?: boolean;
};

export type CalcDiff = {
  stats: Partial<Record<keyof CharacterStats, StatDelta>>;
  skills: Record<string, StatDelta>;
  fullDps?: StatDelta;
};

export type ApproximateNotice = {
  mechanic: string;
  reason: string;
  affectedStats: (keyof CharacterStats)[];
  affectedSkillIds: string[];
};

export type CalcResult = {
  engine: "builtin-static" | "pob2-luajit";
  patchVersion: string;
  blocked: boolean;
  blockReasons: string[];
  missingData: MissingDataFlags;
  missingSets: { tree?: boolean; equipment?: boolean; skills?: boolean };
  spirit: SpiritStatus;
  requirementIssues: RequirementIssue[];
  supportAttributeDeficits: { str: number; dex: number; int: number };
  stats?: CharacterStats;
  skills: SkillCalcResult[];
  fullDps?: FullDpsResult;
  approximations: ApproximateNotice[];
  diff?: CalcDiff;
};

export type PatchMigrationReport = {
  sourceBuildId: string;
  migratedBuildId: string;
  fromPatch: string;
  toPatch: string;
  changes: {
    treeId: string;
    treeName: string;
    removedNodeIds: number[];
    refundedPoints: number;
    affectedConfigs: string[];
  }[];
};

export type BuildEngineStatus = {
  currentPatch: string;
  engineKind: "builtin-static" | "pob2-luajit";
  updateAvailable?: {
    patch: string;
    sha256: string;
    notes?: string;
  };
  canRollback: boolean;
  previousPatch?: string;
  lastCheckError?: string;
};

export const wraeclastBuildFileSchema = z.object({
  format: z.literal("wraeclast-lens-build"),
  schema: z.literal(1),
  exportedAt: z.number(),
  build: z.any(),
});

export function emptySlots(): Record<EquipSlot, BuildItem | null> {
  return {
    Weapon1: null,
    Offhand1: null,
    Weapon2: null,
    Offhand2: null,
    Helm: null,
    BodyArmour: null,
    Gloves: null,
    Boots: null,
    Amulet: null,
    Ring1: null,
    Ring2: null,
    Belt: null,
  };
}
