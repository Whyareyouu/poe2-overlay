import {
  type Rules,
  type ItemState,
  CADIGAN_RUNE,
  blocked,
  unknown,
  limits,
  currency,
  rulesFor,
  stateIssue,
  combinationIssue,
  isSocketBound,
  isAncientAugment,
} from "./rules.mts";
import { type Request, type Result, applied, ready } from "./transition.mts";

const quality = [
  "CurrencyWeaponQuality",
  "CurrencyMagicQuality",
  "CurrencyArmourQuality",
  "CurrencyFlaskQuality",
  "CurrencyGemQuality",
].map(currency);
const vaalInfusers = [
  "CurrencyIncursionMartialWeaponQuality",
  "CurrencyIncursionCasterWeaponQuality",
  "CurrencyIncursionWeaponOrArmourQualityHigh",
  "CurrencyIncursionJewelleryQuality",
].map(currency);
const sockets = [3, 4, 5].map((x) => currency("CurrencyAddSkillGemSocket" + x));
const artificer = currency("CurrencyAddEquipmentSocket");
const extractionIds = [
  "CurrencyIncursionExtractAllSocketablesCurrency",
  "CurrencyIncursionExtractAllSocketablesBench",
].map(currency);

// Each recipe consumes all three items. Rarity, rolls and level of the new base
// must be read from the result before the next action.
const recipes = [
  [
    "Amulets/FourAmulet11",
    "Amulets/FourAmulet3",
    "Amulets/FourAmulet4",
    "Amulets/FourAmulet5",
  ],
  ...["Jewel", "JewelRadius"].map((prefix) =>
    ["Diamond", "Str", "Dex", "Int"].map((key) => "Jewels/" + prefix + key),
  ),
].map((row) => row.map((id) => "Metadata/Items/" + id));

function reforge(r: Rules, item: ItemState, inputs: ItemState[]): Result {
  const recipe = recipes.find(([, ...ids]) => ids.includes(item.baseId));
  if (recipe) {
    const [baseId, ...ids] = recipe;
    const needed = ids.filter((id) => id !== item.baseId);
    if (!inputs.length) return ready("inputs", needed, true, needed.length);
    if (
      inputs.length !== needed.length ||
      needed.some((id) => !inputs.some((x) => x.baseId === id))
    )
      return blocked("В рецепте нужны все три разные базы.");
    for (const x of inputs) {
      if (!Object.hasOwn(r.c.applicability, x.baseId))
        return unknown("Нет дополнительной базы в каталоге.");
      if (
        x.mirrored ||
        x.corrupted ||
        x.sanctified ||
        x.hidden ||
        x.forgemarks?.length
      )
        return blocked("Дополнительная вещь недоступна для перековки.");
      const issue = stateIssue(rulesFor(r.c, x.baseId), x);
      if (issue) return issue;
    }
    if (!r.c.data.base_items[baseId])
      return unknown("В каталоге нет результата рецепта.");
    return { status: "terminal", outcome: "reforged", baseId };
  }
  // Standard 3-to-1 Forgemaster's Bench reforge for Magic/Rare equipment, jewels, maps.
  if (
    (r.equipment || r.jewel || r.cls === "Map") &&
    (item.rarity === "Magic" || item.rarity === "Rare")
  ) {
    if (!inputs.length)
      return ready("inputs", [item.baseId, item.baseId], true, 2);
    if (
      inputs.length !== 2 ||
      inputs.some((x) => x.baseId !== item.baseId || x.rarity !== item.rarity)
    )
      return blocked(
        "Обычная перековка 3 к 1 требует три предмета одинаковой базы и редкости.",
      );
    for (const x of inputs) {
      if (
        x.mirrored ||
        x.corrupted ||
        x.sanctified ||
        x.hidden ||
        x.forgemarks?.length
      )
        return blocked("Дополнительная вещь недоступна для перековки.");
      const issue = stateIssue(r, x);
      if (issue) return issue;
    }
    return { status: "terminal", outcome: "reforged", baseId: item.baseId };
  }
  return unknown("Не найден проверенный рецепт для этой базы.");
}

