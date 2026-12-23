import {
  EQUIP_SLOTS,
  type ApproximateNotice,
  type BuildDocument,
  type BuildItem,
  type CalcDiff,
  type CalcResult,
  type CharacterStats,
  type DamageBreakdown,
  type EquipSlot,
  type FullDpsResult,
  type RequirementIssue,
  type SkillCalcResult,
  type SpiritReservationEntry,
  type StatDelta,
} from "./schema.mts";
import {
  CAMPAIGN_REWARDS,
  UNIQUE_CATALOG,
  findClass,
  findGem,
  findPassiveNode,
} from "./catalog.mts";

type ModBucket = {
  flatLife: number;
  incLife: number;
  flatLifeRegen: number;
  flatMana: number;
  incMana: number;
  incManaRegen: number;
  flatEs: number;
  incEs: number;
  flatSpirit: number;
  str: number;
  dex: number;
  int: number;
  flatArmour: number;
  incArmour: number;
  flatEvasion: number;
  incEvasion: number;
  blockChance: number;
  fireRes: number;
  coldRes: number;
  lightningRes: number;
  chaosRes: number;
  maxFireRes: number;
  maxColdRes: number;
  maxLightningRes: number;
  maxChaosRes: number;
  movementSpeed: number;
  incPhysDmg: number;
  incFireDmg: number;
  incColdDmg: number;
  incLightningDmg: number;
  incChaosDmg: number;
  incElemDmg: number;
  incSpellDmg: number;
  incAttackDmg: number;
  incProjDmg: number;
  incMinionDmg: number;
  incPoisonDmg: number;
  incAttackSpeed: number;
  incCastSpeed: number;
  incCritChance: number;
  critBonus: number;
  addPhysMin: number;
  addPhysMax: number;
  addFireMin: number;
  addFireMax: number;
  addColdMin: number;
  addColdMax: number;
  addLightMin: number;
  addLightMax: number;
  addChaosMin: number;
  addChaosMax: number;
  addProjectiles: number;
  accuracy: number;
  itemRarity: number;
  incStunThreshold: number;
  incAilmentThreshold: number;
  bonusPassivePoints: number;
};

function emptyBucket(): ModBucket {
  return {
    flatLife: 0,
    incLife: 0,
    flatLifeRegen: 0,
    flatMana: 0,
    incMana: 0,
    incManaRegen: 0,
    flatEs: 0,
    incEs: 0,
    flatSpirit: 0,
    str: 0,
    dex: 0,
    int: 0,
    flatArmour: 0,
    incArmour: 0,
    flatEvasion: 0,
    incEvasion: 0,
    blockChance: 0,
    fireRes: 0,
    coldRes: 0,
    lightningRes: 0,
    chaosRes: 0,
    maxFireRes: 0,
    maxColdRes: 0,
    maxLightningRes: 0,
    maxChaosRes: 0,
    movementSpeed: 0,
    incPhysDmg: 0,
    incFireDmg: 0,
    incColdDmg: 0,
    incLightningDmg: 0,
    incChaosDmg: 0,
    incElemDmg: 0,
    incSpellDmg: 0,
    incAttackDmg: 0,
    incProjDmg: 0,
    incMinionDmg: 0,
    incPoisonDmg: 0,
    incAttackSpeed: 0,
    incCastSpeed: 0,
    incCritChance: 0,
    critBonus: 0,
    addPhysMin: 0,
    addPhysMax: 0,
    addFireMin: 0,
    addFireMax: 0,
    addColdMin: 0,
    addColdMax: 0,
    addLightMin: 0,
    addLightMax: 0,
    addChaosMin: 0,
    addChaosMax: 0,
    addProjectiles: 0,
    accuracy: 0,
    itemRarity: 0,
    incStunThreshold: 0,
    incAilmentThreshold: 0,
    bonusPassivePoints: 0,
  };
}

/**
 * Temporary/conditional combat effects are intentionally excluded from the static model.
 */
