import {
  CURRENT_GAME_PATCH,
  emptySlots,
  wraeclastBuildFileSchema,
  type BuildDocument,
  type BuildItem,
  type EquipSlot,
  type ItemMod,
  type ItemRarity,
  type MissingDataFlags,
  type PatchMigrationReport,
  type PendingRangeField,
  type SkillGroup,
  type TryOnRequest,
  type WraeclastBuildFile,
} from "./schema.mts";
import {
  BASE_ITEMS_CATALOG,
  PASSIVE_NODES,
  candidateSlotsForItem,
  findAscendancy,
  findClass,
  findGem,
} from "./catalog.mts";
import type { Hero } from "../dashboard/profile";
import type { Listing } from "../listings";
import type { ItemState } from "../craft/rules.mts";
import type { Condition } from "../craft/objective.mts";

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function createScratchBuild(opts?: {
  name?: string;
  classId?: string;
  ascendancyId?: string;
  level?: number;
}): BuildDocument {
  const cls = findClass(opts?.classId ?? "sorceress");
  const ascId = opts?.ascendancyId
    ? findAscendancy(cls, opts.ascendancyId)
    : "";
  const level = Math.max(1, Math.min(100, opts?.level ?? 70));
  const now = Date.now();
  const treeId = uid("tree");
  const eqId = uid("eq");
  const skId = uid("sk");
  const cfgId = uid("cfg");
  const defaultGem =
    cls.id === "warrior"
      ? findGem("boneshatter")!
      : cls.id === "ranger" || cls.id === "huntress"
        ? findGem("lightning_arrow")!
        : cls.id === "monk"
          ? findGem("tempest_flurry")!
          : cls.id === "witch"
            ? findGem("unearth")!
            : findGem("spark")!;
  const groupId = uid("sg");

  return {
    schema: 1,
    id: uid("build"),
    name: opts?.name?.trim() || `Новый билд (${cls.ruName})`,
    patchVersion: CURRENT_GAME_PATCH,
    source: "scratch",
    classId: cls.id,
    level,
    campaignRewards: ["act1_king_mists", "act3_ignagduk", "cruel_spirit"],
    trees: [
      {
        id: treeId,
        name: "Основное дерево",
        classId: cls.id,
        ascendancyId: ascId,
        allocatedNodeIds: [cls.startNodeId],
        jewels: {},
        treeVersion: CURRENT_GAME_PATCH,
      },
    ],
    lastTreeByClass: { [cls.id]: treeId },
    equipmentSets: [
      {
        id: eqId,
        name: "Основная экипировка",
        activeWeaponSet: 1,
        slots: emptySlots(),
      },
    ],
    skillSets: [
      {
        id: skId,
        name: "Основные камни",
        groups: [
          {
            id: groupId,
            label: defaultGem.ruName,
            enabled: true,
            includeInFullDps: true,
            mainGem: {
              id: uid("gem"),
              gemId: defaultGem.id,
              name: defaultGem.name,
              level: 1,
              quality: 0,
              enabled: true,
              isSupport: false,
            },
            supports: [],
          },
        ],
      },
    ],
    configs: [
      {
        id: cfgId,
        name: "Основная",
        treeId,
        equipmentId: eqId,
        skillSetId: skId,
      },
    ],
    activeConfigId: cfgId,
    activeTreeId: treeId,
    activeEquipmentId: eqId,
    activeSkillSetId: skId,
    selectedSkillGroupId: groupId,
    missingData: {},
    createdAt: now,
    updatedAt: now,
  };
}

const ACCOUNT_SLOT_MAP: Record<string, EquipSlot> = {
  Weapon: "Weapon1",
  Offhand: "Offhand1",
  Weapon2: "Weapon2",
  Offhand2: "Offhand2",
  Helm: "Helm",
  BodyArmour: "BodyArmour",
  Gloves: "Gloves",
  Boots: "Boots",
  Amulet: "Amulet",
  Ring: "Ring1",
  Ring2: "Ring2",
  Belt: "Belt",
  Оружие: "Weapon1",
  "Левая рука": "Offhand1",
  Колчан: "Offhand1",
  Шлем: "Helm",
  Нагрудник: "BodyArmour",
  Перчатки: "Gloves",
  Обувь: "Boots",
  Амулет: "Amulet",
  Кольцо: "Ring1",
  Пояс: "Belt",
};

