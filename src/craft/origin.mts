import { influenceTagForMod, type ItemState, type Rules } from "./rules.mts";

type AffixEntry = ItemState["affixes"][number];

export type OriginKind =
  | "fracture"
  | "desecrated"
  | "bloodmark"
  | "forgemark"
  | "crafted"
  | "corrupt"
  | "influence"
  | "normal";

export interface AffixOrigin {
  kind: OriginKind;
  badge: string;
  detail: string;
}

export interface CraftClue {
  icon: "fracture" | "essence" | "abyss" | "quality" | "socket" | "vaal" | "sanctified";
  title: string;
  text: string;
}

export function originOfAffix(r: Rules, a: AffixEntry): AffixOrigin {
  if (a.fractured) {
    return {
      kind: "fracture",
      badge: "Fractured",
      detail: "Закреплено Fracturing Orb или Forgemark — не снимается.",
    };
  }
  if (r.bloodmark.has(a.modId)) {
    return {
      kind: "bloodmark",
      badge: "Bloodmark",
      detail: "Модификатор Bloodmark (Bloodvial).",
    };
  }
  if (a.desecrated || r.desecrated.has(a.modId)) {
    return {
      kind: "desecrated",
      badge: "Abyss",
      detail: "Добавлено костью Abyss и раскрыто в Well of Souls.",
    };
  }
  if (a.crafted || a.via) {
    const viaName = a.via ? r.c.data.base_items[a.via]?.name : undefined;
    return {
      kind: "crafted",
      badge: viaName ? viaName : "Crafted",
      detail: viaName
        ? `Гарантированно добавлено через ${viaName}.`
        : "Добавлено сущностью, сплавом или на станке.",
    };
  }
  if (r.corrupted.has(a.modId) || r.corruptionUpgrade.has(a.modId)) {
    return {
      kind: "corrupt",
      badge: "Vaal",
      detail: "Получено осквернением (Vaal Orb).",
    };
  }
  const inf = influenceTagForMod(r, a.modId);
  if (inf) {
    return {
      kind: "influence",
      badge: `Влияние · ${inf}`,
      detail: `Открыто через руну влияния (${inf}).`,
    };
  }
  return {
    kind: "normal",
    badge: "Обычный",
    detail: "Из стандартного пула модификаторов базы.",
  };
}

export function itemCraftingClues(r: Rules, item: ItemState): CraftClue[] {
  const clues: CraftClue[] = [];
  const fractured = item.affixes.filter((a) => a.fractured);
  const crafted = item.affixes.filter((a) => a.crafted || a.via);
  const desecrated = item.affixes.filter(
    (a) => a.desecrated || r.desecrated.has(a.modId),
  );
  const fullAbyss = item.corrupted && desecrated.length >= 4;

  if (fractured.length) {
    clues.push({
      icon: "fracture",
      title: "Закреплённый мод",
      text: "Использован Fracturing Orb или Forgemark — закреплённый мод защищён от перебросов.",
    });
  }
  if (crafted.length) {
    clues.push({
      icon: "essence",
      title: r.jewel ? "Liquid Emotion" : "Сущность / Сплав",
      text: r.jewel
        ? "Применена Liquid Emotion (мод помечен как Crafted)."
        : "Есть Crafted-мод от сущности, сплава или Bloodmark.",
    });
  }
  if (desecrated.length && !fullAbyss) {
    clues.push({
      icon: "abyss",
      title: "Использована кость Abyss",
      text:
        desecrated.length === 1
          ? "1 Desecrated-мод (раскрыт в Well of Souls)."
          : `${desecrated.length} Desecrated-модов.`,
    });
  }
  if (item.quality >= 20 || (item.catalyst && (item.catalystQuality ?? 0) > 0)) {
    clues.push({
      icon: "quality",
      title: item.catalyst
        ? `Катализатор (${item.catalystQuality ?? 0}%)`
        : `Качество ${item.quality}%`,
      text: item.catalyst
        ? `Усилены профильные моды катализатором ${item.catalyst}.`
        : item.quality > 20
          ? "Качество выше 20% (Vaal Infuser или исключительная база)."
          : "Повышены базовые характеристики предмета.",
    });
  }
  if (item.sockets > 0 || item.augments.length > 0) {
    clues.push({
      icon: "socket",
      title: `Гнёзд: ${item.sockets}${item.augments.length ? `, рун: ${item.augments.length}` : ""}`,
      text: "Гнёзда добавляются через Artificer's Orb (сверх лимита — через Vaal Orb).",
    });
  }
  if (fullAbyss) {
    clues.push({
      icon: "abyss",
      title: "Полный Abyss (Omen of Putrefaction)",
      text: `${desecrated.length} Desecrated-модов и статус Corrupted — предмет пересобран через Omen of Putrefaction.`,
    });
  } else if (item.corrupted || item.doubleCorrupted) {
    clues.push({
      icon: "vaal",
      title: item.doubleCorrupted ? "Двойной коррапт" : "Осквернено в финале",
      text: item.corruption
        ? "Vaal Orb добавил коррапт-зачарование."
        : "Финальный шаг через Vaal Orb — дальнейший крафт закрыт.",
    });
  }
  if (item.sanctified) {
    clues.push({
      icon: "sanctified",
      title: "Sanctified",
      text: "Применён Divine Orb с Omen of Sanctification.",
    });
  }

  return clues;
}