export function auxiliaryActions(r: Rules) {
  const catalysts = Object.keys(r.c.consumables).filter((id) =>
    r.jewel
      ? r.c.consumables[id] === "jewel_catalyst"
      : r.canCatalyst && r.c.consumables[id] === "catalyst",
  );
  return [
    ...quality,
    ...vaalInfusers,
    ...sockets,
    artificer,
    extractionIds[0],
    ...catalysts,
    ...r.augments,
    "reforge",
  ];
}

export function applyAuxiliary(
  r: Rules,
  item: ItemState,
  req: Request,
): Result {
  const { id, outcomes } = req;
  const kind = r.c.consumables[id];
  const cap = limits(r, item);

  // Normal non-socket-bound augments can still be inserted/replaced in existing sockets of a corrupted item.
  if (item.corrupted && kind !== "augment") {
    return blocked("После коррапта действие недоступно.");
  }

  if (id === "reforge") return reforge(r, item, req.inputs);
  if (extractionIds.includes(id)) {
    if (!r.equipment)
      return blocked("Orb of Extraction применим только к экипировке.");
    const recoverable = item.augments.filter((a) => !isSocketBound(r, a));
    if (!recoverable.length)
      return blocked(
        "На предмете нет извлекаемых непривязанных вставок (Socket-Bound не возвращаются).",
      );
    return {
      status: "terminal",
      outcome: "extracted",
      recoveredAugments: recoverable,
    };
  }
  if (id === artificer) {
    if (r.gem || !cap.sockets)
      return blocked("Нужна броня или подходящее оружие.");
    if (item.augments.includes(CADIGAN_RUNE))
      return blocked(
        "Cadigan's Epiphany заменила гнёзда Augment на гнездо Jewel.",
      );
    if (item.sockets >= cap.sockets) return blocked("Достигнут предел гнёзд.");
    return applied({ ...item, sockets: item.sockets + 1 });
  }
  if (sockets.includes(id)) {
    const count = sockets.indexOf(id) + 3;
    if (r.gem) {
      if (item.sockets >= count)
        return blocked("Нужен камень умения с меньшим числом гнёзд поддержки.");
      return applied({ ...item, sockets: count });
    }
    if (r.hasGrantedSkills) {
      const current = item.skillSockets ?? 2;
      if (current >= count)
        return blocked(
          "Встроенное умение уже имеет не меньше " + count + " гнёзд поддержки.",
        );
      return applied({ ...item, skillSockets: count });
    }
    return blocked(
      "Нужен камень умения или предмет со встроенным умением с меньшим числом гнёзд поддержки.",
    );
  }
  if (kind === "augment") {
    if (!r.augments.has(id))
      return r.b.pages.length
        ? blocked("Вставка не подходит базе.")
        : unknown("Не проверена таблица вставок.");
    if (item.corrupted && isSocketBound(r, id))
      return blocked(
        "Нельзя устанавливать привязанную вставку (Socket-Bound) в уже осквернённый предмет.",
      );
    if (!item.sockets) return blocked("Нет гнёзд для вставки.");
    if (isAncientAugment(r, id)) {
      if (item.hasOtherAncientAugment === true)
        return blocked(
          "На другом предмете персонажа уже установлен Ancient Augment (лимит — 1 на персонажа).",
        );
      if (item.hasOtherAncientAugment === undefined)
        return unknown(
          "Подтвердите отсутствие другого Ancient Augment на персонаже (лимит — 1 на персонажа).",
        );
    }
    const limit = r.c.data.augments[id].limit;
    const candidateState = (slotIdx: number): ItemState => {
      if (id === CADIGAN_RUNE) {
        return { ...item, sockets: 1, augments: [id] };
      }
      const nextAugs = [...item.augments];
      nextAugs[Math.min(nextAugs.length, slotIdx)] = id;
      return { ...item, augments: nextAugs };
    };
    const slots = Array.from({ length: item.sockets }, (_, i) =>
      String(i),
    ).filter((slot) => {
      const idx = Number(slot);
      const existing = item.augments[idx];
      if (existing && isSocketBound(r, existing)) return false;
      if (id === CADIGAN_RUNE && item.augments.some((a) => isSocketBound(r, a)))
        return false;
      const limitOk =
        !limit ||
        item.augments.every(
          (other, i) =>
            i === idx ||
            (limit === "1"
              ? other !== id
              : r.c.data.augments[other].limit !== limit),
        );
      if (!limitOk) return false;
      // Never offer a replacement that drops a required slot/crafted limit below current affixes.
      return !combinationIssue(r, candidateState(idx));
    });
    if (!slots.length) {
      if (
        item.augments.length >= item.sockets &&
        item.augments.every((a) => isSocketBound(r, a))
      )
        return blocked(
          "Все гнёзда заняты привязанными вставками (Socket-Bound), их нельзя заменить.",
        );
      return blocked(
        "Нет допустимого гнезда (лимит вставок, привязка или текущие модификаторы запрещают замену).",
      );
    }
    if (!outcomes.length) return ready("socket", slots, true);
    if (outcomes.length !== 1 || !slots.includes(outcomes[0]))
      return blocked("Недоступное гнездо.");
    return applied(candidateState(Number(outcomes[0])));
  }
  if (vaalInfusers.includes(id)) {
    const idx = vaalInfusers.indexOf(id);
    const matches = [r.martial, r.caster, r.armour, r.canCatalyst][idx];
    if (!matches) return blocked("Vaal Infuser этого типа не подходит базе.");
    const isCatInfuser = idx === 3;
    if (isCatInfuser && !item.catalyst)
      return blocked("Сначала выберите тип качества катализатора.");
    const start =
      isCatInfuser && r.dualQuality
        ? (item.catalystQuality ?? 0)
        : item.quality;
    if (start < cap.quality)
      return blocked(
        `Сначала доведите качество обычной валютой до ${cap.quality}%.`,
      );
    if (start >= cap.infuserQuality)
      return blocked(
        `Достигнут предел качества (${cap.infuserQuality}%, глобальный максимум ${cap.absoluteQuality}%).`,
      );
    const options = ["improved", "corrupted"];
    if (!outcomes.length) return ready("infuser", options);
    if (outcomes.length !== 1 || !options.includes(outcomes[0]))
      return blocked("Недопустимый исход Vaal Infuser.");
    const nextQual = req.quality;
    if (nextQual === undefined) return ready("quality", []);
    if (nextQual <= start || nextQual > cap.infuserQuality)
      return blocked(
        `Итоговое качество должно быть от ${start + 1}% до ${cap.infuserQuality}%.`,
      );
    return applied({
      ...item,
      ...(isCatInfuser && r.dualQuality
        ? { catalystQuality: nextQual }
        : { quality: nextQual }),
      ...(outcomes[0] === "corrupted" ? { corrupted: true } : {}),
    });
  }
  const catalyst = kind === "catalyst" || kind === "jewel_catalyst";
  if (catalyst || quality.includes(id)) {
    const matches = catalyst
      ? kind === "jewel_catalyst"
        ? r.jewel
        : r.canCatalyst
      : [
          r.martial,
          r.caster,
          r.armour,
          ["LifeFlask", "ManaFlask"].includes(r.cls),
          r.gem,
        ][quality.indexOf(id)];
    if (!matches) return blocked("Качество этого типа неприменимо.");
    const useDual = catalyst && r.dualQuality;
    const currentQual = useDual ? (item.catalystQuality ?? 0) : item.quality;
    const start = catalyst && item.catalyst !== id ? 0 : currentQual;
    if (start >= cap.quality) return blocked("Достигнут предел качества.");
    // Equipment gains depend on ilvl. Accept the observed total, not a guessed increment.
    const value = r.gem ? Math.min(cap.quality, start + 5) : req.quality;
    if (value === undefined) return ready("quality", []);
    if (value <= start || value > cap.quality)
      return blocked("Недопустимое итоговое качество.");
    if (useDual) {
      return applied({
        ...item,
        catalyst: id,
        catalystQuality: value,
      });
    }
    return applied({
      ...item,
      quality: value,
      catalyst: catalyst ? id : item.catalyst,
    });
  }
  if (
    ["essence", "desecration"].includes(kind) ||
    id.includes("/CurrencyVerisiumAlloy") ||
    id.includes("/EndgameDistilledEmotion")
  )
    return r.b.pages.length
      ? blocked("Этот расходник не подходит базе.")
      : unknown("Нет проверенной привязки расходника к базе.");
  return unknown("Эффект расходника не проверен для этой версии.");
}