function numFromProp(
  props: unknown,
  namePattern: RegExp,
): number | undefined {
  if (!Array.isArray(props)) return undefined;
  for (const p of props) {
    if (!p || typeof p !== "object") continue;
    const rec = p as Record<string, unknown>;
    const name = String(rec.name ?? "");
    if (!namePattern.test(name)) continue;
    const values = rec.values;
    if (Array.isArray(values) && Array.isArray(values[0])) {
      const m = String(values[0][0]).match(/-?\d+(?:\.\d+)?/);
      if (m) return Number(m[0]);
    }
  }
  return undefined;
}

function rangeFromProp(
  props: unknown,
  namePattern: RegExp,
): [number, number] | undefined {
  if (!Array.isArray(props)) return undefined;
  for (const p of props) {
    if (!p || typeof p !== "object") continue;
    const rec = p as Record<string, unknown>;
    const name = String(rec.name ?? "");
    if (!namePattern.test(name)) continue;
    const values = rec.values;
    if (Array.isArray(values) && Array.isArray(values[0])) {
      const m = String(values[0][0]).match(/(\d+)\s*[-–]\s*(\d+)/);
      if (m) return [Number(m[1]), Number(m[2])];
    }
  }
  return undefined;
}

function accountObjToBuildItem(rec: Record<string, unknown>): BuildItem {
  const baseName = String(rec.baseType || rec.typeLine || "Unknown Base");
  const name = String(rec.name || baseName);
  const frameType = Number(rec.frameType);
  const rarity: ItemRarity =
    frameType === 3
      ? "Unique"
      : frameType === 2
        ? "Rare"
        : frameType === 1
          ? "Magic"
          : "Normal";
  const strList = (v: unknown) =>
    Array.isArray(v)
      ? v.filter((x): x is string => typeof x === "string")
      : [];
  const phys = rangeFromProp(rec.properties, /^Physical Damage$/i);
  const reqs = rec.requirements;
  return {
    id: uid("acc-item"),
    name,
    baseName,
    rarity,
    ilvl: typeof rec.ilvl === "number" ? rec.ilvl : 70,
    quality: numFromProp(rec.properties, /^Quality$/i) ?? 0,
    corrupted: Boolean(rec.corrupted),
    sockets: Array.isArray(rec.sockets) ? rec.sockets.length : 0,
    runes: strList(rec.runeMods),
    implicits: strList(rec.implicitMods).map((text) => ({
      text,
      kind: "implicit",
    })),
    explicits: strList(rec.explicitMods).map((text) => ({
      text,
      kind: "explicit",
    })),
    enchants: strList(rec.enchantMods).map((text) => ({
      text,
      kind: "enchant",
    })),
    fractured: strList(rec.fracturedMods).map((text) => ({
      text,
      kind: "fractured",
    })),
    properties: {
      armour: numFromProp(rec.properties, /^Armour$/i),
      evasion: numFromProp(rec.properties, /^Evasion/i),
      energyShield: numFromProp(rec.properties, /^Energy Shield$/i),
      spirit: numFromProp(rec.properties, /^Spirit$/i),
      block: numFromProp(rec.properties, /^Block/i),
      physMin: phys?.[0],
      physMax: phys?.[1],
      critChance: numFromProp(rec.properties, /^Critical/i),
      aps: numFromProp(rec.properties, /^Attacks per Second$/i),
    },
    requirements: {
      level: numFromProp(reqs, /^Level$/i),
      str: numFromProp(reqs, /^Str/i),
      dex: numFromProp(reqs, /^Dex/i),
      int: numFromProp(reqs, /^Int/i),
    },
    source: "account",
    icon: typeof rec.icon === "string" ? rec.icon : undefined,
  };
}

