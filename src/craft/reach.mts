import { checkGoal } from "./goal.mts";
import {
  limits as slotLimits,
  remainingSlots,
  type ItemState,
  type Rules,
  type Target,
} from "./rules.mts";

export type ReachState = "have" | "now" | "later" | "never";

export interface ModReach {
  modId: string;
  via?: string;
  state: ReachState;
  why?: string;
}

export function diagnoseReach(
  r: Rules,
  item: ItemState,
  target: Target,
): ModReach {
  const m = r.mods[target.modId];
  if (!m) {
    return {
      modId: target.modId,
      via: target.via,
      state: "never",
      why: "Мод отсутствует в каталоге.",
    };
  }

  // Already present on the item at this tier or better?
  const targetTier = r.b.normal.find((t) => t.modId === target.modId);
  for (const a of item.affixes) {
    if (a.modId === target.modId) {
      return {
        modId: target.modId,
        via: target.via,
        state: "have",
        why: "Уже есть на предмете.",
      };
    }
    if (targetTier?.tierByLevel) {
      const existingTier = r.b.normal.find((t) => t.modId === a.modId);
      if (
        existingTier &&
        existingTier.family === targetTier.family &&
        existingTier.side === targetTier.side &&
        existingTier.tierByLevel &&
        existingTier.tierByLevel <= targetTier.tierByLevel
      ) {
        return {
          modId: target.modId,
          via: target.via,
          state: "have",
          why: `Уже есть тир выше или равный (T${existingTier.tierByLevel}).`,
        };
      }
    }
  }

  if (item.corrupted || item.doubleCorrupted) {
    return {
      modId: target.modId,
      via: target.via,
      state: "never",
      why: "Предмет осквернён (Corrupted) — добавлять моды нельзя.",
    };
  }
  if (item.mirrored) {
    return {
      modId: target.modId,
      via: target.via,
      state: "never",
      why: "Предмет отражён (Mirrored) — крафт невозможен.",
    };
  }
  if (item.sanctified) {
    return {
      modId: target.modId,
      via: target.via,
      state: "never",
      why: "Предмет освящён (Sanctified) — крафт невозможен.",
    };
  }

  // Item level check (normal & desecrated mods).
  if (!target.via && item.ilvl !== null && m.required_level > item.ilvl) {
    return {
      modId: target.modId,
      via: target.via,
      state: "never",
      why: `Нужен iLvl ${m.required_level} (сейчас ${item.ilvl}).`,
    };
  }

  // Fractured group collision.
  const fracturedConflict = item.affixes.find(
    (a) =>
      a.fractured &&
      r.mods[a.modId]?.groups.some((g) => m.groups.includes(g)),
  );
  if (fracturedConflict) {
    return {
      modId: target.modId,
      via: target.via,
      state: "never",
      why: "Конфликт с закреплённым (Fractured) модом той же группы.",
    };
  }

  const check = checkGoal(r, item, [target]);
  if (check.status === "blocked") {
    return {
      modId: target.modId,
      via: target.via,
      state: "never",
      why: check.reason,
    };
  }

  // Non-fractured group conflict -> reachable after removing the conflicting mod.
  const removableConflict = item.affixes.find(
    (a) =>
      !a.fractured &&
      r.mods[a.modId]?.groups.some((g) => m.groups.includes(g)),
  );
  if (removableConflict) {
    return {
      modId: target.modId,
      via: target.via,
      state: "later",
      why: "Сначала нужно убрать конфликтующий мод той же группы.",
    };
  }

  // Desecrated slot already occupied.
  if (
    r.desecrated.has(target.modId) &&
    !r.normal.has(target.modId) &&
    item.affixes.some((a) => a.desecrated || r.desecrated.has(a.modId))
  ) {
    return {
      modId: target.modId,
      via: target.via,
      state: "later",
      why: "Уже есть Desecrated-мод — сначала уберите его (Omen of Light + Annulment).",
    };
  }

  // Crafted slot already occupied.
  if (
    target.via &&
    item.affixes.some((a) => a.crafted)
  ) {
    return {
      modId: target.modId,
      via: target.via,
      state: "later",
      why: "Уже есть Crafted-мод — сначала освободите слот.",
    };
  }

  // Side slot fullness check.
  const side =
    m.generation_type === "prefix" || m.generation_type === "suffix"
      ? m.generation_type
      : null;
  if (side) {
    const free = remainingSlots(r, item);
    if (free[side] <= 0) {
      if (item.rarity === "Normal") {
        return {
          modId: target.modId,
          via: target.via,
          state: "later",
          why: "Сначала повысьте редкость (Transmutation / Alchemy).",
        };
      }
      if (item.rarity === "Magic" && !r.magicOnly) {
        return {
          modId: target.modId,
          via: target.via,
          state: "later",
          why: "Повысьте редкость до Rare (Regal Orb / Essence).",
        };
      }
      const cap = slotLimits(r, item);
      if (cap[side] > 0) {
        return {
          modId: target.modId,
          via: target.via,
          state: "later",
          why:
            side === "prefix"
              ? "Все префиксы заняты — освободите слот (Annul / Chaos)."
              : "Все суффиксы заняты — освободите слот (Annul / Chaos).",
        };
      }
    }
  }

  return {
    modId: target.modId,
    via: target.via,
    state: "now",
  };
}
