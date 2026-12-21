import { z } from "zod";
import {
  type Rules,
  type Problem,
  type Side,
  type ItemState,
  blocked,
  unknown,
  currency,
  limits,
  pool,
  combinationIssue,
  stateIssue,
  rareIssue,
  forcedFracture,
  validValues,
} from "./rules.mts";
import { auxiliaryActions, applyAuxiliary } from "./equipment.mts";

import {
  actionRequest,
  type Request,
  type Result,
  applied,
  ready,
} from "./transition.mts";
const orbs = new Map<string, { family: string; minimum: number }>();
for (const [family, levels] of Object.entries({
  UpgradeToMagic: [0, 44, 70],
  AddModToMagic: [0, 44, 70],
  UpgradeMagicToRare: [0, 35, 50],
  AddModToRare: [0, 35, 50],
  RerollRare: [0, 35, 50],
  RemoveMod: [0],
  UpgradeToRare: [0],
  FractureRare: [0],
  ModValues: [0],
  Corrupt: [0],
  IncursionDoubleCorrupt: [0],
  IncursionCorruptTablet: [0],
  UpgradeRandomly: [0],
  Duplicate: [0],
})) {
  levels.forEach((minimum, i) =>
    orbs.set(currency("Currency" + family + (i ? i + 1 : "")), {
      family,
      minimum,
    }),
  );
}

// Omen IDs use the same keys as the catalog. Only a matching trigger can consume one.
const triggers: Record<string, string[]> = {
  UpgradeMagicToRare: ["RegalPrefix", "RegalSuffix"],
  UpgradeToRare: ["AlchemyMaximumPrefixes", "AlchemyMaximumSuffixes"],
  AddModToRare: [
    "ExaltAddTwoMods",
    "ExaltAddPrefixes",
    "ExaltAddSuffixes",
    "ExaltConsumeQuality",
  ],
  RemoveMod: [
    "AnnulRemoveTwoMods",
    "AnnulRemovePrefixes",
    "AnnulRemoveSuffixes",
    "AnnulRemoveAbyssMod",
  ],
  RerollRare: ["ChaosLowestLevelMod", "ChaosPrefix", "ChaosSuffix"],
  replace: ["PerfectEssencePrefix", "PerfectEssenceSuffix"],
  bone: [
    "AbyssAddPrefixes",
    "AbyssAddSuffixes",
    "AbyssGuarenteeLichTypeMod1",
    "AbyssGuarenteeLichTypeMod2",
    "AbyssGuarenteeLichTypeMod3",
  ],
  reveal: ["AbyssRerollOptions"],
  ModValues: ["DivineRerollImplicits", "DivineSanctify"],
  Corrupt: ["VaalRemoveDoNothingOutcome"],
  UpgradeRandomly: ["ChanceNotDestroy", "ChanceAncientOrb"],
};
const lichTags = ["ulaman_mod", "amanamu_mod", "kurgal_mod"];
function isAbyss(r: Rules, a: ItemState["affixes"][number]) {
  return a.desecrated || r.desecrated.has(a.modId);
}
function revealPool(r: Rules, item: ItemState) {
  const h = item.hidden!;
  const free = { ...item, hidden: undefined };
  const special = pool(r, free, r.desecrated, h.minimum, h.side);
  return {
    special,
    all: [...special, ...pool(r, free, r.normal, h.minimum, h.side)],
  };
}
function reveal(r: Rules, item: ItemState, req: Request): Result {
  const h = item.hidden;
  if (!h) return blocked("Нет скрытого свойства для раскрытия.");
  if (req.id === "choose") {
    if (!h.options) return blocked("Сначала раскройте варианты.");
    const id = req.outcomes[0];
    if (!id) return ready("choose", h.options, true);
    if (
      !h.options.includes(id) ||
      req.outcomes.length !== 1 ||
      !revealPool(r, item).all.includes(id)
    )
      return blocked("Выберите одно из предложенных свойств.");
    return applied({
      ...item,
      hidden: undefined,
      affixes: [...item.affixes, { modId: id, desecrated: true }],
    });
  }
  if (req.id === "reroll" ? !h.reroll || !h.options : h.options)
    return blocked("Повторное раскрытие недоступно.");
  const { special, all } = revealPool(r, item);
  if (all.length < 3)
    return unknown("В каталоге недостаточно вариантов раскрытия.");
  const options = req.outcomes;
  if (!options.length) return ready(req.id, all, false, 3);
  if (
    options.length !== 3 ||
    new Set(options).size !== 3 ||
    options.some((id) => !all.includes(id))
  )
    return blocked("Нужны три разных допустимых варианта.");
  if (
    special.length &&
    !options.some(
      (id) =>
        special.includes(id) &&
        (!h.lich ||
          r.mods[id].spawn_weights.some((w) => w.tag === h.lich && w.weight)),
    )
  )
    return blocked("Отсутствует гарантированное свойство десекрации.");
  return applied({
    ...item,
    hidden: { ...h, options, reroll: req.omens.length > 0 },
  });
}

