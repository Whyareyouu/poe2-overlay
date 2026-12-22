import {
  parseDescription,
  chaosDamage,
  withoutSource,
  type ModifierBlock,
} from "../item.ts";
import {
  plainText,
  statTemplate,
  rollRange as range,
  statNumber,
} from "../item-text.mts";
import { isAffix } from "../totals.ts";
import { type Catalog, rarities } from "./catalog.mts";
import { type Mod } from "./schema.mts";
import {
  type Affix,
  type Rules,
  type ItemState,
  itemState,
  rulesFor,
  validValues,
  crafted,
} from "./rules.mts";
import {
  calculateItem,
  effectKey,
  rawValue,
  type Clarification,
} from "./properties.mts";

type Description = ReturnType<typeof parseDescription>;

const shape = (s: string) => statTemplate(s.replaceAll("—", "-"));
function clean(line: string) {
  return withoutSource(line).replace(
    / \((?:corrupted|unscalable value)\)$/i,
    "",
  );
}

const CATALYST_LABEL_TO_TAG: Record<string, string> = {
  life: "life",
  mana: "mana",
  defence: "defences",
  defences: "defences",
  defense: "defences",
  defenses: "defences",
  physical: "physical",
  fire: "fire",
  cold: "cold",
  lightning: "lightning",
  chaos: "chaos",
  attack: "attack",
  caster: "caster",
  speed: "speed",
  attribute: "attribute",
  attributes: "attribute",
  minion: "minion",
};

function parseCatalystLine(
  r: Rules,
  text: string,
): { catalyst?: string; tag?: string; quality?: number } {
  const m = text.match(/^Quality \(([^)]+?)(?: Modifiers?)?\): \+(\d+)%/im);
  if (!m) return {};
  const label = m[1].trim().toLowerCase();
  const tag = CATALYST_LABEL_TO_TAG[label];
  const quality = Number(m[2]);
  if (!tag || !Number.isInteger(quality) || quality < 0) return {};
  const wantKind = r.jewel ? "jewel_catalyst" : "catalyst";
  const wantTag = tag + "_catalyst";
  const id = Object.keys(r.c.consumables).find(
    (k) =>
      r.c.consumables[k] === wantKind &&
      r.c.data.base_items[k]?.tags.includes(wantTag),
  );
  return { catalyst: id, tag, quality };
}

function unscaleCatalystStat(
  displayed: number,
  min: number,
  max: number,
  catQual: number,
): number {
  const scale = (v: number) => Math.trunc((v * (100 + catQual)) / 100);
  // Search exact pre-catalyst integer roll in [min, max] matching displayed value.
  for (let v = min; v <= max; v++) {
    if (scale(v) === displayed) return v;
  }
  return displayed;
}

// Match complete lines, not Trade IDs or averages. RePoE's text can
// present a different order than the advanced clipboard description.
function readRolls(
  m: Mod,
  lines: string[],
  catalystTag?: string,
  catQual = 0,
) {
  if (!m.text || !lines.length) return;
  const templates = plainText(m.text).split("\n");
  if (templates.length !== lines.length) return;
  const enhanced =
    !!catalystTag && catQual > 0 && m.implicit_tags.includes(catalystTag);
  const scaleInt = (v: number) => Math.trunc((v * (100 + catQual)) / 100);
  const remaining = lines.map(clean);
  const values: number[] = [];
  for (const template of templates) {
    const index = remaining.findIndex(
      (line) => shape(line.replace(range, "")) === shape(template),
    );
    if (index < 0) return;
    const [line] = remaining.splice(index, 1);
    const given = [...line.matchAll(range)];
    const expected = [...template.matchAll(range)];
    if (
      given.length &&
      (given.length !== expected.length ||
        given.some((g, i) => {
          const gLo = +g[1],
            gHi = +g[2],
            eLo = +expected[i][1],
            eHi = +expected[i][2];
          if (gLo === eLo && gHi === eHi) return false;
          if (enhanced && gLo === scaleInt(eLo) && gHi === scaleInt(eHi))
            return false;
          return true;
        }))
    )
      return;
    values.push(
      ...(line.replace(range, "").match(statNumber) ?? []).map(Number),
    );
  }
  if (m.stats.every((s) => s.min === s.max)) {
    const fixed = templates.flatMap((x) =>
      (x.match(statNumber) ?? []).map(Number),
    );
    if (
      fixed.length === values.length &&
      fixed.every(
        (x, i) =>
          x === values[i] || (enhanced && scaleInt(x) === values[i]),
      )
    )
      return m.stats.map((s) => s.min);
    return;
  }
  // Hidden damage conversion on some weapon bases has no printed number.
  const visible = m.stats.filter(
    (s) => !s.id.startsWith("local_weapon_implicit_hidden_"),
  );
  if (visible.length !== values.length) return;
  let index = 0;
  const raw = m.stats.map((s) => {
    if (s.id.startsWith("local_weapon_implicit_hidden_")) {
      return s.min === s.max ? s.min : NaN;
    }
    const rawVal = rawValue(s.id, values[index++]);
    return enhanced
      ? unscaleCatalystStat(rawVal, s.min, s.max, catQual)
      : rawVal;
  });
  if (validValues(m, raw)) return raw;
}