export function importFromAccount(hero: Hero): BuildDocument {
  const cls = findClass(hero.class);
  const ascId = findAscendancy(cls, hero.ascendancy);
  const raw = hero.rawBuildData;

  // Distinguish missing fields from explicit empty lists!
  const missingData: MissingDataFlags = {};
  if (!raw || !raw.passivesPresent) missingData.passiveTree = true;
  if (!raw || !raw.skillsPresent) missingData.skills = true;
  if (!raw && hero.gear.length === 0) missingData.equipment = true;
  if (raw && !raw.equipmentPresent) missingData.equipment = true;
  // Note: if raw.jewelsPresent === true and raw.jewels === [], jewels are NOT missing!
  if (raw && !raw.jewelsPresent && !raw.passivesPresent) {
    missingData.jewels = true;
  }

  const slots = emptySlots();
  let ringUsed = false;
  if (raw?.equipmentPresent) {
    for (const eq of raw.equipment) {
      const invId = String(eq.inventoryId || "");
      let mapped = ACCOUNT_SLOT_MAP[invId];
      if (mapped === "Ring1" && ringUsed && !slots.Ring2) mapped = "Ring2";
      if (mapped === "Ring1") ringUsed = true;
      if (mapped) {
        slots[mapped] = accountObjToBuildItem(eq);
      }
    }
  } else if (hero.gear.length > 0) {
    for (const g of hero.gear) {
      let mapped = ACCOUNT_SLOT_MAP[g.slot];
      if (mapped === "Ring1" && ringUsed && !slots.Ring2) mapped = "Ring2";
      if (mapped === "Ring1") ringUsed = true;
      if (mapped) {
        slots[mapped] = {
          id: uid("hero-item"),
          name: g.name,
          baseName: g.base,
          rarity: "Rare",
          ilvl: hero.level,
          quality: 0,
          corrupted: false,
          sockets: 0,
          runes: [],
          implicits: [],
          explicits: g.mods.map((text) => ({ text, kind: "explicit" })),
          enchants: [],
          fractured: [],
          properties: {},
          requirements: {},
          source: "account",
          icon: g.icon,
        };
      }
    }
  }

  const groups: SkillGroup[] = [];
  if (raw?.skillsPresent) {
    for (const sk of raw.skills) {
      const name = String(sk.baseType || sk.typeLine || sk.name || "");
      if (!name) continue;
      const cat = findGem(name);
      if (cat?.isSupport) continue;
      const supports = Array.isArray(sk.supports)
        ? (sk.supports as unknown[])
            .map((s) => {
              const sRec =
                s && typeof s === "object"
                  ? (s as Record<string, unknown>)
                  : { name: String(s) };
              const sName = String(sRec.name || sRec.baseType || "");
              const sCat = findGem(sName);
              return {
                id: uid("gem"),
                gemId: sCat?.id ?? sName.toLowerCase().replace(/\s+/g, "_"),
                name: sCat?.name ?? sName,
                level: Number(sRec.level) || 20,
                quality: Number(sRec.quality) || 0,
                enabled: sRec.enabled !== false,
                isSupport: true,
              };
            })
            .filter((g) => g.name)
        : [];
      groups.push({
        id: uid("sg"),
        label: cat?.ruName ?? name,
        enabled: sk.enabled !== false,
        includeInFullDps: !cat?.isAura,
        mainGem: {
          id: uid("gem"),
          gemId: cat?.id ?? name.toLowerCase().replace(/\s+/g, "_"),
          name: cat?.name ?? name,
          level: Number(sk.level) || Math.min(20, Math.max(1, Math.floor(hero.level / 4))),
          quality: Number(sk.quality) || 0,
          enabled: true,
          isSupport: false,
        },
        supports,
      });
    }
  }

  const now = Date.now();
  const treeId = uid("tree");
  const eqId = uid("eq");
  const skId = uid("sk");
  const cfgId = uid("cfg");

  const jewels: Record<string, BuildItem> = {};
  if (raw?.jewelsPresent) {
    for (const j of raw.jewels) {
      const nodeId = String(j.nodeId ?? j.x ?? "");
      if (nodeId) jewels[nodeId] = accountObjToBuildItem(j);
    }
  }

  return {
    schema: 1,
    id: uid("build"),
    name: `${hero.name} (копия)`,
    patchVersion: CURRENT_GAME_PATCH,
    source: "account",
    classId: cls.id,
    level: hero.level,
    campaignRewards: [],
    trees: [
      {
        id: treeId,
        name: "Из аккаунта",
        classId: cls.id,
        ascendancyId: ascId,
        allocatedNodeIds:
          raw?.passivesPresent && raw.passiveHashes.length
            ? raw.passiveHashes
            : [cls.startNodeId],
        jewels,
        treeVersion: CURRENT_GAME_PATCH,
      },
    ],
    lastTreeByClass: { [cls.id]: treeId },
    equipmentSets: [
      {
        id: eqId,
        name: "Из аккаунта",
        activeWeaponSet: 1,
        slots,
      },
    ],
    skillSets: [
      {
        id: skId,
        name: "Из аккаунта",
        groups,
      },
    ],
    configs: [
      {
        id: cfgId,
        name: "Импорт из аккаунта",
        treeId,
        equipmentId: eqId,
        skillSetId: skId,
      },
    ],
    activeConfigId: cfgId,
    activeTreeId: treeId,
    activeEquipmentId: eqId,
    activeSkillSetId: skId,
    selectedSkillGroupId: groups[0]?.id ?? null,
    missingData,
    createdAt: now,
    updatedAt: now,
  };
}