type OmenEffects = {
  has: (name: string) => boolean;
  side?: Side;
  lich: string[];
};
function omenEffects(
  r: Rules,
  family: string,
  omens: string[],
): OmenEffects | Problem {
  const allowed = (Object.hasOwn(triggers, family) ? triggers[family] : []).map(
    (x) => currency("OmenOn" + x),
  );
  if (new Set(omens).size !== omens.length)
    return blocked("Предзнаменование указано дважды.");
  for (const omen of omens) {
    if (r.c.consumables[omen] !== "omen")
      return unknown("Неизвестное предзнаменование.");
    if (!allowed.includes(omen))
      return Object.values(triggers)
        .flat()
        .some((x) => currency("OmenOn" + x) === omen)
        ? blocked("Предзнаменование не действует на эту операцию.")
        : unknown("Не проверено действие предзнаменования.");
  }
  const has = (name: string) => omens.includes(currency("OmenOn" + name));
  const prefix = omens.some(
    (x) => x.endsWith("Prefix") || x.endsWith("Prefixes"),
  );
  const suffix = omens.some(
    (x) => x.endsWith("Suffix") || x.endsWith("Suffixes"),
  );
  const side: Side | undefined = prefix
    ? "prefix"
    : suffix
      ? "suffix"
      : undefined;
  const lich = lichTags.filter((_, i) =>
    has("AbyssGuarenteeLichTypeMod" + (i + 1)),
  );
  if (
    (prefix && suffix) ||
    lich.length > 1 ||
    (family === "ModValues" && omens.length > 1)
  )
    return blocked("Несовместимые предзнаменования.");
  return { has, side, lich };
}

function divineOrb(
  r: Rules,
  item: ItemState,
  req: Request,
  { has }: OmenEffects,
): Result {
  const { affixes } = item;
  if (has("DivineSanctify")) {
    if (item.rarity !== "Rare")
      return blocked("Для освящения нужна редкая вещь.");
    return { status: "terminal", outcome: "sanctified" };
  }
  const implicit = has("DivineRerollImplicits");
  const ids = (
    implicit
      ? r.b.base.implicits
      : affixes.filter((a) => !a.fractured).map((a) => a.modId)
  ).filter((x) => r.mods[x].stats.some((s) => s.min !== s.max));
  if (!ids.length) return blocked("Нет изменяемых числовых значений.");
  const values = req.values;
  if (!values) return ready("values", ids, false, ids.length);
  if (
    ids.length !== Object.keys(values).length ||
    ids.some((x) => !values[x] || !validValues(r.mods[x], values[x]))
  )
    return blocked(
      "Нужны значения каждого изменяемого свойства в пределах тира.",
    );
  return applied(
    implicit
      ? { ...item, implicitValues: { ...item.implicitValues, ...values } }
      : {
          ...item,
          affixes: affixes.map((a) =>
            values[a.modId] ? { ...a, values: values[a.modId] } : a,
          ),
        },
  );
}