function candidates(
  r: Rules,
  item: ItemState,
  block: ModifierBlock,
  catalystTag?: string,
  catQual = 0,
) {
  const name = block.header?.match(/"([^"]+)"/)?.[1];
  const isCraftedFlag =
    !!block.flags?.crafted || block.tag === "crafted";
  const isFracturedFlag =
    !!block.flags?.fractured || block.tag === "fractured";
  const isDesecratedFlag =
    !!block.flags?.desecrated || block.tag === "desecrated";
  const implicit =
    !!block.flags?.implicit ||
    block.tag === "implicit" ||
    /corrupt/i.test(block.header ?? "");
  const options: Affix[] = [];
  function consider(modId: string, via?: string, forceCrafted = false) {
    const m = r.mods[modId];
    if (block.side && block.side !== m.generation_type) return;
    if (name && m.name && name !== m.name) return;
    if (!implicit && !via && m.required_level > (item.ilvl ?? 0)) return;
    const willBeCrafted = forceCrafted || crafted({ modId, via });
    if (!implicit && willBeCrafted !== isCraftedFlag) return;
    const values = readRolls(m, block.lines, catalystTag, catQual);
    if (!values) return;
    options.push({
      modId,
      values,
      ...(via ? { via } : {}),
      ...(willBeCrafted ? { crafted: true } : {}),
      ...(isFracturedFlag ? { fractured: true } : {}),
      ...(isDesecratedFlag ? { desecrated: true } : {}),
    });
  }
  if (implicit) {
    for (const id of r.b.base.implicits) consider(id);
    if (item.corrupted) {
      for (const id of r.corrupted) consider(id);
      for (const id of r.corruptionUpgrade) consider(id);
    }
  } else if (isAffix(block.tag)) {
    const naturalIds = new Set([...r.normal, ...r.extraNormal]);
    for (const set of r.influencePools.values())
      for (const id of set) naturalIds.add(id);
    if (isCraftedFlag) {
      for (const [via, rule] of r.guaranteed)
        for (const id of rule.mods) consider(id, via, true);
      // If a copied Crafted modifier has no uniquely matched consumable source,
      // preserve its Crafted flag via normal ID match with unknownSource so we
      // never silently treat it as a free natural affix.
      if (!options.length) {
        for (const id of naturalIds) {
          const m = r.mods[id];
          if (block.side && block.side !== m.generation_type) continue;
          if (name && m.name && name !== m.name) continue;
          const values = readRolls(m, block.lines, catalystTag, catQual);
          if (!values) continue;
          options.push({
            modId: id,
            values,
            crafted: true,
            unknownSource: true,
            ...(isFracturedFlag ? { fractured: true } : {}),
          });
        }
      }
    } else if (isDesecratedFlag) {
      for (const id of r.normal) consider(id);
      for (const id of r.desecrated) consider(id);
    } else {
      for (const id of naturalIds) consider(id);
      if (isFracturedFlag) {
        for (const id of r.bloodmark) consider(id);
      }
    }
  }
  return options;
}