export function parseClipboardItem(
  rawText: string,
  source: BuildItem["source"] = "clipboard",
): BuildItem {
  const text = rawText.replace(/\r\n/g, "\n").trim();
  const lines = text.split("\n").map((l) => l.trim());
  let rarity: ItemRarity = "Rare";
  let ilvl = 70;
  let quality = 0;
  let corrupted = false;
  let sockets = 0;
  const props: BuildItem["properties"] = {};
  const reqs: BuildItem["requirements"] = {};
  const implicits: ItemMod[] = [];
  const explicits: ItemMod[] = [];
  const runes: string[] = [];
  const fractured: ItemMod[] = [];

  // PoB item text format vs In-game Ctrl+Alt+C format
  const sections = text.split(/\n-{5,}\n/);
  let name = "Предмет";
  let baseName = "Предмет";

  if (sections.length >= 2) {
    // In-game Ctrl+Alt+C format
    const headerLines = sections[0]
      .split("\n")
      .map((l) => l.trim())
      .filter(Boolean);
    const nonMeta: string[] = [];
    for (const l of headerLines) {
      const rm = l.match(/^Rarity:\s*(.+)$/i);
      if (rm) {
        const rv = rm[1].toLowerCase();
        if (rv.includes("unique")) rarity = "Unique";
        else if (rv.includes("rare")) rarity = "Rare";
        else if (rv.includes("magic")) rarity = "Magic";
        else rarity = "Normal";
      } else if (!/^Item Class:/i.test(l)) {
        nonMeta.push(l);
      }
    }
    if (nonMeta.length >= 2) {
      name = nonMeta[0];
      baseName = nonMeta[1];
    } else if (nonMeta.length === 1) {
      name = nonMeta[0];
      baseName = nonMeta[0];
    }
    let inReqs = false;
    for (let sIdx = 1; sIdx < sections.length; sIdx++) {
      const secLines = sections[sIdx]
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (!secLines.length) continue;
      if (secLines[0].startsWith("Requirements:")) {
        inReqs = true;
        for (const l of secLines.slice(1)) {
          const lm = l.match(/^Level:\s*(\d+)/i);
          if (lm) reqs.level = Number(lm[1]);
          const sm = l.match(/^Str(?:ength)?:\s*(\d+)/i);
          if (sm) reqs.str = Number(sm[1]);
          const dm = l.match(/^Dex(?:terity)?:\s*(\d+)/i);
          if (dm) reqs.dex = Number(dm[1]);
          const im = l.match(/^Int(?:elligence)?:\s*(\d+)/i);
          if (im) reqs.int = Number(im[1]);
        }
        continue;
      }
      inReqs = false;
      let isPropSection = false;
      for (const l of secLines) {
        if (/^Item Level:\s*(\d+)/i.test(l)) {
          ilvl = Number(l.match(/\d+/)![0]);
          isPropSection = true;
          continue;
        }
        if (/^Quality:\s*\+?(\d+)/i.test(l)) {
          quality = Number(l.match(/\d+/)![0]);
          isPropSection = true;
          continue;
        }
        if (/^Sockets:/i.test(l)) {
          sockets = (l.match(/[SRGBW]/g) ?? []).length;
          isPropSection = true;
          continue;
        }
        if (/^Armour:\s*(\d+)/i.test(l)) {
          props.armour = Number(l.match(/\d+/)![0]);
          isPropSection = true;
          continue;
        }
        if (/^Evasion(?: Rating)?:\s*(\d+)/i.test(l)) {
          props.evasion = Number(l.match(/\d+/)![0]);
          isPropSection = true;
          continue;
        }
        if (/^Energy Shield:\s*(\d+)/i.test(l)) {
          props.energyShield = Number(l.match(/\d+/)![0]);
          isPropSection = true;
          continue;
        }
        if (/^Spirit:\s*(\d+)/i.test(l)) {
          props.spirit = Number(l.match(/\d+/)![0]);
          isPropSection = true;
          continue;
        }
        if (/^Block Chance:\s*(\d+)/i.test(l)) {
          props.block = Number(l.match(/\d+/)![0]);
          isPropSection = true;
          continue;
        }
        if (/^Physical Damage:\s*(\d+)-(\d+)/i.test(l)) {
          const pm = l.match(/(\d+)-(\d+)/)!;
          props.physMin = Number(pm[1]);
          props.physMax = Number(pm[2]);
          isPropSection = true;
          continue;
        }
        if (/^Critical (?:Hit|Strike) Chance:\s*([\d.]+)/i.test(l)) {
          props.critChance = Number(l.match(/[\d.]+/)![0]);
          isPropSection = true;
          continue;
        }
        if (/^Attacks per Second:\s*([\d.]+)/i.test(l)) {
          props.aps = Number(l.match(/[\d.]+/)![0]);
          isPropSection = true;
          continue;
        }
        if (/^Corrupted$/i.test(l)) {
          corrupted = true;
          isPropSection = true;
          continue;
        }
        if (isPropSection || inReqs) continue;
        if (/^\{/.test(l)) continue; // advanced copy annotation line
        if (/\(implicit\)$/i.test(l)) {
          implicits.push({
            text: l.replace(/\s*\(implicit\)$/i, "").trim(),
            kind: "implicit",
          });
        } else if (/\(rune\)$/i.test(l)) {
          runes.push(l.replace(/\s*\(rune\)$/i, "").trim());
        } else if (/\(fractured\)$/i.test(l)) {
          fractured.push({
            text: l.replace(/\s*\(fractured\)$/i, "").trim(),
            kind: "fractured",
          });
        } else if (!/^Note:|^Price:|^Unidentified/i.test(l)) {
          explicits.push({ text: l, kind: "explicit" });
        }
      }
    }
  } else {
    // PoB 2 item block format (no dashed separators)
    const filtered = lines.filter(Boolean);
    let idx = 0;
    if (filtered[idx]?.startsWith("Rarity:")) {
      const rv = filtered[idx].slice(7).trim().toLowerCase();
      if (rv.includes("unique")) rarity = "Unique";
      else if (rv.includes("rare")) rarity = "Rare";
      else if (rv.includes("magic")) rarity = "Magic";
      else rarity = "Normal";
      idx++;
    }
    if (filtered[idx]) {
      name = filtered[idx++];
      if (
        filtered[idx] &&
        !filtered[idx].includes(":") &&
        rarity !== "Normal" &&
        rarity !== "Magic"
      ) {
        baseName = filtered[idx++];
      } else {
        baseName = name;
      }
    }
    let implicitCount = 0;
    let readingMods = false;
    for (; idx < filtered.length; idx++) {
      const l = filtered[idx];
      if (!readingMods) {
        if (/^Implicits:\s*(\d+)/i.test(l)) {
          implicitCount = Number(l.match(/\d+/)![0]);
          readingMods = true;
          continue;
        }
        if (/^Item Level:\s*(\d+)/i.test(l)) {
          ilvl = Number(l.match(/\d+/)![0]);
          continue;
        }
        if (/^Quality:\s*(\d+)/i.test(l)) {
          quality = Number(l.match(/\d+/)![0]);
          continue;
        }
        if (/^LevelReq:\s*(\d+)/i.test(l)) {
          reqs.level = Number(l.match(/\d+/)![0]);
          continue;
        }
        if (/^Armour:\s*(\d+)/i.test(l)) {
          props.armour = Number(l.match(/\d+/)![0]);
          continue;
        }
        if (/^Evasion:\s*(\d+)/i.test(l)) {
          props.evasion = Number(l.match(/\d+/)![0]);
          continue;
        }
        if (/^Energy Shield:\s*(\d+)/i.test(l)) {
          props.energyShield = Number(l.match(/\d+/)![0]);
          continue;
        }
        if (/^Spirit:\s*(\d+)/i.test(l)) {
          props.spirit = Number(l.match(/\d+/)![0]);
          continue;
        }
        continue;
      }
      if (/^Corrupted$/i.test(l)) {
        corrupted = true;
        continue;
      }
      if (l.startsWith("{rune}")) {
        runes.push(l.replace(/^\{rune\}/, "").trim());
        continue;
      }
      if (l.startsWith("{fractured}")) {
        fractured.push({
          text: l.replace(/^\{fractured\}/, "").trim(),
          kind: "fractured",
        });
        continue;
      }
      const clean = l.replace(/^\{[^}]+\}/g, "").trim();
      if (!clean) continue;
      if (implicitCount > 0) {
        implicits.push({ text: clean, kind: "implicit" });
        implicitCount--;
      } else {
        explicits.push({ text: clean, kind: "explicit" });
      }
    }
  }

  const baseEntry = BASE_ITEMS_CATALOG.find(
    (b) => b.baseName.toLowerCase() === baseName.toLowerCase(),
  );
  if (baseEntry) {
    props.armour ??= baseEntry.properties.armour;
    props.evasion ??= baseEntry.properties.evasion;
    props.energyShield ??= baseEntry.properties.energyShield;
    props.spirit ??= baseEntry.properties.spirit;
    props.block ??= baseEntry.properties.block;
    props.physMin ??= baseEntry.properties.physMin;
    props.physMax ??= baseEntry.properties.physMax;
    props.critChance ??= baseEntry.properties.critChance;
    props.aps ??= baseEntry.properties.aps;
    props.twoHanded ??= baseEntry.properties.twoHanded;
  }

  return {
    id: uid("item"),
    name,
    baseName,
    slotHint: baseEntry?.slotHint,
    rarity,
    ilvl,
    quality,
    corrupted,
    sockets,
    runes,
    implicits,
    explicits,
    enchants: [],
    fractured,
    properties: props,
    requirements: reqs,
    rawText: text,
    source,
  };
}

