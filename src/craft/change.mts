import type { Objective } from "./objective.mts";
import type { ItemState, Rules } from "./rules.mts";

export type InlineAsk = "remove" | "replace" | "value";

export interface InlineAnswer {
  ok: boolean;
  title: string;
  text: string;
  suggestions: string[];
}

export function lockReason(item: ItemState): string | null {
  if (item.corrupted || item.doubleCorrupted) {
    return "Предмет осквернён (Corrupted) — снимать, менять или добавлять моды нельзя.";
  }
  if (item.mirrored) {
    return "Предмет отражён (Mirrored) — любые изменения заблокированы.";
  }
  if (item.sanctified) {
    return "Предмет освящён (Sanctified) — дальнейший крафт невозможен.";
  }
  return null;
}

/**
 * Instant diagnostic answer when the player clicks Remove / Replace / Reroll value
 * on an affix directly on the item card.
 */
export function answerAffixEdit(
  r: Rules,
  item: ItemState,
  modId: string,
  ask: InlineAsk,
): InlineAnswer {
  const locked = lockReason(item);
  if (locked) {
    return { ok: false, title: "Предмет заблокирован", text: locked, suggestions: [] };
  }
  const affix = item.affixes.find((a) => a.modId === modId);
  if (!affix) {
    return {
      ok: false,
      title: "Мод не найден",
      text: "Этого модификатора нет на текущем предмете.",
      suggestions: [],
    };
  }
  if (affix.fractured) {
    return {
      ok: false,
      title: "Нельзя изменить (Fractured)",
      text: "Закреплённый мод и его числовое значение зафиксированы навсегда.",
      suggestions: [],
    };
  }
  const mod = r.mods[modId];
  if (ask === "value") {
    const hasRange = mod?.stats.some((s) => s.min !== s.max) ?? false;
    if (!hasRange) {
      return {
        ok: false,
        title: "Фиксированное значение",
        text: "У этого мода нет диапазона ролла — Divine Orb его не изменит.",
        suggestions: [],
      };
    }
    const suggestions = ["Divine Orb"];
    if (r.canCatalyst || r.jewel) {
      suggestions.push("Профильный Catalyst (усиливает значение без риска)");
    }
    return {
      ok: true,
      title: "Можно перебросить значение",
      text: "Divine Orb перебрасывает все незакреплённые числовые роллы в пределах их тиров.",
      suggestions,
    };
  }

  const side =
    mod?.generation_type === "prefix"
      ? "prefix"
      : mod?.generation_type === "suffix"
        ? "suffix"
        : null;
  const suggestions: string[] = [];
  if (affix.desecrated || r.desecrated.has(modId)) {
    suggestions.push("Omen of Light + Orb of Annulment (гарантированно снимает Desecrated)");
  }
  if (side === "prefix") {
    suggestions.push("Omen of Sinistral Annulment + Orb of Annulment");
    suggestions.push("Omen of Sinistral Erasure + Chaos Orb");
  } else if (side === "suffix") {
    suggestions.push("Omen of Dextral Annulment + Orb of Annulment");
    suggestions.push("Omen of Dextral Erasure + Chaos Orb");
  } else {
    suggestions.push("Orb of Annulment");
    suggestions.push("Chaos Orb");
  }
  if (mod) {
    const lvls = item.affixes
      .filter((a) => !a.fractured)
      .map((a) => r.mods[a.modId]?.required_level ?? 0);
    const minLvl = Math.min(...lvls);
    if (mod.required_level === minLvl && lvls.some((l) => l > minLvl)) {
      suggestions.unshift("Omen of Whittling + Chaos Orb (бьёт в мод с минимальным iLvl)");
    }
  }

  return {
    ok: true,
    title: ask === "remove" ? "Можно убрать" : "Можно заменить",
    text:
      ask === "remove"
        ? "Мод можно пометить как нежелательный и рассчитать оптимальный маршрут его снятия."
        : "Укажите желаемый мод вместо этого — планировщик сохранит остальные нужные аффиксы.",
    suggestions,
  };
}

/**
 * Converts inline card edits ("remove these mods, add these mods, keep the rest")
 * into a full Objective ready for our craft planner.
 */
export function buildObjectiveFromCardEdit(
  r: Rules,
  item: ItemState,
  edits: {
    removeModIds: string[];
    addModIds: string[];
  },
): Objective {
  const removeSet = new Set(edits.removeModIds);
  const goal: Objective = [];

  // Keep existing non-removed affixes as protected required targets.
  for (const a of item.affixes) {
    if (removeSet.has(a.modId)) continue;
    if (!r.mods[a.modId]) continue;
    goal.push({
      priority: "required",
      count: 1,
      protect: true,
      choices: [
        {
          kind: "mod",
          modId: a.modId,
          via: a.via,
          better: true,
          fractured: !!a.fractured,
          minimum: [],
        },
      ],
    });
  }

  // Explicitly forbid removed affixes so planner removes/replaces them.
  for (const modId of removeSet) {
    if (!r.mods[modId]) continue;
    goal.push({
      priority: "unwanted",
      count: 1,
      protect: false,
      choices: [
        {
          kind: "mod",
          modId,
          better: false,
          fractured: false,
          minimum: [],
        },
      ],
    });
  }

  // Add newly desired mods as required targets.
  for (const modId of edits.addModIds) {
    if (!r.mods[modId]) continue;
    goal.push({
      priority: "required",
      count: 1,
      protect: false,
      choices: [
        {
          kind: "mod",
          modId,
          better: true,
          fractured: false,
          minimum: [],
        },
      ],
    });
  }

  return goal;
}