// Orbs share a family across tiers. Essences either upgrade Magic to Rare or
// replace an affix. Everything else keeps its own ID.
export function actionFamily(r: Rules, id: string) {
  const guarantee = r.guaranteed.get(id);
  return (
    orbs.get(id)?.family ??
    (guarantee
      ? guarantee.upgrade
        ? "upgrade"
        : "replace"
      : r.c.consumables[id] === "desecration"
        ? "bone"
        : id)
  );
}

function evaluate(r: Rules, item: ItemState, req: Request): Result {
  const issue = stateIssue(r, item);
  if (issue) return issue;
  const { id, omens, outcomes } = req;
  const orb = orbs.get(id),
    guarantee = r.guaranteed.get(id);
  const family = actionFamily(r, id);
  if (item.mirrored || item.sanctified)
    return blocked("Изменения зеркальной или освящённой вещи запрещены.");
  const double = family === "IncursionDoubleCorrupt";
  if (item.doubleCorrupted || !!item.corrupted !== double)
    return blocked(
      double
        ? "Нужна уже осквернённая вещь."
        : "После коррапта действие недоступно.",
    );
  if (
    !["reveal", "choose", "reroll", "reforge"].includes(id) &&
    !Object.hasOwn(r.c.consumables, id)
  )
    return unknown("Нет такого расходника в каталоге.");
  if (req.inputs.length && id !== "reforge")
    return blocked("Лишние исходные предметы.");
  if (
    (req.values && family !== "ModValues") ||
    (req.quality !== undefined &&
      !["quality_currency", "catalyst", "jewel_catalyst"].includes(
        r.c.consumables[id],
      ))
  )
    return blocked("Параметры не соответствуют действию.");
  if (
    outcomes.length &&
    (family === "ModValues" ||
      family === "Duplicate" ||
      (!orb &&
        !guarantee &&
        family !== "bone" &&
        r.c.consumables[id] !== "augment" &&
        !["reveal", "reroll", "choose"].includes(id)))
  )
    return blocked("Лишний исход.");
  const effects = omenEffects(r, family, omens);
  if ("status" in effects) return effects;
  const { has } = effects;
  if (["reveal", "reroll", "choose"].includes(id)) return reveal(r, item, req);
  if (item.hidden)
    return blocked("Сначала завершите раскрытие скрытого свойства.");
  if (!orb && !guarantee && family !== "bone")
    return applyAuxiliary(r, item, req);
  const { rarity } = item;
  if (family === "Duplicate") {
    if (!r.equipment) return blocked("Зеркало требует экипируемую вещь.");
    return applied({ ...item, mirrored: true });
  }
  if (family === "UpgradeRandomly") {
    if (rarity !== "Normal" || r.gem)
      return blocked("Для Orb of Chance нужна обычная база.");
    if (item.chanceEligible === undefined)
      return unknown(
        "Нужно подтвердить наличие доступной уникальной версии этой базы.",
      );
    if (!item.chanceEligible)
      return blocked("Нет доступной уникальной версии.");
    const options = has("ChanceAncientOrb")
      ? ["unique-class"]
      : ["unique", has("ChanceNotDestroy") ? "unchanged" : "destroyed"];
    if (!outcomes.length) return ready("chance", options);
    if (outcomes.length !== 1 || !options.includes(outcomes[0]))
      return blocked("Недопустимый исход Orb of Chance.");
    return outcomes[0] === "unchanged"
      ? applied(item)
      : { status: "terminal", outcome: outcomes[0] };
  }
  if (family === "Corrupt" || double || family === "IncursionCorruptTablet") {
    if (
      (double && !(r.equipment || r.jewel)) ||
      r.tablet !== (family === "IncursionCorruptTablet")
    )
      return blocked("Расходник не подходит классу.");
    const options = [...r.corrupted].filter(
      (x) => r.mods[x].required_level <= (item.ilvl ?? 0),
    );
    if (!has("VaalRemoveDoNothingOutcome") && !double)
      options.push("unchanged");
    if (double) options.push("destroyed");
    // Other outcomes require re-import, never infer an unchanged item from missing data.
    options.push("modified");
    if (!outcomes.length) return ready("corrupt", options);
    const [result] = outcomes;
    if (outcomes.length !== 1 || !options.includes(result))
      return blocked("Недопустимый исход коррапта.");
    if (result === "destroyed" || result === "modified")
      return { status: "terminal", outcome: result };
    return applied({
      ...item,
      corrupted: true,
      doubleCorrupted: double,
      corruption: result === "unchanged" ? undefined : result,
      corruptionValues: undefined,
    });
  }
  if (r.gem) return blocked("У камня нет обычных аффиксов.");
  if (family === "ModValues") return divineOrb(r, item, req, effects);
  return changeAffixes(
    r,
    item,
    req,
    effects,
    family,
    orb?.minimum ?? (id.endsWith("High") ? 40 : 0),
  );
}