export function tradeListingToTryOn(listing: Listing): TryOnRequest {
  const it = listing.item;
  const baseName = it.typeLine || it.name || "Предмет Trade";
  const name = it.name || baseName;
  const extractMods = (
    arr?: (string | { description: string })[],
    kind: ItemMod["kind"] = "explicit",
  ): ItemMod[] =>
    (arr ?? []).map((m) => ({
      text: typeof m === "string" ? m : m.description,
      kind,
    }));

  const props: BuildItem["properties"] = {};
  for (const p of it.properties ?? []) {
    const valStr = p.values?.[0]?.[0] ?? "";
    const num = Number(valStr.match(/-?\d+(?:\.\d+)?/)?.[0]);
    if (!Number.isFinite(num)) continue;
    if (/^Armour$/i.test(p.name)) props.armour = num;
    else if (/^Evasion/i.test(p.name)) props.evasion = num;
    else if (/^Energy Shield$/i.test(p.name)) props.energyShield = num;
    else if (/^Spirit$/i.test(p.name)) props.spirit = num;
    else if (/^Block/i.test(p.name)) props.block = num;
    else if (/^Attacks per Second$/i.test(p.name)) props.aps = num;
    else if (/^Critical/i.test(p.name)) props.critChance = num;
    else if (/^Physical Damage$/i.test(p.name)) {
      const m = valStr.match(/(\d+)\s*[-–]\s*(\d+)/);
      if (m) {
        props.physMin = Number(m[1]);
        props.physMax = Number(m[2]);
      }
    }
  }

  const item: BuildItem = {
    id: uid("trade-item"),
    name,
    baseName,
    rarity: "Rare",
    ilvl: it.ilvl ?? 75,
    quality: numFromProp(it.properties, /^Quality$/i) ?? 0,
    corrupted: false,
    sockets: 0,
    runes: (it.runeMods ?? []).map((m) =>
      typeof m === "string" ? m : m.description,
    ),
    implicits: extractMods(it.implicitMods, "implicit"),
    explicits: [
      ...extractMods(it.explicitMods, "explicit"),
      ...extractMods(it.craftedMods, "explicit"),
      ...extractMods(it.desecratedMods, "explicit"),
    ],
    enchants: extractMods(it.enchantMods, "enchant"),
    fractured: extractMods(it.fracturedMods, "fractured"),
    properties: props,
    requirements: {},
    source: "trade",
  };
  return {
    item,
    source: "trade",
    candidateSlots: candidateSlotsForItem(item),
  };
}