const CONDITIONAL_PATTERNS = [
  /\bon kill\b/i,
  /\brecently\b/i,
  /\bwhile flask\b/i,
  /\bif you(?:'ve| have)\b/i,
  /\bagainst\b/i,
  /\bon hit\b/i,
  /\bper power charge\b/i,
  /\bper frenzy charge\b/i,
  /\bper endurance charge\b/i,
  /\bwhile stationary\b/i,
  /\bwhile moving\b/i,
];

export function isTemporaryCombatMod(text: string): boolean {
  return CONDITIONAL_PATTERNS.some((re) => re.test(text));
}

function applyModLine(b: ModBucket, rawLine: string) {
  const line = rawLine.trim();
  if (!line || isTemporaryCombatMod(line)) return;

  let m: RegExpMatchArray | null;
  if ((m = line.match(/^\+?(\d+)\s+to maximum Life$/i))) {
    b.flatLife += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased maximum Life$/i))) {
    b.incLife += Number(m[1]);
  } else if ((m = line.match(/^Regenerate\s+([\d.]+)\s+Life per second$/i))) {
    b.flatLifeRegen += Number(m[1]);
  } else if ((m = line.match(/^\+?(\d+)\s+to maximum Mana$/i))) {
    b.flatMana += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased maximum Mana$/i))) {
    b.incMana += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Mana Regeneration Rate$/i))) {
    b.incManaRegen += Number(m[1]);
  } else if ((m = line.match(/^\+?(\d+)\s+to maximum Energy Shield$/i))) {
    b.flatEs += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased (?:maximum )?Energy Shield$/i))) {
    b.incEs += Number(m[1]);
  } else if ((m = line.match(/^\+?(\d+)\s+to Spirit$/i))) {
    b.flatSpirit += Number(m[1]);
  } else if ((m = line.match(/^\+?(\d+)\s+to Strength$/i))) {
    b.str += Number(m[1]);
  } else if ((m = line.match(/^\+?(\d+)\s+to Dexterity$/i))) {
    b.dex += Number(m[1]);
  } else if ((m = line.match(/^\+?(\d+)\s+to Intelligence$/i))) {
    b.int += Number(m[1]);
  } else if ((m = line.match(/^\+?(\d+)\s+to all Attributes$/i))) {
    const v = Number(m[1]);
    b.str += v;
    b.dex += v;
    b.int += v;
  } else if ((m = line.match(/^\+?(\d+)\s+to Armour$/i))) {
    b.flatArmour += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Armour$/i))) {
    b.incArmour += Number(m[1]);
  } else if ((m = line.match(/^\+?(\d+)\s+to Evasion(?: Rating)?$/i))) {
    b.flatEvasion += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Evasion(?: Rating)?$/i))) {
    b.incEvasion += Number(m[1]);
  } else if ((m = line.match(/^\+?(\d+)%\s+to Block Chance$/i))) {
    b.blockChance += Number(m[1]);
  } else if ((m = line.match(/^\+?(-?\d+)%\s+to Fire Resistance$/i))) {
    b.fireRes += Number(m[1]);
  } else if ((m = line.match(/^\+?(-?\d+)%\s+to Cold Resistance$/i))) {
    b.coldRes += Number(m[1]);
  } else if ((m = line.match(/^\+?(-?\d+)%\s+to Lightning Resistance$/i))) {
    b.lightningRes += Number(m[1]);
  } else if ((m = line.match(/^\+?(-?\d+)%\s+to Chaos Resistance$/i))) {
    b.chaosRes += Number(m[1]);
  } else if ((m = line.match(/^\+?(-?\d+)%\s+to all Elemental Resistances$/i))) {
    const v = Number(m[1]);
    b.fireRes += v;
    b.coldRes += v;
    b.lightningRes += v;
  } else if ((m = line.match(/^\+?(\d+)%\s+to maximum Fire Resistance$/i))) {
    b.maxFireRes += Number(m[1]);
  } else if ((m = line.match(/^\+?(\d+)%\s+to maximum Cold Resistance$/i))) {
    b.maxColdRes += Number(m[1]);
  } else if ((m = line.match(/^\+?(\d+)%\s+to maximum Lightning Resistance$/i))) {
    b.maxLightningRes += Number(m[1]);
  } else if ((m = line.match(/^\+?(\d+)%\s+to maximum Chaos Resistance$/i))) {
    b.maxChaosRes += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Movement Speed$/i))) {
    b.movementSpeed += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Physical Damage$/i))) {
    b.incPhysDmg += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Fire Damage$/i))) {
    b.incFireDmg += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Cold Damage$/i))) {
    b.incColdDmg += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Lightning Damage$/i))) {
    b.incLightningDmg += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Chaos Damage$/i))) {
    b.incChaosDmg += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Elemental Damage$/i))) {
    b.incElemDmg += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Spell Damage$/i))) {
    b.incSpellDmg += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Attack Damage$/i))) {
    b.incAttackDmg += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Projectile Damage$/i))) {
    b.incProjDmg += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Minion Damage$/i))) {
    b.incMinionDmg += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Poison Damage$/i))) {
    b.incPoisonDmg += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Attack Speed$/i))) {
    b.incAttackSpeed += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Cast Speed$/i))) {
    b.incCastSpeed += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Attack and Cast Speed$/i))) {
    const v = Number(m[1]);
    b.incAttackSpeed += v;
    b.incCastSpeed += v;
  } else if ((m = line.match(/^(\d+)%\s+increased Critical (?:Hit|Strike) Chance$/i))) {
    b.incCritChance += Number(m[1]);
  } else if ((m = line.match(/^\+?(\d+)%\s+to Critical Damage Bonus$/i))) {
    b.critBonus += Number(m[1]);
  } else if ((m = line.match(/^Adds (\d+) to (\d+) Physical Damage/i))) {
    b.addPhysMin += Number(m[1]);
    b.addPhysMax += Number(m[2]);
  } else if ((m = line.match(/^Adds (\d+) to (\d+) Fire Damage/i))) {
    b.addFireMin += Number(m[1]);
    b.addFireMax += Number(m[2]);
  } else if ((m = line.match(/^Adds (\d+) to (\d+) Cold Damage/i))) {
    b.addColdMin += Number(m[1]);
    b.addColdMax += Number(m[2]);
  } else if ((m = line.match(/^Adds (\d+) to (\d+) Lightning Damage/i))) {
    b.addLightMin += Number(m[1]);
    b.addLightMax += Number(m[2]);
  } else if ((m = line.match(/^Adds (\d+) to (\d+) Chaos Damage/i))) {
    b.addChaosMin += Number(m[1]);
    b.addChaosMax += Number(m[2]);
  } else if ((m = line.match(/^\+?(\d+)\s+Additional Projectiles?$/i))) {
    b.addProjectiles += Number(m[1]);
  } else if ((m = line.match(/^\+?(\d+)\s+to Accuracy Rating$/i))) {
    b.accuracy += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Rarity of Items found$/i))) {
    b.itemRarity += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Stun Threshold$/i))) {
    b.incStunThreshold += Number(m[1]);
  } else if ((m = line.match(/^(\d+)%\s+increased Ailment Threshold$/i))) {
    b.incAilmentThreshold += Number(m[1]);
  } else if ((m = line.match(/^\+?(\d+)\s+Passive Skill Points?$/i))) {
    b.bonusPassivePoints += Number(m[1]);
  }
}