function changeAffixes(
  r: Rules,
  item: ItemState,
  req: Request,
  effects: OmenEffects,
  family: string,
  minimum: number,
): Result {
  const { id, outcomes } = req;
  const { side, lich, has } = effects;
  const { rarity, affixes } = item;
  const rare = rarity === "Rare",
    magic = rarity === "Magic";
  const guarantee = r.guaranteed.get(id);
  if (item.ilvl === null || item.ilvl < minimum)
    return blocked("Минимальный уровень предмета — " + minimum + ".");
  if (
    (family === "UpgradeToMagic" && rarity !== "Normal") ||
    (["AddModToMagic", "UpgradeMagicToRare", "upgrade"].includes(family) &&
      !magic) ||
    (family === "UpgradeToRare" && rare) ||
    (family === "RemoveMod" && !magic && !rare) ||
    (["AddModToRare", "RerollRare", "FractureRare", "bone", "replace"].includes(
      family,
    ) &&
      !rare)
  )
    return blocked("Не подходит текущая редкость предмета.");
  const upgrade = ["UpgradeMagicToRare", "UpgradeToRare", "upgrade"].includes(
    family,
  );
  if (upgrade) {
    const reason = rareIssue(r, item);
    if (reason) return reason;
  }
  let next = { ...item };
  if (upgrade) next.rarity = "Rare";
  if (family === "UpgradeToMagic") next.rarity = "Magic";
  let index = 0;
  const finish = (): Result =>
    index === outcomes.length ? applied(next) : blocked("Лишний исход.");
  if (family === "FractureRare") {
    const ids = affixes.filter((a) => !isAbyss(r, a)).map((a) => a.modId);
    if (affixes.some((a) => a.fractured) || ids.length < 4)
      return blocked(
        "Нужны четыре закрепляемых свойства и ни одного закреплённого.",
      );
    if (!outcomes.length) return ready("fracture", ids);
    const modId = outcomes[index++];
    if (!ids.includes(modId)) return blocked("Свойство нельзя закрепить.");
    next.affixes = affixes.map((a) =>
      a.modId === modId ? { ...a, fractured: true } : a,
    );
    return finish();
  }
  if (has("ExaltConsumeQuality")) {
    if (!item.catalyst || !item.quality)
      return blocked("Нет качества от катализатора.");
    next.quality = 0;
    next.catalyst = undefined;
  }
  const guaranteed = (state: ItemState) =>
    guarantee!.mods.filter((modId) => {
      const a = { modId, via: id };
      if (forcedFracture(r, a) && state.affixes.some((x) => x.fractured))
        return false;
      return !combinationIssue(r, { ...state, affixes: [...state.affixes, a] });
    });
  const hiddenSides = (state: ItemState) =>
    (["prefix", "suffix"] as const).filter(
      (s) =>
        (!side || s === side) &&
        (pool(r, state, r.desecrated, minimum, s, lich[0]).length ||
          (!lich.length && pool(r, state, r.normal, minimum, s).length)),
    );
  let remove = ["RemoveMod", "RerollRare", "replace"].includes(family);
  if (family === "bone") {
    if (!r.b.mechanisms?.desecrated)
      return r.b.pages.length
        ? blocked("Десекрация недоступна на этой базе.")
        : unknown("Нет таблицы десекрации.");
    if (
      !r.bone ||
      !["", "Low", "High"].some(
        (s) => currency("AbyssalBenchTicket" + r.bone + s) === id,
      )
    )
      return id.endsWith("Breach")
        ? unknown("Особый пул Breach не проверен.")
        : blocked("Нужна другая кость.");
    if (id.endsWith("Low") && item.ilvl > 64)
      return blocked("Максимальный уровень предмета — 64.");
    if (affixes.some((a) => isAbyss(r, a)))
      return blocked("Уже есть десекрированное свойство.");
    if (lich.length && !["Weapon", "Jewellery"].includes(r.bone))
      return blocked("Гарантия лича доступна для оружия и украшений.");
    if (affixes.some((a) => r.mods[a.modId].groups.includes("EssenceAbyss")))
      return unknown("Не проверено повышение тира меткой Бездны.");
    const cap = limits(r, item);
    remove = affixes.length === cap.prefix + cap.suffix;
  }
  if (remove) {
    const count = has("AnnulRemoveTwoMods") ? 2 : 1;
    for (let i = 0; i < count; i++) {
      const after = (modId: string) => ({
        ...next,
        affixes: next.affixes.filter((a) => a.modId !== modId),
      });
      let candidates = next.affixes.filter(
        (a) =>
          !a.fractured &&
          (!side ||
            family === "bone" ||
            r.mods[a.modId].generation_type === side) &&
          (!has("AnnulRemoveAbyssMod") || isAbyss(r, a)),
      );
      if (has("ChaosLowestLevelMod")) {
        const lowest = Math.min(
          ...candidates.map((a) => r.mods[a.modId].required_level),
        );
        candidates = candidates.filter(
          (a) => r.mods[a.modId].required_level === lowest,
        );
      }
      const ids = candidates
        .map((a) => a.modId)
        .filter((x) =>
          family === "replace"
            ? guaranteed(after(x)).length
            : family === "bone"
              ? hiddenSides(after(x)).length
              : family === "RerollRare"
                ? pool(r, after(x), r.normal, minimum).length
                : true,
        );
      if (ids.length < count - i)
        return blocked("Нет подходящих свойств для удаления или замены.");
      if (index === outcomes.length) return ready("remove", ids);
      const modId = outcomes[index++];
      if (!ids.includes(modId)) return blocked("Это свойство нельзя удалить.");
      next = after(modId);
    }
    if (family === "RemoveMod") return finish();
  }
  if (family === "bone") {
    const sides = hiddenSides(next);
    if (!sides.length)
      return blocked("Нет места или подходящего свойства для десекрации.");
    if (index === outcomes.length) return ready("hide", sides);
    const picked = outcomes[index++];
    const selected = sides.find((x) => x === picked);
    if (!selected) return blocked("Недоступная сторона десекрации.");
    next.hidden = { side: selected, minimum, lich: lich[0] };
    return finish();
  }
  if (guarantee) {
    const ids = guaranteed(next);
    if (!ids.length)
      return blocked("Конфликт семейства, закрепления или лимита мест.");
    if (ids.length > 1 && index === outcomes.length)
      return ready("guarantee", ids);
    const modId = ids.length === 1 ? ids[0] : outcomes[index++];
    if (!ids.includes(modId)) return blocked("Расходник не даёт это свойство.");
    const a = { modId, via: id };
    next.affixes = [...next.affixes, { ...a, fractured: forcedFracture(r, a) }];
    return finish();
  }
  return addRolls(r, next, family, minimum, effects, outcomes.slice(index));
}

