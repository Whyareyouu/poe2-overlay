import {
  CURRENT_GAME_PATCH,
  EQUIP_SLOTS,
  emptySlots,
  type BuildDocument,
  type BuildItem,
  type EquipSlot,
  type EquipmentSet,
  type GemInstance,
  type PassiveTreeSet,
  type SkillGroup,
  type SkillSet,
} from "./schema.mts";
import {
  POE2_CLASSES,
  findAscendancy,
  findClass,
  findGem,
} from "./catalog.mts";
import { parseClipboardItem } from "./importers.mts";

function attr(tag: string, name: string): string {
  const m = tag.match(new RegExp(`\\b${name}="([^"]*)"`));
  return m ? decodeXml(m[1]) : "";
}

function decodeXml(s: string): string {
  return s
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&amp;", "&");
}

function encodeXml(s: string): string {
  return s
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

const POB_SLOT_MAP: Record<string, EquipSlot> = {
  "Weapon 1": "Weapon1",
  "Weapon 2": "Offhand1",
  "Weapon 1 Swap": "Weapon2",
  "Weapon 2 Swap": "Offhand2",
  Helmet: "Helm",
  "Body Armour": "BodyArmour",
  Gloves: "Gloves",
  Boots: "Boots",
  Amulet: "Amulet",
  "Ring 1": "Ring1",
  "Ring 2": "Ring2",
  Belt: "Belt",
};

const REVERSE_POB_SLOT_MAP: Record<EquipSlot, string> = {
  Weapon1: "Weapon 1",
  Offhand1: "Weapon 2",
  Weapon2: "Weapon 1 Swap",
  Offhand2: "Weapon 2 Swap",
  Helm: "Helmet",
  BodyArmour: "Body Armour",
  Gloves: "Gloves",
  Boots: "Boots",
  Amulet: "Amulet",
  Ring1: "Ring 1",
  Ring2: "Ring 2",
  Belt: "Belt",
};

function uid(prefix: string, idx: number): string {
  return `${prefix}-${Date.now().toString(36)}-${idx}`;
}

export function parsePobXml(xml: string, buildName?: string): BuildDocument {
  const trimmed = xml.trim();
  if (!trimmed.includes("<PathOfBuilding")) {
    throw new Error("Некорректный XML-файл Path of Building 2.");
  }

  const buildTagMatch = trimmed.match(/<Build\b[^>]*>/);
  const buildTag = buildTagMatch?.[0] ?? "";
  const rawClass = attr(buildTag, "className") || "Sorceress";
  const rawAsc = attr(buildTag, "ascendClassName") || "";
  const level = Math.max(1, Math.min(100, Number(attr(buildTag, "level")) || 1));
  const mainSocketGroup = Math.max(1, Number(attr(buildTag, "mainSocketGroup")) || 1);
  const cls = findClass(rawClass);
  const defaultAscId = findAscendancy(cls, rawAsc);

  // Parse <Items>
  const itemsBlockMatch = trimmed.match(/<Items\b([^>]*)>([\s\S]*?)<\/Items>/);
  const activeItemSetAttr = itemsBlockMatch ? attr(itemsBlockMatch[1], "activeItemSet") : "1";
  const itemsBody = itemsBlockMatch?.[2] ?? "";

  const itemsById = new Map<string, BuildItem>();
  const itemRe = /<Item\b([^>]*)>([\s\S]*?)<\/Item>/g;
  let m: RegExpExecArray | null;
  while ((m = itemRe.exec(itemsBody)) !== null) {
    const itemId = attr(m[1], "id");
    const rawText = decodeXml(m[2]).trim();
    if (!itemId || !rawText) continue;
    const parsed = parseClipboardItem(rawText, "pob2");
    parsed.id = `pob-item-${itemId}`;
    itemsById.set(itemId, parsed);
  }

  const equipmentSets: EquipmentSet[] = [];
  const itemSetIdMap = new Map<string, string>();
  const itemSetRe = /<ItemSet\b([^>]*?)(?:\/>|>([\s\S]*?)<\/ItemSet>)/g;
  let eqIdx = 0;
  while ((m = itemSetRe.exec(itemsBody)) !== null) {
    eqIdx++;
    const pobId = attr(m[1], "id") || String(eqIdx);
    const title = attr(m[1], "title") || `Комплект ${eqIdx}`;
    const setId = uid("eq", eqIdx);
    itemSetIdMap.set(pobId, setId);
    const slots = emptySlots();
    const slotRe = /<Slot\b([^>]*?)\/>/g;
    let sm: RegExpExecArray | null;
    while ((sm = slotRe.exec(m[2] ?? "")) !== null) {
      const slotName = attr(sm[1], "name");
      const itemId = attr(sm[1], "itemId");
      const mapped = POB_SLOT_MAP[slotName];
      if (mapped && itemId && itemsById.has(itemId)) {
        slots[mapped] = structuredClone(itemsById.get(itemId)!);
      }
    }
    equipmentSets.push({ id: setId, name: title, activeWeaponSet: 1, slots });
  }
  if (!equipmentSets.length) {
    const slots = emptySlots();
    const slotRe = /<Slot\b([^>]*)\/>/g;
    let sm: RegExpExecArray | null;
    while ((sm = slotRe.exec(itemsBody)) !== null) {
      const slotName = attr(sm[1], "name");
      const itemId = attr(sm[1], "itemId");
      const mapped = POB_SLOT_MAP[slotName];
      if (mapped && itemId && itemsById.has(itemId)) {
        slots[mapped] = structuredClone(itemsById.get(itemId)!);
      }
    }
    const setId = uid("eq", 1);
    itemSetIdMap.set("1", setId);
    equipmentSets.push({ id: setId, name: "Основная экипировка", activeWeaponSet: 1, slots });
  }
  const activeEquipmentId =
    itemSetIdMap.get(activeItemSetAttr) ?? equipmentSets[0].id;

  // Parse <Tree>
  const treeBlockMatch = trimmed.match(/<Tree\b([^>]*)>([\s\S]*?)<\/Tree>/);
  const activeSpecIdx = Math.max(
    1,
    Number(treeBlockMatch ? attr(treeBlockMatch[1], "activeSpec") : "1") || 1,
  );
  const treeBody = treeBlockMatch?.[2] ?? "";
  const trees: PassiveTreeSet[] = [];
  const specRe = /<Spec\b([^>]*?)(?:\/>|>([\s\S]*?)<\/Spec>)/g;
  let spIdx = 0;
  while ((m = specRe.exec(treeBody)) !== null) {
    spIdx++;
    const attrs = m[1];
    const body = m[2] ?? "";
    const title = attr(attrs, "title") || `Дерево ${spIdx}`;
    const classNum = Number(attr(attrs, "classId"));
    const specClass =
      Number.isInteger(classNum) && classNum >= 0 && classNum < POE2_CLASSES.length
        ? POE2_CLASSES[classNum]
        : cls;
    const ascNum = Number(attr(attrs, "ascendClassId"));
    const ascId =
      Number.isInteger(ascNum) && ascNum > 0 && ascNum <= specClass.ascendancies.length
        ? specClass.ascendancies[ascNum - 1].id
        : spIdx === activeSpecIdx
          ? defaultAscId
          : "";
    const nodesStr = attr(attrs, "nodes");
    const allocatedNodeIds = nodesStr
      ? nodesStr
          .split(",")
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n > 0)
      : [specClass.startNodeId];
    const treeVersion = attr(attrs, "treeVersion") || CURRENT_GAME_PATCH;
    const jewels: Record<string, BuildItem> = {};
    const sockRe = /<Socket\b([^>]*)\/>/g;
    let jm: RegExpExecArray | null;
    while ((jm = sockRe.exec(body)) !== null) {
      const nodeId = attr(jm[1], "nodeId");
      const itemId = attr(jm[1], "itemId");
      if (nodeId && itemId && itemsById.has(itemId)) {
        jewels[nodeId] = structuredClone(itemsById.get(itemId)!);
      }
    }
    trees.push({
      id: uid("tree", spIdx),
      name: title,
      classId: specClass.id,
      ascendancyId: ascId,
      allocatedNodeIds,
      jewels,
      treeVersion,
    });
  }
  if (!trees.length) {
    trees.push({
      id: uid("tree", 1),
      name: "Основное дерево",
      classId: cls.id,
      ascendancyId: defaultAscId,
      allocatedNodeIds: [cls.startNodeId],
      jewels: {},
      treeVersion: CURRENT_GAME_PATCH,
    });
  }
  const activeTree = trees[activeSpecIdx - 1] ?? trees[0];

  // Parse <Skills>
  const skillsBlockMatch = trimmed.match(/<Skills\b([^>]*)>([\s\S]*?)<\/Skills>/);
  const activeSkillSetAttr = skillsBlockMatch
    ? attr(skillsBlockMatch[1], "activeSkillSet")
    : "1";
  const skillsBody = skillsBlockMatch?.[2] ?? "";

  function parseSkillGroups(body: string, setIdx: number): SkillGroup[] {
    const groups: SkillGroup[] = [];
    const skillRe = /<Skill\b([^>]*)>([\s\S]*?)<\/Skill>/g;
    let gIdx = 0;
    let sm: RegExpExecArray | null;
    while ((sm = skillRe.exec(body)) !== null) {
      gIdx++;
      const attrs = sm[1];
      const enabled = attr(attrs, "enabled") !== "false";
      const includeInFullDps = attr(attrs, "includeInFullDPS") === "true";
      const label = attr(attrs, "label");
      const slotAttr = attr(attrs, "slot");
      const gems: GemInstance[] = [];
      const gemRe = /<Gem\b([^>]*)\/>/g;
      let gm: RegExpExecArray | null;
      let gemIdx = 0;
      while ((gm = gemRe.exec(sm[2])) !== null) {
        gemIdx++;
        const gAttrs = gm[1];
        const nameSpec = attr(gAttrs, "nameSpec") || attr(gAttrs, "skillId") || "Spark";
        const cat = findGem(nameSpec);
        const isSupport =
          cat?.isSupport ??
          (/support/i.test(nameSpec) || /support/i.test(attr(gAttrs, "gemId")));
        gems.push({
          id: uid(`gem-${setIdx}-${gIdx}`, gemIdx),
          gemId: cat?.id ?? nameSpec.toLowerCase().replace(/\s+/g, "_"),
          name: cat?.name ?? nameSpec,
          level: Math.max(1, Math.min(30, Number(attr(gAttrs, "level")) || 20)),
          quality: Math.max(0, Math.min(30, Number(attr(gAttrs, "quality")) || 0)),
          enabled: attr(gAttrs, "enabled") !== "false",
          isSupport,
        });
      }
      if (!gems.length) continue;
      const mainGem = gems.find((g) => !g.isSupport) ?? gems[0];
      const supports = gems.filter((g) => g.id !== mainGem.id);
      groups.push({
        id: uid(`sg-${setIdx}`, gIdx),
        label: label || mainGem.name,
        enabled,
        includeInFullDps,
        slot: POB_SLOT_MAP[slotAttr],
        mainGem,
        supports,
      });
    }
    return groups;
  }

  const skillSets: SkillSet[] = [];
  const skillSetIdMap = new Map<string, string>();
  const skillSetRe = /<SkillSet\b([^>]*)>([\s\S]*?)<\/SkillSet>/g;
  let ssIdx = 0;
  while ((m = skillSetRe.exec(skillsBody)) !== null) {
    ssIdx++;
    const pobId = attr(m[1], "id") || String(ssIdx);
    const title = attr(m[1], "title") || `Набор камней ${ssIdx}`;
    const id = uid("sk", ssIdx);
    skillSetIdMap.set(pobId, id);
    skillSets.push({ id, name: title, groups: parseSkillGroups(m[2], ssIdx) });
  }
  if (!skillSets.length) {
    const id = uid("sk", 1);
    skillSetIdMap.set("1", id);
    skillSets.push({
      id,
      name: "Основные камни",
      groups: parseSkillGroups(skillsBody, 1),
    });
  }
  const activeSkillSetId =
    skillSetIdMap.get(activeSkillSetAttr) ?? skillSets[0].id;
  const activeSkillSet =
    skillSets.find((s) => s.id === activeSkillSetId) ?? skillSets[0];
  const selectedSkillGroupId =
    activeSkillSet.groups[mainSocketGroup - 1]?.id ??
    activeSkillSet.groups[0]?.id ??
    null;

  const lastTreeByClass: Record<string, string> = {};
  for (const t of trees) {
    if (!lastTreeByClass[t.classId]) lastTreeByClass[t.classId] = t.id;
  }
  lastTreeByClass[activeTree.classId] = activeTree.id;

  const now = Date.now();
  const activeConfigId = uid("cfg", 1);
  return {
    schema: 1,
    id: uid("build", 1),
    name: buildName?.trim() || `${cls.ruName} (PoB 2)`,
    patchVersion: CURRENT_GAME_PATCH,
    source: "pob2",
    classId: activeTree.classId,
    level,
    campaignRewards: [],
    trees,
    lastTreeByClass,
    equipmentSets,
    skillSets,
    configs: [
      {
        id: activeConfigId,
        name: "Активная сборка",
        treeId: activeTree.id,
        equipmentId: activeEquipmentId,
        skillSetId: activeSkillSetId,
      },
    ],
    activeConfigId,
    activeTreeId: activeTree.id,
    activeEquipmentId,
    activeSkillSetId,
    selectedSkillGroupId,
    missingData: {},
    createdAt: now,
    updatedAt: now,
  };
}