function collectItemMods(item: BuildItem): string[] {
  return [
    ...item.implicits.map((m) => m.text),
    ...item.fractured.map((m) => m.text),
    ...item.explicits.map((m) => m.text),
    ...item.enchants.map((m) => m.text),
    ...item.runes,
  ];
}

function formatDeficitReason(deficits: {
  level?: number;
  str?: number;
  dex?: number;
  int?: number;
}): string {
  const parts: string[] = [];
  if (deficits.level && deficits.level > 0)
    parts.push(`нужен ещё ${deficits.level} ур.`);
  if (deficits.str && deficits.str > 0)
    parts.push(`не хватает ${deficits.str} силы`);
  if (deficits.dex && deficits.dex > 0)
    parts.push(`не хватает ${deficits.dex} ловкости`);
  if (deficits.int && deficits.int > 0)
    parts.push(`не хватает ${deficits.int} интеллекта`);
  if (!parts.length) return "";
  const joined = parts.join(", ");
  return joined[0].toUpperCase() + joined.slice(1);
}

function checkReqs(
  reqs: { level?: number; str?: number; dex?: number; int?: number },
  avail: { level: number; str: number; dex: number; int: number },
) {
  const deficits: { level?: number; str?: number; dex?: number; int?: number } =
    {};
  if (reqs.level && avail.level < reqs.level)
    deficits.level = reqs.level - avail.level;
  if (reqs.str && avail.str < reqs.str) deficits.str = reqs.str - avail.str;
  if (reqs.dex && avail.dex < reqs.dex) deficits.dex = reqs.dex - avail.dex;
  if (reqs.int && avail.int < reqs.int) deficits.int = reqs.int - avail.int;
  const ok =
    !deficits.level && !deficits.str && !deficits.dex && !deficits.int;
  return { ok, deficits, reason: formatDeficitReason(deficits) };
}

function gemRequirements(gemId: string, level: number) {
  const cat = findGem(gemId);
  if (!cat) return { level: 1, str: 0, dex: 0, int: 0 };
  const scale = Math.max(0, level - 1);
  return {
    level: Math.min(90, cat.reqLevelBase + scale * 3),
    str: cat.reqStrBase > 0 ? cat.reqStrBase + scale * 5 : 0,
    dex: cat.reqDexBase > 0 ? cat.reqDexBase + scale * 5 : 0,
    int: cat.reqIntBase > 0 ? cat.reqIntBase + scale * 5 : 0,
  };
}

function round1(n: number): number {
  return Math.round(n * 10) / 10;
}