function addRolls(
  r: Rules,
  next: ItemState,
  family: string,
  minimum: number,
  { has, side }: OmenEffects,
  outcomes: string[],
): Result {
  let index = 0;
  if (family === "UpgradeToRare")
    next.affixes = next.affixes.filter((a) => a.fractured);
  const count =
    family === "UpgradeToRare"
      ? 4 - next.affixes.length
      : has("ExaltAddTwoMods")
        ? 2
        : 1;
  for (let i = 0; i < count; i++) {
    let addSide = family === "RerollRare" ? undefined : side;
    const cap = limits(r, next);
    const free = side
      ? cap[side] -
        next.affixes.filter((a) => r.mods[a.modId].generation_type === side)
          .length
      : cap.prefix + cap.suffix - next.affixes.length;
    if (family === "UpgradeToRare" && side && free <= 0)
      addSide = side === "prefix" ? "suffix" : "prefix";
    if (family !== "UpgradeToRare" && free < count - i)
      return blocked("Недостаточно свободных мест для добавления.");
    const ids = pool(r, next, r.normal, minimum, addSide);
    if (!ids.length) return blocked("Нет совместимых модификаторов.");
    if (index === outcomes.length) return ready("add", ids);
    const modId = outcomes[index++];
    if (!ids.includes(modId))
      return blocked("Модификатор недоступен на этом шаге.");
    next.affixes = [...next.affixes, { modId }];
  }
  return index === outcomes.length ? applied(next) : blocked("Лишний исход.");
}