function readBlocks(
  r: Rules,
  item: ItemState,
  blocks: ModifierBlock[],
  issues: Clarification[],
  catalystTag?: string,
  catQual = 0,
) {
  const unresolved: ModifierBlock[] = [];
  const plain = blocks.filter((b) => !b.header && isAffix(b.tag));
  // A normal copy can merge two physical rolls or split a hybrid. A
  // plausible single-line match alone cannot settle that ambiguity.
  const hybridLines = new Set<string>();
  if (plain.length > 1) {
    const shapes = new Set(plain.map((b) => shape(clean(b.lines[0]))));
    for (const id of r.normal) {
      const lines = plainText(r.mods[id].text ?? "")
        .split("\n")
        .map(shape);
      if (lines.length > 1 && lines.every((x) => shapes.has(x)))
        lines.forEach((x) => hybridLines.add(x));
    }
  }
  for (const [i, block] of blocks.entries()) {
    if (
      block.tag === "skill" ||
      (block.lines.every((x) => x.startsWith("Grants Skill:")) &&
        block.lines.length)
    )
      continue;
    const field = "blocks[" + i + "]";
    const text = block.lines.map(clean).join("\n");
    if (block.tag === "rune") {
      const ids = [...r.augmentLines]
        .filter(([, line]) => line && effectKey(line) === effectKey(text))
        .map(([id]) => id);
      if (ids.length === 1) item.augments.push(ids[0]);
      else {
        unresolved.push(block);
        issues.push({
          field,
          reason: "Уточните вставку и количество занятых гнёзд для " + text,
          candidates: ids,
        });
      }
      continue;
    }
    const hidden =
      /(?:unrevealed|hidden|desecrated (?:prefix|suffix)$)/i.test(text) ||
      (block.tag === "desecrated" && !text);
    if (hidden) {
      const side =
        block.side ?? text.match(/\b(prefix|suffix)\b/i)?.[1].toLowerCase();
      if (!item.hidden && (side === "prefix" || side === "suffix")) {
        item.hidden = { side, minimum: 0 };
        issues.push({
          field: "hidden.minimum",
          reason:
            "Уточните минимальный уровень свойства по расходнику десекрации.",
        });
      } else {
        unresolved.push(block);
        issues.push({ field, reason: "Уточните сторону скрытого свойства." });
      }
      continue;
    }
    const matches = candidates(r, item, block, catalystTag, catQual);
    if (
      matches.length !== 1 ||
      (!block.header && hybridLines.has(shape(text)))
    ) {
      unresolved.push(block);
      issues.push({
        field,
        reason:
          "Уточните источник, тир и значения свойства «" +
          (text || block.header) +
          "». Скопируйте расширенное описание.",
        candidates: matches.map((m) =>
          m.via ? m.modId + " via " + m.via : m.modId,
        ),
      });
      continue;
    }
    const [a] = matches;
    if (block.tier && !a.via && block.tag !== "desecrated") {
      const tier = r.b.normal.find((x) => x.modId === a.modId)?.tierByLevel;
      if (tier && tier !== block.tier)
        issues.push({
          field: field + ".tier",
          reason:
            "В описании тир " +
            block.tier +
            ", по уровню в каталоге " +
            tier +
            ". Уточните модификатор " +
            a.modId +
            ".",
        });
    }
    if (r.b.base.implicits.includes(a.modId)) {
      const values = (item.implicitValues ??= {});
      if (values[a.modId])
        issues.push({
          field,
          reason: "Повтор встроенного свойства " + a.modId,
        });
      else values[a.modId] = a.values!;
    } else if (
      r.corrupted.has(a.modId) ||
      r.corruptionUpgrade.has(a.modId)
    ) {
      if (!item.corruption) {
        item.corruption = a.modId;
        item.corruptionValues = a.values;
      } else if (item.doubleCorrupted && !item.secondCorruption) {
        item.secondCorruption = a.modId;
        item.secondCorruptionValues = a.values;
      } else {
        issues.push({ field, reason: "Уточните свойства коррапта." });
      }
    } else {
      if (a.unknownSource) {
        issues.push({
          field,
          reason:
            "Свойство помечено как Crafted, но точный расходник (эссенция/сплав) не определён — подтвердите источник.",
        });
      }
      item.affixes.push(a);
    }
  }
  return unresolved;
}

function compareDescription(
  text: string,
  description: Description,
  calculated: ReturnType<typeof calculateItem>,
  issues: Clarification[],
) {
  if (calculated.status !== "calculated") return;
  const p = calculated.properties;
  const observed = description.item;
  function compare(field: string, actual: unknown, predicted: unknown) {
    if (actual != null && JSON.stringify(actual) !== JSON.stringify(predicted))
      issues.push({
        field,
        reason:
          "В описании " +
          JSON.stringify(actual) +
          ", расчёт " +
          JSON.stringify(predicted ?? null) +
          ". Проверьте базу, качество и свойства.",
      });
  }
  for (const k of ["armour", "evasion", "energyShield", "spirit"] as const) {
    compare(
      k,
      k === "evasion" ? observed.stats.evasionRating : observed.stats[k],
      p[k]?.value,
    );
  }
  const fieldValue = (id: string) =>
    description.parsed.filters.find(
      (f) => f.group === "equipment_filters" && f.id === id,
    )?.min;
  compare("block", fieldValue("block"), p.block?.value);
  compare(
    "attacksPerSecond",
    observed.attacksPerSecond,
    p.attacksPerSecond?.value,
  );
  compare("critChance", fieldValue("crit"), p.critChance?.value);
  const ward = text.match(/^Ward: (\d+)/m);
  if (ward) compare("ward", +ward[1], p.ward?.value);
  const chaos = chaosDamage(text);
  if (chaos)
    compare(
      "chaos",
      [chaos.min, chaos.max],
      p.chaos ? [p.chaos.min, p.chaos.max] : null,
    );
  const ends = ({ min, max }: { min: number; max?: number }) => [min, max];
  compare(
    "physical",
    observed.physicalDamage?.map(ends),
    p.physical ? [ends(p.physical)] : [],
  );
  compare(
    "elemental",
    observed.elementalDamage?.map(ends),
    p.elemental.map(ends),
  );
  for (const key of ["fire", "cold", "lightning"] as const)
    compare(
      key,
      observed[`${key}Damage`]?.map(ends),
      p.elemental.filter((x) => x.element === key).map(ends),
    );
}