export function craftItemToTryOn(
  craftItem: ItemState,
  baseName: string,
  title?: string,
  goalConditions?: { label: string; template: string; min: number; max: number }[],
): TryOnRequest {
  const explicits: ItemMod[] = craftItem.affixes.map((a) => ({
    text: a.modId,
    kind: a.fractured ? "fractured" : "explicit",
  }));
  const item: BuildItem = {
    id: uid("craft-item"),
    name: title?.trim() || baseName,
    baseName,
    baseId: craftItem.baseId,
    rarity: craftItem.rarity as ItemRarity,
    ilvl: craftItem.ilvl ?? 82,
    quality: craftItem.quality,
    corrupted: Boolean(craftItem.corrupted),
    sockets: craftItem.sockets,
    runes: craftItem.augments.filter(Boolean),
    implicits: [],
    explicits,
    enchants: [],
    fractured: [],
    properties: {},
    requirements: {},
    source: "craft",
  };
  const pendingRanges: PendingRangeField[] | undefined =
    goalConditions && goalConditions.length > 0
      ? goalConditions.map((c, idx) => ({
          id: `range-${idx}`,
          label: c.label,
          template: c.template,
          min: c.min,
          max: c.max,
          value: undefined,
        }))
      : undefined;

  return {
    item,
    source: "craft",
    candidateSlots: candidateSlotsForItem(item),
    pendingRanges,
  };
}