export function action(
  r: Rules,
  item: ItemState,
  input: z.input<typeof actionRequest>,
) {
  const req = actionRequest.parse(input);
  const result = evaluate(r, item, req);
  if (result.status === "applied") {
    const problem = stateIssue(r, result.item);
    if (problem) return problem;
  }
  if (result.status !== "applied" && result.status !== "terminal")
    return result;
  const consumed = [...(r.c.consumables[req.id] ? [req.id] : []), ...req.omens];
  if (req.id === "reforge")
    return {
      ...result,
      consumed,
      consumedBases: [item, ...req.inputs].map((x) => x.baseId),
    };
  return { ...result, consumed };
}

// Single omens and pairs that the rules accept for this action on this item.
export function omenOptions(r: Rules, item: ItemState, id: string) {
  const family = actionFamily(r, id);
  const ids = (Object.hasOwn(triggers, family) ? triggers[family] : [])
    .map((x) => currency("OmenOn" + x))
    .filter((x) => r.c.consumables[x] === "omen");
  const sets = ids.map((x) => [x]);
  for (let i = 0; i < ids.length; i++)
    for (let j = i + 1; j < ids.length; j++) sets.push([ids[i], ids[j]]);
  return sets.filter((omens) =>
    ["ready", "applied", "terminal"].includes(
      action(r, item, { id, omens }).status,
    ),
  );
}

export function availableActions(r: Rules, item: ItemState) {
  const ids = [
    ...orbs.keys(),
    ...r.guaranteed.keys(),
    ...auxiliaryActions(r),
    "reveal",
    "choose",
    "reroll",
  ];
  if (r.bone)
    for (const suffix of ["", "Low", "High"])
      ids.push(currency("AbyssalBenchTicket" + r.bone + suffix));
  return ids
    .filter((id) => {
      const result = action(r, item, { id });
      return (
        (result.status === "ready" && result.step !== "inputs") ||
        result.status === "applied" ||
        result.status === "terminal"
      );
    })
    .map((id) => ({ id, name: r.c.data.base_items[id]?.name ?? id }));
}