// A draft is for correction only. Only a complete, verified import
// exposes "item" for actions and goal checks.
export function importItem(c: Catalog, text: string, baseId?: string) {
  const description = parseDescription(text);
  const { item: copy, parsed, blocks } = description;
  const issues: Clarification[] = [];
  const bases = c.data.base_items;
  const ids = Object.keys(bases).filter((id) => bases[id].name === parsed.base);
  const byClass = ids.filter(
    (id) => c.data.item_classes[bases[id].item_class].name === copy.itemClass,
  );
  const knownClass = Object.values(c.data.item_classes).some(
    (cls) => cls.name === copy.itemClass,
  );
  const choices = knownClass ? byClass : ids;
  const selected = baseId ?? (choices.length === 1 ? choices[0] : undefined);
  if (!selected || !choices.includes(selected))
    issues.push({
      field: "baseId",
      reason: "Уточните ID базы «" + parsed.base + "».",
      candidates: choices,
    });
  const gemLevel =
    parsed.rarity === "Gem"
      ? parsed.filters.find((f) => f.id === "gem_level")?.min
      : undefined;
  if (
    copy.itemLevel == null
      ? !gemLevel
      : !Number.isInteger(copy.itemLevel) ||
        copy.itemLevel < 1 ||
        copy.itemLevel > 100
  )
    issues.push({
      field: "ilvl",
      reason: "Укажите уровень предмета (Item Level) от 1 до 100.",
    });
  const rarity = parsed.rarity === "Gem" ? "Normal" : parsed.rarity;
  if (!rarities.some((x) => x === rarity))
    issues.push({ field: "rarity", reason: "Уточните редкость предмета." });
  if (issues.length || !selected)
    return { status: "unknown" as const, blocks, issues };
  const r = rulesFor(c, selected);
  const catInfo = parseCatalystLine(r, text);
  const plainQualityMatch = text.match(/^Quality: \+(\d+)%/m);
  const plainQuality = plainQualityMatch ? Number(plainQualityMatch[1]) : 0;
  const doubleCorrupted = /^Twice Corrupted$/m.test(text);
  const quality = r.dualQuality
    ? plainQuality
    : catInfo.quality ?? copy.quality;
  const catalystQuality = r.dualQuality ? catInfo.quality : undefined;
  const catQual = r.dualQuality ? (catalystQuality ?? 0) : (catInfo.catalyst ? quality : 0);
  const item = itemState.parse({
    baseId: selected,
    rarity,
    ilvl: copy.itemLevel ?? null,
    gemLevel,
    quality,
    ...(catInfo.catalyst ? { catalyst: catInfo.catalyst } : {}),
    ...(catalystQuality !== undefined ? { catalystQuality } : {}),
    sockets: copy.sockets,
    corrupted: copy.corrupted || doubleCorrupted,
    ...(doubleCorrupted ? { doubleCorrupted: true } : {}),
    mirrored: copy.mirrored,
    unidentified: !copy.identified,
    sanctified: /^Sanctified$/m.test(text),
  });
  const unresolved = readBlocks(
    r,
    item,
    blocks,
    issues,
    catInfo.tag,
    catQual,
  );
  const calculated = calculateItem(r, item);
  issues.push(...calculated.issues);
  if (!issues.length) compareDescription(text, description, calculated, issues);
  if (issues.length) {
    const free = calculated.free && { ...calculated.free };
    const uncertain = unresolved.filter((b) => isAffix(b.tag));
    if (free)
      for (const side of ["prefix", "suffix"] as const)
        free[side] -= uncertain.filter((b) => b.side === side).length;
    return {
      status: "unknown" as const,
      blocks,
      issues,
      draft: item,
      free:
        uncertain.some((b) => !b.side) ||
        item.unidentified ||
        unresolved.some((b) => b.tag === "rune") ||
        (free && (free.prefix < 0 || free.suffix < 0))
          ? undefined
          : free,
    };
  }
  return { ...calculated, blocks, item };
}
