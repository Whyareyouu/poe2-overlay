import {
  type Rules,
  type ItemState,
  type Target,
  activeInfluenceTags,
  blocked,
  unknown,
  currency,
  combinationIssue,
  sourceIssue,
  stateIssue,
  rareIssue,
  forcedFracture,
  influenceTagForMod,
  influenceMechanicToRune,
  isSocketBound,
  limits,
  remainingSlots,
  effectiveNormalIds,
  pool,
} from "./rules.mts";

export type GoalTarget = Target & { fractured?: boolean };
export type GoalOpenSlots = { prefix?: number; suffix?: number };
const BREACH_ESSENCE = currency("CurrencyCorruptedEssenceBreach");

// Structural feasibility for a set of exact tiers, independent of prices and roll odds.
// Current removable affixes can be replaced. Fractured affixes must coexist with the goal.
export function checkGoal(
  r: Rules,
  item: ItemState,
  targets: GoalTarget[],
  extra: { openSlots?: GoalOpenSlots } = {},
) {
  const issue = stateIssue(r, item);
  if (issue) return issue;
  const openPrefix = extra.openSlots?.prefix ?? 0;
  const openSuffix = extra.openSlots?.suffix ?? 0;
  const seen = new Set<string>();
  const missing: GoalTarget[] = [];
  const neededInfluenceRunes = new Set<string>();

  for (const t of targets) {
    if (seen.has(t.modId)) return blocked("Одно свойство указано дважды.");
    seen.add(t.modId);
    const already =
      (!t.fractured && item.corruption === t.modId) ||
      item.affixes.some(
        (a) =>
          a.modId === t.modId &&
          (!t.via || a.via === t.via) &&
          (!t.fractured || !!a.fractured),
      );
    if (already) continue;

    // Check influence rune requirement separately so a goal can recommend socketing the rune.
    const infTag = !t.via ? influenceTagForMod(r, t.modId) : undefined;
    if (infTag) {
      const m = r.mods[t.modId];
      if (m.required_level > (item.ilvl ?? 0))
        return blocked("Нужен уровень предмета от " + m.required_level + ".");
      if (!activeInfluenceTags(item).includes(infTag)) {
        const runeId = influenceMechanicToRune[infTag];
        const cap = limits(r, item);
        const canSocket =
          cap.sockets > 0 &&
          (item.augments.length < cap.sockets ||
            item.augments.some((a) => !isSocketBound(r, a)));
        if (!canSocket)
          return blocked(
            `Нет свободного или заменяемого гнезда для руны влияния ${r.c.data.base_items[runeId]?.name ?? runeId}.`,
          );
        neededInfluenceRunes.add(runeId);
      }
      missing.push(t);
      continue;
    }

    const problem = sourceIssue(r, item, t);
    if (problem) return problem;
    missing.push(t);
  }

  const currentFree = remainingSlots(r, item);
  const openSlotsAlreadyMet =
    currentFree.prefix >= openPrefix && currentFree.suffix >= openSuffix;
  if (!missing.length && openSlotsAlreadyMet)
    return { status: "met" as const, reason: "Все свойства уже есть." };

  if (item.mirrored || item.sanctified || item.doubleCorrupted)
    return blocked("Предмет больше нельзя изменять.");
  if (item.corrupted)
    return unknown(
      "Обычный крафт закрыт. Исход повторного коррапта не подтверждён.",
    );

  // Validate explicit fracture requirements.
  const lockedExisting = item.affixes.filter((a) => a.fractured);
  const missingFractured = missing.filter(
    (t) => t.fractured || forcedFracture(r, t),
  );
  for (const t of missing) {
    if (t.fractured) {
      if (
        r.desecrated.has(t.modId) ||
        item.affixes.some((a) => a.modId === t.modId && a.desecrated)
      )
        return blocked("Десекрированное свойство нельзя закрепить.");
    }
  }
  const missingManualFracture = missing.filter(
    (t) => t.fractured && !forcedFracture(r, t),
  );
  if (missingManualFracture.length > 1)
    return blocked("Сферой фрактуры можно закрепить только одно свойство.");
  if (missingManualFracture.length > 0 && lockedExisting.length > 0)
    return blocked(
      "На предмете уже закреплено другое свойство — повторная фрактура невозможна.",
    );

  const corruption = missing.filter((t) => r.corrupted.has(t.modId));
  if (corruption.length > 1)
    return unknown("Не подтверждена комбинация нескольких свойств коррапта.");
  const additions = missing.filter((t) => !r.corrupted.has(t.modId));
  const required = item.affixes.filter(
    (a) =>
      a.fractured ||
      (seen.has(a.modId) && !missing.some((t) => t.modId === a.modId)),
  );
  // If a target mod is already present unfractured and we require it to be fractured,
  // don't duplicate it in `final.affixes`.
  const requiredIds = new Set(required.map((a) => a.modId));
  const finalAffixes = [
    ...required,
    ...additions
      .filter((a) => !requiredIds.has(a.modId))
      .map((a) => ({
        modId: a.modId,
        ...(a.via ? { via: a.via, crafted: true } : {}),
        ...(a.fractured || forcedFracture(r, a) ? { fractured: true } : {}),
      })),
  ];
  const augsWithInfluence = [
    ...item.augments,
    ...[...neededInfluenceRunes].filter((id) => !item.augments.includes(id)),
  ];
  const final: ItemState = {
    ...item,
    hidden: undefined,
    forgemarks: undefined,
    augments: augsWithInfluence,
    affixes: finalAffixes,
  };
  const magic = { ...final, rarity: "Magic" as const };
  const needsRareForOpenSlots =
    (openPrefix > 0 || openSuffix > 0) &&
    (remainingSlots(r, magic).prefix < openPrefix ||
      remainingSlots(r, magic).suffix < openSuffix);
  const rare =
    item.rarity === "Rare" ||
    additions.some(
      (a) =>
        a.via ||
        a.fractured ||
        r.desecrated.has(a.modId) ||
        r.bloodmark.has(a.modId),
    ) ||
    needsRareForOpenSlots ||
    !!combinationIssue(r, magic);
  if (rare && item.rarity !== "Rare") {
    const problem = rareIssue(r, item);
    if (problem) return problem;
  }
  const finalState: ItemState = {
    ...final,
    rarity: rare ? "Rare" : "Magic",
  };
  const problem = combinationIssue(r, finalState);
  if (problem) return problem;

  // Check open-slot feasibility on the final target layout.
  const finalFree = remainingSlots(r, finalState);
  if (finalFree.prefix < openPrefix || finalFree.suffix < openSuffix)
    return blocked(
      `Цель не оставляет требуемое число свободных слотов (нужно свободных П:${openPrefix} / С:${openSuffix}, остаётся П:${finalFree.prefix} / С:${finalFree.suffix}).`,
    );

  const fromLocked: ItemState = {
    ...finalState,
    affixes: lockedExisting,
  };
  for (const a of additions) {
    if (a.via || r.bloodmark.has(a.modId)) continue;
    const isAlreadyOnItem = item.affixes.some((x) => x.modId === a.modId);
    if (isAlreadyOnItem) continue;
    if (!pool(r, fromLocked, [a.modId]).length)
      return blocked("Теги закреплённых свойств исключают этот модификатор.");
  }
  const upgrades = additions.filter(
    (t) => t.via && r.guaranteed.get(t.via)?.upgrade,
  );
  if (upgrades.length > 1 || (upgrades.length && item.rarity === "Rare"))
    return blocked("Повышение с Magic до Rare возможно только один раз.");

  const forcedAdds = additions.filter((t) => forcedFracture(r, t));
  if (forcedAdds.length > 0 && lockedExisting.length > 0) {
    // Only Essence of the Breach after existing fracture is unverified (medium confidence in 1.0 guides);
    // keep forced-fracture ban for everything else (e.g., Contempt).
    if (forcedAdds.every((t) => t.via === BREACH_ESSENCE))
      return unknown(
        "Применимость Essence of the Breach после уже состоявшейся фрактуры описана в гайдах 1.0 со средней уверенностью и требует проверки в клиенте.",
      );
    return blocked("Уже есть закреплённое свойство.");
  }
  if (missingFractured.length > 1) {
    const allBreachPlusOne =
      missingFractured.length === 2 &&
      missingFractured.some((t) => t.via === BREACH_ESSENCE) &&
      missingFractured.some((t) => t.via !== BREACH_ESSENCE);
    if (allBreachPlusOne)
      return unknown(
        "Порядок Fracturing Orb → Essence of the Breach описан в гайдах 1.0 со средней уверенностью (обратный порядок заблокирован).",
      );
    return blocked("Нельзя закрепить несколько свойств одновременно.");
  }

  const preparation: string[] = [];
  if (item.hidden)
    preparation.push("Раскройте скрытое свойство и выберите вариант.");
  if (item.forgemarks?.length)
    preparation.push("Перекуйте наложенные метки кузни на Reforging Bench.");
  for (const runeId of neededInfluenceRunes) {
    const runeName = r.c.data.base_items[runeId]?.name ?? runeId;
    preparation.push(`Вставьте руну влияния ${runeName} до броска.`);
  }
  if (additions.length && item.rarity === "Normal")
    preparation.push(
      "Поднимите редкость до Magic с помощью Orb of Transmutation.",
    );
  if (rare && item.rarity !== "Rare")
    preparation.push(
      upgrades.length
        ? "Поднимите редкость до Rare с помощью " +
            r.c.data.base_items[upgrades[0].via!].name +
            "."
        : "Поднимите редкость до Rare с помощью Regal Orb.",
    );
  const withExisting: ItemState = {
    ...item,
    hidden: undefined,
    forgemarks: undefined,
    augments: augsWithInfluence,
    rarity: rare ? "Rare" : "Magic",
  };
  const newAdditions = additions.filter(
    (a) => !item.affixes.some((x) => x.modId === a.modId),
  );
  if (
    newAdditions.some(
      (a) =>
        !a.via &&
        !r.bloodmark.has(a.modId) &&
        !pool(r, withExisting, [a.modId]).length,
    ) ||
    combinationIssue(r, {
      ...withExisting,
      affixes: [...item.affixes, ...newAdditions],
    }) ||
    !openSlotsAlreadyMet
  )
    preparation.push("Освободите место или удалите конфликтующее свойство.");
  if (additions.some((t) => r.desecrated.has(t.modId)))
    preparation.push("Проведите десекрацию и раскройте свойство.");
  if (additions.some((t) => r.bloodmark.has(t.modId)))
    preparation.push("Наложите подходящую Bloodmark на суффикс до первой фрактуры.");
  if (additions.some((t) => t.via && !r.guaranteed.get(t.via)?.upgrade)) {
    preparation.push("Оставьте заменяемое свойство для расходника.");
  }
  if (missingManualFracture.length) {
    preparation.push(
      "Подготовьте 4 закрепляемых аффикса и примените Fracturing Orb.",
    );
  }
  if (corruption.length)
    preparation.push("Завершите остальные изменения до применения Vaal Orb.");
  return preparation.length
    ? { status: "prepare" as const, reason: preparation.join(" "), preparation }
    : { status: "possible" as const, reason: "Свойства совместимы." };
}

export function goalSources(r: Rules) {
  const mods: Target[] = [
    ...r.normal,
    ...r.extraNormal,
    ...r.desecrated,
    ...r.corrupted,
    ...r.bloodmark,
  ].map((modId) => ({ modId }));
  const seen = new Set(mods.map((m) => m.modId));
  for (const set of r.influencePools.values()) {
    for (const modId of set) {
      if (!seen.has(modId)) {
        seen.add(modId);
        mods.push({ modId });
      }
    }
  }
  for (const [via, rule] of r.guaranteed)
    for (const modId of rule.mods) mods.push({ modId, via });
  return mods;
}

export function goalOptions(r: Rules, item: ItemState) {
  const issue = stateIssue(r, item);
  if (issue) return issue;
  return goalSources(r)
    .map((t) => ({ ...t, ...checkGoal(r, item, [t]) }))
    .filter((x) => x.status !== "blocked" && x.status !== "unknown");
}