export function craftConditionsToPendingRanges(
  conditions: Condition[],
): { label: string; template: string; min: number; max: number }[] {
  const out: { label: string; template: string; min: number; max: number }[] = [];
  for (const c of conditions) {
    if (c.kind === "total") {
      const max = Math.max(c.min, Math.round(c.min * 1.25));
      out.push({
        label: c.field,
        template: `+{v} ${c.field}`,
        min: c.min,
        max,
      });
    } else if (c.kind === "mod") {
      const firstMin = c.minimum.find((v): v is number => v != null);
      if (firstMin != null) {
        const max = Math.max(firstMin, Math.round(firstMin * 1.25));
        out.push({
          label: c.modId,
          template: `+{v} ${c.modId}`,
          min: firstMin,
          max,
        });
      }
    }
  }
  return out;
}

export function exportWraeclastFile(build: BuildDocument): WraeclastBuildFile {
  return {
    format: "wraeclast-lens-build",
    schema: 1,
    exportedAt: Date.now(),
    build: structuredClone(build),
  };
}

export function importWraeclastFile(raw: unknown): BuildDocument {
  const parsed = wraeclastBuildFileSchema.parse(raw);
  const b = parsed.build as BuildDocument;
  if (!b || b.schema !== 1 || !Array.isArray(b.trees) || !Array.isArray(b.equipmentSets) || !Array.isArray(b.skillSets)) {
    throw new Error("Некорректный файл билда Wraeclast Lens.");
  }
  const now = Date.now();
  return {
    ...structuredClone(b),
    id: uid("build"),
    updatedAt: now,
  };
}

/**
 * Migrates an older-patch build into a brand-new copy without modifying the source build.
 * Removes passive nodes that no longer exist in the current tree, refunds those points,
 * preserves jewels and config links, and reports every change.
 */
export function migrateBuildToCurrentPatch(
  source: BuildDocument,
  newBuildId = uid("build"),
): { build: BuildDocument; report: PatchMigrationReport } {
  const validNodeIds = new Set(PASSIVE_NODES.map((n) => n.id));
  const copy = structuredClone(source);
  copy.id = newBuildId;
  copy.name = `${source.name} (${CURRENT_GAME_PATCH})`;
  copy.patchVersion = CURRENT_GAME_PATCH;
  copy.updatedAt = Date.now();

  const changes: PatchMigrationReport["changes"] = [];
  for (const tree of copy.trees) {
    const removed: number[] = [];
    const kept: number[] = [];
    for (const nodeId of tree.allocatedNodeIds) {
      if (validNodeIds.has(nodeId)) kept.push(nodeId);
      else removed.push(nodeId);
    }
    tree.allocatedNodeIds = kept;
    tree.treeVersion = CURRENT_GAME_PATCH;
    if (removed.length > 0) {
      const affectedConfigs = copy.configs
        .filter((c) => c.treeId === tree.id)
        .map((c) => c.name);
      changes.push({
        treeId: tree.id,
        treeName: tree.name,
        removedNodeIds: removed,
        refundedPoints: removed.length,
        affectedConfigs,
      });
    }
  }

  return {
    build: copy,
    report: {
      sourceBuildId: source.id,
      migratedBuildId: copy.id,
      fromPatch: source.patchVersion,
      toPatch: CURRENT_GAME_PATCH,
      changes,
    },
  };
}