export function calculateBuild(
  build: BuildDocument,
  previousValid?: CalcResult,
): CalcResult {
  const blockReasons: string[] = [];
  const missingSets: { tree?: boolean; equipment?: boolean; skills?: boolean } =
    {};

  // 1. Check incomplete account import data
  if (build.missingData.passiveTree) {
    blockReasons.push("Не хватает данных дерева пассивных навыков (импорт из аккаунта).");
  }
  if (build.missingData.equipment) {
    blockReasons.push("Не хватает данных об экипировке (импорт из аккаунта).");
  }
  if (build.missingData.skills) {
    blockReasons.push("Не хватает данных об умениях и камнях (импорт из аккаунта).");
  }
  if (build.missingData.jewels) {
    blockReasons.push("Не хватает данных о самоцветах (импорт из аккаунта).");
  }

  // 2. Check active sets exist
  const tree = build.trees.find((t) => t.id === build.activeTreeId) ?? null;
  const eqSet =
    build.equipmentSets.find((e) => e.id === build.activeEquipmentId) ?? null;
  const skillSet =
    build.skillSets.find((s) => s.id === build.activeSkillSetId) ?? null;

  if (!tree) {
    missingSets.tree = true;
    blockReasons.push("Выберите дерево пассивных навыков.");
  }
  if (!eqSet) {
    missingSets.equipment = true;
    blockReasons.push("Выберите комплект экипировки.");
  }
  if (!skillSet) {
    missingSets.skills = true;
    blockReasons.push("Выберите набор камней.");
  }

  if (blockReasons.length > 0 || !tree || !eqSet || !skillSet) {
    return {
      engine: "builtin-static",
      patchVersion: build.patchVersion,
      blocked: true,
      blockReasons,
      missingData: { ...build.missingData },
      missingSets,
      spirit: { total: 0, reserved: 0, available: 0, deficit: 0, entries: [] },
      requirementIssues: [],
      supportAttributeDeficits: { str: 0, dex: 0, int: 0 },
      skills: [],
      approximations: [],
    };
  }

  const cls = findClass(build.classId);

  // Base bucket from tree, campaign rewards, jewels (always active)
  const baseBucket = emptyBucket();
  baseBucket.str += cls.baseStr;
  baseBucket.dex += cls.baseDex;
  baseBucket.int += cls.baseInt;

  // Campaign rewards
  for (const rId of build.campaignRewards) {
    const def = CAMPAIGN_REWARDS.find((r) => r.id === rId);
    if (!def) continue;
    for (const st of def.stats) applyModLine(baseBucket, st);
  }

  // Passive tree nodes + jewels
  const allocatedSet = new Set(tree.allocatedNodeIds);
  for (const nodeId of allocatedSet) {
    const node = findPassiveNode(nodeId);
    if (!node) continue;
    if (node.kind === "ascendancy" && node.ascendancyId !== tree.ascendancyId) {
      continue;
    }
    for (const st of node.stats) applyModLine(baseBucket, st);
  }
  for (const [nodeIdStr, jewel] of Object.entries(tree.jewels)) {
    if (!allocatedSet.has(Number(nodeIdStr))) continue;
    for (const line of collectItemMods(jewel)) applyModLine(baseBucket, line);
  }

  // Active equipment slots (respect activeWeaponSet)
  const activeSlots: EquipSlot[] = EQUIP_SLOTS.filter((slot) => {
    if (eqSet.activeWeaponSet === 1) {
      return slot !== "Weapon2" && slot !== "Offhand2";
    }
    return slot !== "Weapon1" && slot !== "Offhand1";
  });

  // Iterative fixed-point resolution for item requirements
  const activeItems = new Map<EquipSlot, BuildItem>();
  const requirementIssues: RequirementIssue[] = [];

  for (let pass = 0; pass < 5; pass++) {
    const attrBucket = structuredClone(baseBucket);
    for (const item of activeItems.values()) {
      for (const line of collectItemMods(item)) applyModLine(attrBucket, line);
    }
    const avail = {
      level: build.level,
      str: attrBucket.str,
      dex: attrBucket.dex,
      int: attrBucket.int,
    };
    let changed = false;
    for (const slot of activeSlots) {
      const item = eqSet.slots[slot];
      if (!item) continue;
      const check = checkReqs(item.requirements, avail);
      const wasActive = activeItems.has(slot);
      if (check.ok && !wasActive) {
        activeItems.set(slot, item);
        changed = true;
      } else if (!check.ok && wasActive) {
        activeItems.delete(slot);
        changed = true;
      }
    }
    if (!changed && pass > 0) break;
  }

  // Final item bucket & record inactive items
  const totalBucket = structuredClone(baseBucket);
  const approximations: ApproximateNotice[] = [];

  // Re-evaluate final attributes after active items
  for (const item of activeItems.values()) {
    const qMult = 1 + (item.quality || 0) / 100;
    if (item.properties.armour)
      totalBucket.flatArmour += Math.round(item.properties.armour * qMult);
    if (item.properties.evasion)
      totalBucket.flatEvasion += Math.round(item.properties.evasion * qMult);
    if (item.properties.energyShield)
      totalBucket.flatEs += Math.round(item.properties.energyShield * qMult);
    if (item.properties.spirit) totalBucket.flatSpirit += item.properties.spirit;
    if (item.properties.block) totalBucket.blockChance += item.properties.block;
    for (const line of collectItemMods(item)) applyModLine(totalBucket, line);

    const uniqDef = UNIQUE_CATALOG.find(
      (u) => u.name.toLowerCase() === item.name.toLowerCase(),
    );
    if (uniqDef?.knownDivergence) {
      approximations.push({
        mechanic: uniqDef.name,
        reason: uniqDef.knownDivergence,
        affectedStats: ["fireRes", "coldRes", "lightningRes", "str", "dex", "int"],
        affectedSkillIds: [],
      });
    }
  }

  const finalAttrs = {
    level: build.level,
    str: Math.round(totalBucket.str),
    dex: Math.round(totalBucket.dex),
    int: Math.round(totalBucket.int),
  };

  for (const slot of activeSlots) {
    const item = eqSet.slots[slot];
    if (!item || activeItems.has(slot)) continue;
    const check = checkReqs(item.requirements, finalAttrs);
    requirementIssues.push({
      targetType: "item",
      targetId: item.id,
      targetName: item.name,
      slot,
      reason: check.reason || "Не выполнены требования предмета",
      deficits: check.deficits,
    });
  }

  // 3. Evaluate active skill gem requirements
  const skillActiveMap = new Map<string, { ok: boolean; reason: string }>();
  for (const group of skillSet.groups) {
    if (!group.enabled || !group.mainGem.enabled) {
      skillActiveMap.set(group.id, { ok: false, reason: "Отключено" });
      continue;
    }
    const reqs = gemRequirements(group.mainGem.gemId, group.mainGem.level);
    const check = checkReqs(reqs, finalAttrs);
    skillActiveMap.set(group.id, { ok: check.ok, reason: check.reason });
    if (!check.ok) {
      requirementIssues.push({
        targetType: "skill",
        targetId: group.mainGem.id,
        targetName: group.mainGem.name,
        groupId: group.id,
        reason: check.reason,
        deficits: check.deficits,
      });
    }
  }

  // 4. PoE 2 Cumulative Support Gem Attribute Requirements
  // Automatically disables excess supports if total support Str/Dex/Int exceeds character's attribute.
  const usedSupportAttr = { str: 0, dex: 0, int: 0 };
  const totalRequestedSupportAttr = { str: 0, dex: 0, int: 0 };
  const activeSupportsByGroup = new Map<string, string[]>();
  const disabledSupportsByGroup = new Map<
    string,
    { id: string; name: string; reason: string }[]
  >();

  for (const group of skillSet.groups) {
    const activeSup: string[] = [];
    const disabledSup: { id: string; name: string; reason: string }[] = [];
    const mainActive = skillActiveMap.get(group.id)?.ok ?? false;

    for (const sup of group.supports) {
      if (!group.enabled || !sup.enabled || !mainActive) continue;
      const cat = findGem(sup.gemId);
      const costStr = cat?.supportCost?.str ?? (cat?.attr === "str" ? 5 : 0);
      const costDex = cat?.supportCost?.dex ?? (cat?.attr === "dex" ? 5 : 0);
      const costInt = cat?.supportCost?.int ?? (cat?.attr === "int" ? 5 : 0);

      totalRequestedSupportAttr.str += costStr;
      totalRequestedSupportAttr.dex += costDex;
      totalRequestedSupportAttr.int += costInt;

      const overStr = usedSupportAttr.str + costStr > finalAttrs.str;
      const overDex = usedSupportAttr.dex + costDex > finalAttrs.dex;
      const overInt = usedSupportAttr.int + costInt > finalAttrs.int;

      if (overStr || overDex || overInt) {
        const deficits: { str?: number; dex?: number; int?: number } = {};
        if (overStr)
          deficits.str = usedSupportAttr.str + costStr - finalAttrs.str;
        if (overDex)
          deficits.dex = usedSupportAttr.dex + costDex - finalAttrs.dex;
        if (overInt)
          deficits.int = usedSupportAttr.int + costInt - finalAttrs.int;
        const reason = `Суммарные требования поддержек: ${formatDeficitReason(deficits).toLowerCase()}`;
        disabledSup.push({ id: sup.id, name: sup.name, reason });
        requirementIssues.push({
          targetType: "support",
          targetId: sup.id,
          targetName: sup.name,
          groupId: group.id,
          reason,
          deficits,
        });
      } else {
        usedSupportAttr.str += costStr;
        usedSupportAttr.dex += costDex;
        usedSupportAttr.int += costInt;
        activeSup.push(sup.id);
      }
    }
    activeSupportsByGroup.set(group.id, activeSup);
    disabledSupportsByGroup.set(group.id, disabledSup);
  }

  const supportAttributeDeficits = {
    str: Math.max(0, totalRequestedSupportAttr.str - finalAttrs.str),
    dex: Math.max(0, totalRequestedSupportAttr.dex - finalAttrs.dex),
    int: Math.max(0, totalRequestedSupportAttr.int - finalAttrs.int),
  };

  // 5. Spirit Reservation Check (NEVER auto-disable auras!)
  const spiritTotal = Math.max(0, Math.round(totalBucket.flatSpirit));
  const spiritEntries: SpiritReservationEntry[] = [];
  let spiritReserved = 0;

  for (const group of skillSet.groups) {
    const cat = findGem(group.mainGem.gemId);
    const activeSupIds = new Set(activeSupportsByGroup.get(group.id) ?? []);
    const mainActive = skillActiveMap.get(group.id)?.ok ?? false;

    let cost = cat?.spiritCost ?? 0;
    for (const sup of group.supports) {
      if (!activeSupIds.has(sup.id)) continue;
      const sCat = findGem(sup.gemId);
      if (sCat?.spiritCost) cost += sCat.spiritCost;
    }

    if (cost > 0) {
      const counts = group.enabled && group.mainGem.enabled && mainActive;
      spiritEntries.push({
        groupId: group.id,
        skillName: group.label || group.mainGem.name,
        cost,
        enabled: counts,
      });
      if (counts) spiritReserved += cost;
    }
  }

  const spiritDeficit = Math.max(0, spiritReserved - spiritTotal);
  const spiritStatus = {
    total: spiritTotal,
    reserved: spiritReserved,
    available: Math.max(0, spiritTotal - spiritReserved),
    deficit: spiritDeficit,
    entries: spiritEntries,
  };

  if (spiritDeficit > 0) {
    return {
      engine: "builtin-static",
      patchVersion: build.patchVersion,
      blocked: true,
      blockReasons: [
        `Не хватает ${spiritDeficit} духа (доступно ${spiritTotal}, зарезервировано ${spiritReserved}). Отключите часть аур или добавьте дух.`,
      ],
      missingData: {},
      missingSets: {},
      spirit: spiritStatus,
      requirementIssues,
      supportAttributeDeficits,
      skills: [],
      approximations,
    };
  }

  // 6. Apply active Aura / Spirit Buff permanent modifiers
  for (const group of skillSet.groups) {
    if (!skillActiveMap.get(group.id)?.ok) continue;
    const cat = findGem(group.mainGem.gemId);
    if (cat?.isAura && cat.mods) {
      for (const m of cat.mods) applyModLine(totalBucket, m);
    }
    const activeSupIds = new Set(activeSupportsByGroup.get(group.id) ?? []);
    for (const sup of group.supports) {
      if (!activeSupIds.has(sup.id)) continue;
      const sCat = findGem(sup.gemId);
      if (sCat?.mods) {
        for (const m of sCat.mods) applyModLine(totalBucket, m);
      }
    }
  }

  // 7. Compute Full Character Stats (PoE 2 formulas)
  const str = Math.round(totalBucket.str);
  const dex = Math.round(totalBucket.dex);
  const int = Math.round(totalBucket.int);

  // PoE 2: +12 Life/level, +2 Life per Str; +4 Mana/level, +2 Mana per Int
  const baseLife = cls.baseLife + (build.level - 1) * 12 + str * 2 + totalBucket.flatLife;
  const life = Math.round(baseLife * (1 + totalBucket.incLife / 100));
  const lifeRegen = round1(totalBucket.flatLifeRegen);

  const baseMana = cls.baseMana + (build.level - 1) * 4 + int * 2 + totalBucket.flatMana;
  const mana = Math.round(baseMana * (1 + totalBucket.incMana / 100));
  const manaRegen = round1(mana * 0.04 * (1 + totalBucket.incManaRegen / 100));

  const energyShield = Math.round(totalBucket.flatEs * (1 + totalBucket.incEs / 100));
  const esRechargeRate = round1(energyShield * 0.125);

  const armour = Math.round(totalBucket.flatArmour * (1 + totalBucket.incArmour / 100));
  const physDamageReduction = Math.min(
    90,
    Math.round((armour / (armour + 10 * build.level * 12 + 500)) * 100),
  );

  const evasion = Math.round(totalBucket.flatEvasion * (1 + totalBucket.incEvasion / 100));
  const evadeChance = Math.min(
    95,
    Math.round((evasion / (evasion + 10 * build.level * 10 + 400)) * 100),
  );

  const blockChance = Math.min(75, Math.round(totalBucket.blockChance));
  const stunThreshold = Math.round(life * (1 + totalBucket.incStunThreshold / 100));
  const ailmentThreshold = Math.round(life * (1 + totalBucket.incAilmentThreshold / 100));

  // Campaign resistance penalty (-60% at endgame level >= 60, scaled for lower levels)
  const resPenalty = build.level >= 60 ? -60 : build.level >= 35 ? -30 : 0;
  const fireResMax = Math.min(90, 75 + totalBucket.maxFireRes);
  const coldResMax = Math.min(90, 75 + totalBucket.maxColdRes);
  const lightningResMax = Math.min(90, 75 + totalBucket.maxLightningRes);
  const chaosResMax = Math.min(90, 75 + totalBucket.maxChaosRes);

  const fireResUncapped = Math.round(resPenalty + totalBucket.fireRes);
  const coldResUncapped = Math.round(resPenalty + totalBucket.coldRes);
  const lightningResUncapped = Math.round(resPenalty + totalBucket.lightningRes);
  const chaosResUncapped = Math.round(totalBucket.chaosRes);

  const fireRes = Math.min(fireResMax, fireResUncapped);
  const coldRes = Math.min(coldResMax, coldResUncapped);
  const lightningRes = Math.min(lightningResMax, lightningResUncapped);
  const chaosRes = Math.min(chaosResMax, chaosResUncapped);

  const accuracy = Math.round(build.level * 6 + dex * 5 + totalBucket.accuracy);
  const passivePointsUsed = Math.max(
    0,
    tree.allocatedNodeIds.filter((id) => {
      const n = findPassiveNode(id);
      return n && n.kind !== "start" && n.kind !== "ascendancy";
    }).length,
  );
  const passivePointsTotal = build.level - 1 + 24 + totalBucket.bonusPassivePoints;

  const stats: CharacterStats = {
    life,
    lifeRegen,
    mana,
    manaRegen,
    energyShield,
    esRechargeRate,
    spiritTotal,
    spiritReserved,
    spiritAvailable: spiritTotal - spiritReserved,
    str,
    dex,
    int,
    armour,
    physDamageReduction,
    evasion,
    evadeChance,
    blockChance,
    stunThreshold,
    ailmentThreshold,
    fireRes,
    fireResUncapped,
    fireResMax,
    coldRes,
    coldResUncapped,
    coldResMax,
    lightningRes,
    lightningResUncapped,
    lightningResMax,
    chaosRes,
    chaosResUncapped,
    chaosResMax,
    movementSpeed: Math.round(totalBucket.movementSpeed),
    globalCritChance: Math.round(totalBucket.incCritChance),
    globalCritBonus: Math.round(100 + totalBucket.critBonus),
    attackSpeedMod: Math.round(totalBucket.incAttackSpeed),
    castSpeedMod: Math.round(totalBucket.incCastSpeed),
    accuracy,
    itemRarity: Math.round(totalBucket.itemRarity),
    charmSlots: 1,
    passivePointsUsed,
    passivePointsTotal,
  };

  // 8. Calculate Per-Skill DPS & Detailed Breakdown
  const weaponSlot: EquipSlot =
    eqSet.activeWeaponSet === 1 ? "Weapon1" : "Weapon2";
  const mainWeapon = activeItems.get(weaponSlot);

  const skills: SkillCalcResult[] = [];
  for (const group of skillSet.groups) {
    const cat = findGem(group.mainGem.gemId);
    const activeState = skillActiveMap.get(group.id) ?? {
      ok: false,
      reason: "Неизвестное умение",
    };
    const activeSupIds = activeSupportsByGroup.get(group.id) ?? [];
    const disabledSups = disabledSupportsByGroup.get(group.id) ?? [];
    const isAura = Boolean(cat?.isAura);
    const isMinion = Boolean(cat?.isMinion);
    const isManual = !isAura && !isMinion;

    let spiritCost = cat?.spiritCost ?? 0;
    let moreDmg = 1;
    let moreSpeed = 1;
    let addedCrit = 0;
    let addedProj = totalBucket.addProjectiles;

    for (const supId of activeSupIds) {
      const supInst = group.supports.find((s) => s.id === supId);
      const sCat = supInst ? findGem(supInst.gemId) : undefined;
      if (!sCat) continue;
      if (sCat.spiritCost) spiritCost += sCat.spiritCost;
      if (sCat.moreDamagePct) moreDmg *= 1 + sCat.moreDamagePct / 100;
      if (sCat.moreSpeedPct) moreSpeed *= 1 + sCat.moreSpeedPct / 100;
      if (sCat.addedCritPct) addedCrit += sCat.addedCritPct;
      if (sCat.addedProjectiles) addedProj += sCat.addedProjectiles;
    }

    // Level scaling factor (exponential PoE-like curve)
    const lvlFactor = Math.pow(1.11, Math.max(0, group.mainGem.level - 1));
    const qualFactor = 1 + (group.mainGem.quality || 0) * 0.005;
    const eff = cat?.damageEffectiveness ?? 1;

    const tags = new Set(cat?.tags ?? []);
    const isSpell = tags.has("Spell");
    const isAttack = tags.has("Attack");
    const isProj = tags.has("Projectile");

    const baseInc =
      (isSpell ? totalBucket.incSpellDmg : 0) +
      (isAttack ? totalBucket.incAttackDmg : 0) +
      (isProj ? totalBucket.incProjDmg : 0) +
      (isMinion ? totalBucket.incMinionDmg : 0);

    const calcType = (
      base: [number, number] | undefined,
      flatMin: number,
      flatMax: number,
      incExtra: number,
      weaponBonusMin = 0,
      weaponBonusMax = 0,
    ) => {
      const bMin = (base ? base[0] * lvlFactor : 0) + weaponBonusMin;
      const bMax = (base ? base[1] * lvlFactor : 0) + weaponBonusMax;
      if (bMin === 0 && bMax === 0 && flatMin === 0 && flatMax === 0) {
        return { min: 0, max: 0 };
      }
      const mult = (1 + (baseInc + incExtra) / 100) * moreDmg * qualFactor;
      return {
        min: Math.round((bMin + flatMin * eff) * mult),
        max: Math.round((bMax + flatMax * eff) * mult),
      };
    };

    const wPhysMin =
      cat?.isWeaponAttack && mainWeapon?.properties.physMin
        ? mainWeapon.properties.physMin * eff
        : 0;
    const wPhysMax =
      cat?.isWeaponAttack && mainWeapon?.properties.physMax
        ? mainWeapon.properties.physMax * eff
        : 0;

    const damage: DamageBreakdown = isAura
      ? {
          physical: { min: 0, max: 0 },
          fire: { min: 0, max: 0 },
          cold: { min: 0, max: 0 },
          lightning: { min: 0, max: 0 },
          chaos: { min: 0, max: 0 },
        }
      : {
          physical: calcType(
            cat?.baseDamage?.physical,
            totalBucket.addPhysMin,
            totalBucket.addPhysMax,
            totalBucket.incPhysDmg,
            wPhysMin,
            wPhysMax,
          ),
          fire: calcType(
            cat?.baseDamage?.fire,
            totalBucket.addFireMin,
            totalBucket.addFireMax,
            totalBucket.incFireDmg + totalBucket.incElemDmg,
          ),
          cold: calcType(
            cat?.baseDamage?.cold,
            totalBucket.addColdMin,
            totalBucket.addColdMax,
            totalBucket.incColdDmg + totalBucket.incElemDmg,
          ),
          lightning: calcType(
            cat?.baseDamage?.lightning,
            totalBucket.addLightMin,
            totalBucket.addLightMax,
            totalBucket.incLightningDmg + totalBucket.incElemDmg,
          ),
          chaos: calcType(
            cat?.baseDamage?.chaos,
            totalBucket.addChaosMin,
            totalBucket.addChaosMax,
            totalBucket.incChaosDmg,
          ),
        };

    const baseAvgHit =
      (damage.physical.min +
        damage.physical.max +
        damage.fire.min +
        damage.fire.max +
        damage.cold.min +
        damage.cold.max +
        damage.lightning.min +
        damage.lightning.max +
        damage.chaos.min +
        damage.chaos.max) /
      2;

    const baseCrit =
      (cat?.isWeaponAttack && mainWeapon?.properties.critChance
        ? mainWeapon.properties.critChance
        : cat?.critChance ?? 7) + addedCrit;
    const critChance = Math.min(
      100,
      round1(baseCrit * (1 + totalBucket.incCritChance / 100)),
    );
    const critBonus = Math.round(100 + totalBucket.critBonus);
    const critMult = 1 + (critChance / 100) * (critBonus / 100);

    const hitChance = isAttack
      ? Math.min(100, Math.round((accuracy / (accuracy + build.level * 12 + 120)) * 100))
      : 100;

    const baseTime =
      cat?.isWeaponAttack && mainWeapon?.properties.aps
        ? 1 / mainWeapon.properties.aps
        : cat?.castTime ?? 0.8;
    const speedInc = isAttack
      ? totalBucket.incAttackSpeed
      : totalBucket.incCastSpeed;
    const usesPerSecond = isAura
      ? 0
      : round1((1 / baseTime) * (1 + speedInc / 100) * moreSpeed);
    const castTime = usesPerSecond > 0 ? round1(1 / usesPerSecond) : 0;

    const averageHit = Math.round(baseAvgHit * critMult * (hitChance / 100));
    const hitDps =
      !activeState.ok || isAura ? 0 : Math.round(averageHit * usesPerSecond);

    // DoT calculations
    const fireAvg = (damage.fire.min + damage.fire.max) / 2;
    const physAvg = (damage.physical.min + damage.physical.max) / 2;
    const chaosAvg = (damage.chaos.min + damage.chaos.max) / 2;

    const igniteDps =
      !activeState.ok || isAura || !cat?.igniteChance || fireAvg <= 0
        ? 0
        : Math.round(fireAvg * 0.2 * (1 + (totalBucket.incFireDmg + totalBucket.incElemDmg) / 100));
    const bleedDps =
      !activeState.ok || isAura || !cat?.bleedChance || physAvg <= 0
        ? 0
        : Math.round(physAvg * 0.15 * (1 + totalBucket.incPhysDmg / 100));
    const poisonDps =
      !activeState.ok || isAura || !cat?.poisonChance
        ? 0
        : Math.round(
            (physAvg + chaosAvg) *
              0.2 *
              (1 + (totalBucket.incChaosDmg + totalBucket.incPoisonDmg) / 100) *
              Math.min(2, usesPerSecond),
          );

    // Minion actions (e.g. Unearth bone constructs)
    let minionActions: SkillCalcResult["minionActions"];
    let minionTotalDps = 0;
    if (cat?.minionActions && activeState.ok) {
      const mMult = (1 + totalBucket.incMinionDmg / 100) * moreDmg * lvlFactor * 0.65;
      minionActions = cat.minionActions.map((act) => {
        const avg = Math.round(((act.baseMin + act.baseMax) / 2) * mMult);
        const dps = Math.round(avg * act.aps * act.count);
        minionTotalDps += dps;
        return {
          name: act.name,
          dps,
          averageHit: avg,
          attacksPerSecond: act.aps,
          critChance: act.crit,
          count: act.count,
        };
      });
    }

    const totalDps =
      !activeState.ok || isAura
        ? 0
        : hitDps + igniteDps + bleedDps + poisonDps + minionTotalDps;

    const approxForSkill = approximations.find((a) =>
      a.affectedSkillIds.includes(group.id),
    );

    skills.push({
      groupId: group.id,
      gemId: group.mainGem.gemId,
      name: group.label || cat?.ruName || group.mainGem.name,
      active: activeState.ok,
      inactiveReason: activeState.ok ? undefined : activeState.reason,
      enabled: group.enabled,
      includeInFullDps: group.includeInFullDps,
      isAura,
      isManual,
      isMinion,
      spiritCost,
      manaCost: cat?.manaCost ?? 0,
      totalDps,
      hitDps,
      igniteDps,
      bleedDps,
      poisonDps,
      averageHit,
      usesPerSecond,
      castTime,
      critChance,
      critBonus,
      hitChance,
      projectiles: (cat?.projectiles ?? 0) + (isProj ? addedProj : 0),
      aoeRadius: cat?.aoeRadius ?? 0,
      damage,
      minionActions,
      activeSupports: activeSupIds,
      disabledSupports: disabledSups,
      approximate: Boolean(approxForSkill),
      approximateReason: approxForSkill?.reason,
    });
  }

  // 9. Compute Full DPS with stacking rules & time-conflict detection
  const includedSkills = skills.filter(
    (s) => s.active && s.enabled && s.includeInFullDps && !s.isAura,
  );
  const directDps = includedSkills.reduce(
    (sum, s) =>
      sum +
      s.hitDps +
      (s.minionActions?.reduce((ms, a) => ms + a.dps, 0) ?? 0),
    0,
  );
  // Non-stacking DoTs take maximum; Poison sums
  const igniteDps = includedSkills.reduce(
    (mx, s) => Math.max(mx, s.igniteDps),
    0,
  );
  const bleedDps = includedSkills.reduce(
    (mx, s) => Math.max(mx, s.bleedDps),
    0,
  );
  const poisonDps = includedSkills.reduce((sum, s) => sum + s.poisonDps, 0);
  const fullTotalDps = directDps + igniteDps + bleedDps + poisonDps;

  const manualIncluded = includedSkills.filter((s) => s.isManual);
  const timeConflictWarning =
    manualIncluded.length >= 2
      ? `Выбрано несколько умений с ручным применением (${manualIncluded.map((s) => s.name).join(", ")}). Одновременное непрерывное применение их с полной расчётной скоростью невозможно; показана теоретическая сумма.`
      : undefined;

  const approxInFull = includedSkills.find((s) => s.approximate);
  const fullDps: FullDpsResult = {
    totalDps: fullTotalDps,
    directDps,
    igniteDps,
    bleedDps,
    poisonDps,
    includedGroupIds: includedSkills.map((s) => s.groupId),
    timeConflictWarning,
    approximate: Boolean(approxInFull),
    approximateReason: approxInFull?.approximateReason,
  };

  const result: CalcResult = {
    engine: "builtin-static",
    patchVersion: build.patchVersion,
    blocked: false,
    blockReasons: [],
    missingData: {},
    missingSets: {},
    spirit: spiritStatus,
    requirementIssues,
    supportAttributeDeficits,
    stats,
    skills,
    fullDps,
    approximations,
  };

  if (previousValid && !previousValid.blocked && previousValid.stats) {
    result.diff = computeCalcDiff(previousValid, result);
  }

  return result;
}