function itemToPobText(item: BuildItem): string {
  const lines: string[] = [
    `Rarity: ${item.rarity.toUpperCase()}`,
    item.name,
    item.baseName,
  ];
  if (item.ilvl) lines.push(`Item Level: ${item.ilvl}`);
  if (item.quality > 0) lines.push(`Quality: ${item.quality}`);
  if (item.implicits.length) {
    lines.push(`Implicits: ${item.implicits.length}`);
    for (const m of item.implicits) lines.push(m.text);
  } else {
    lines.push("Implicits: 0");
  }
  for (const m of item.fractured) lines.push(`{fractured}${m.text}`);
  for (const m of item.explicits) lines.push(m.text);
  for (const r of item.runes) lines.push(`{rune}${r}`);
  if (item.corrupted) lines.push("Corrupted");
  return lines.join("\n");
}

export function exportPobXml(build: BuildDocument): {
  xml: string;
  warnings: string[];
} {
  const warnings: string[] = [];
  if (build.configs.length > 1) {
    warnings.push(
      "В Path of Building 2 нет именованных конфигураций со связями общих наборов; экспортированы все наборы и активное сочетание.",
    );
  }
  if (build.campaignRewards.length > 0) {
    warnings.push(
      "Награды кампании Build Helper могут не полностью переноситься в формат PoB 2.",
    );
  }
  if (
    build.missingData.passiveTree ||
    build.missingData.equipment ||
    build.missingData.skills
  ) {
    warnings.push(
      "В билде есть незаполненные разделы после импорта из аккаунта; PoB 2 откроет доступные данные как есть.",
    );
  }

  const cls = findClass(build.classId);
  const activeTreeIdx = Math.max(
    1,
    build.trees.findIndex((t) => t.id === build.activeTreeId) + 1,
  );
  const activeTree = build.trees[activeTreeIdx - 1] ?? build.trees[0];
  const ascObj = cls.ascendancies.find((a) => a.id === activeTree?.ascendancyId);

  const activeEqIdx = Math.max(
    1,
    build.equipmentSets.findIndex((e) => e.id === build.activeEquipmentId) + 1,
  );
  const activeSkIdx = Math.max(
    1,
    build.skillSets.findIndex((s) => s.id === build.activeSkillSetId) + 1,
  );
  const activeSk = build.skillSets[activeSkIdx - 1];
  const mainGroupIdx = activeSk
    ? Math.max(
        1,
        activeSk.groups.findIndex((g) => g.id === build.selectedSkillGroupId) +
          1,
      )
    : 1;

  // Deduplicate items across equipment sets and tree jewels
  const itemList: { numId: number; item: BuildItem }[] = [];
  const itemKeyToNum = new Map<string, number>();
  function registerItem(item: BuildItem): number {
    const key = item.id + "::" + itemToPobText(item);
    const existing = itemKeyToNum.get(key);
    if (existing) return existing;
    const numId = itemList.length + 1;
    itemKeyToNum.set(key, numId);
    itemList.push({ numId, item });
    return numId;
  }

  const specXml = build.trees
    .map((t) => {
      const tCls = findClass(t.classId);
      const classIdx = Math.max(
        0,
        POE2_CLASSES.findIndex((c) => c.id === tCls.id),
      );
      const ascIdx = t.ascendancyId
        ? Math.max(
            0,
            tCls.ascendancies.findIndex((a) => a.id === t.ascendancyId) + 1,
          )
        : 0;
      const sockets = Object.entries(t.jewels)
        .map(([nodeId, jewel]) => {
          const numId = registerItem(jewel);
          return `        <Socket nodeId="${encodeXml(nodeId)}" itemId="${numId}"/>`;
        })
        .join("\n");
      return `    <Spec title="${encodeXml(t.name)}" treeVersion="${encodeXml(t.treeVersion)}" classId="${classIdx}" ascendClassId="${ascIdx}" nodes="${t.allocatedNodeIds.join(",")}">\n      <Sockets>\n${sockets}\n      </Sockets>\n    </Spec>`;
    })
    .join("\n");

  const itemSetsXml = build.equipmentSets
    .map((eq, idx) => {
      const slotLines: string[] = [];
      for (const slot of EQUIP_SLOTS) {
        const it = eq.slots[slot];
        if (!it) continue;
        const numId = registerItem(it);
        slotLines.push(
          `      <Slot name="${encodeXml(REVERSE_POB_SLOT_MAP[slot])}" itemId="${numId}"/>`,
        );
      }
      return `    <ItemSet id="${idx + 1}" title="${encodeXml(eq.name)}">\n${slotLines.join("\n")}\n    </ItemSet>`;
    })
    .join("\n");

  const itemsXml = itemList
    .map(
      ({ numId, item }) =>
        `    <Item id="${numId}">\n${encodeXml(itemToPobText(item))}\n    </Item>`,
    )
    .join("\n");

  const skillSetsXml = build.skillSets
    .map((ss, idx) => {
      const groupsXml = ss.groups
        .map((g) => {
          const allGems = [g.mainGem, ...g.supports];
          const gemLines = allGems
            .map(
              (gem) =>
                `        <Gem nameSpec="${encodeXml(gem.name)}" gemId="${encodeXml(gem.gemId)}" level="${gem.level}" quality="${gem.quality}" enabled="${gem.enabled}"/>`,
            )
            .join("\n");
          const slotAttr = g.slot
            ? ` slot="${encodeXml(REVERSE_POB_SLOT_MAP[g.slot])}"`
            : "";
          return `      <Skill enabled="${g.enabled}" includeInFullDPS="${g.includeInFullDps}" label="${encodeXml(g.label)}"${slotAttr}>\n${gemLines}\n      </Skill>`;
        })
        .join("\n");
      return `    <SkillSet id="${idx + 1}" title="${encodeXml(ss.name)}">\n${groupsXml}\n    </SkillSet>`;
    })
    .join("\n");

  const xml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="${build.level}" className="${encodeXml(cls.name)}" ascendClassName="${encodeXml(ascObj?.name ?? "None")}" mainSocketGroup="${mainGroupIdx}"/>
  <Tree activeSpec="${activeTreeIdx}">
${specXml}
  </Tree>
  <Items activeItemSet="${activeEqIdx}">
${itemsXml}
${itemSetsXml}
  </Items>
  <Skills activeSkillSet="${activeSkIdx}">
${skillSetsXml}
  </Skills>
  <Config/>
</PathOfBuilding>`;

  return { xml, warnings };
}