function makeDelta(
  before: number,
  after: number,
  approximate?: boolean,
): StatDelta | undefined {
  const diff = round1(after - before);
  if (diff === 0) return undefined;
  const percent =
    before !== 0 ? round1(((after - before) / Math.abs(before)) * 100) : null;
  return { before, after, diff, percent, approximate };
}

export function computeCalcDiff(
  prev: CalcResult,
  next: CalcResult,
): CalcDiff | undefined {
  if (prev.blocked || next.blocked || !prev.stats || !next.stats) {
    return undefined;
  }
  const statsDiff: Partial<Record<keyof CharacterStats, StatDelta>> = {};
  const approxStats = new Set<keyof CharacterStats>();
  for (const a of [...prev.approximations, ...next.approximations]) {
    for (const k of a.affectedStats) approxStats.add(k);
  }
  for (const key of Object.keys(next.stats) as (keyof CharacterStats)[]) {
    const d = makeDelta(
      prev.stats[key],
      next.stats[key],
      approxStats.has(key) || undefined,
    );
    if (d) statsDiff[key] = d;
  }

  const skillsDiff: Record<string, StatDelta> = {};
  const prevSkillMap = new Map(prev.skills.map((s) => [s.groupId, s]));
  for (const sk of next.skills) {
    const pSk = prevSkillMap.get(sk.groupId);
    const d = makeDelta(
      pSk?.totalDps ?? 0,
      sk.totalDps,
      sk.approximate || pSk?.approximate || undefined,
    );
    if (d) skillsDiff[sk.groupId] = d;
  }

  const fullDps =
    prev.fullDps && next.fullDps
      ? makeDelta(
          prev.fullDps.totalDps,
          next.fullDps.totalDps,
          prev.fullDps.approximate || next.fullDps.approximate || undefined,
        )
      : undefined;

  return { stats: statsDiff, skills: skillsDiff, fullDps };
}
