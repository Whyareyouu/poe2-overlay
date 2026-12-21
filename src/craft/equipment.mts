import {
  type Rules,
  type ItemState,
  blocked,
  unknown,
  limits,
  currency,
  rulesFor,
  stateIssue,
} from "./rules.mts";
import { type Request, type Result, applied, ready } from "./transition.mts";

const quality = [
  "CurrencyWeaponQuality",
  "CurrencyMagicQuality",
  "CurrencyArmourQuality",
  "CurrencyFlaskQuality",
  "CurrencyGemQuality",
].map(currency);
const sockets = [3, 4, 5].map((x) => currency("CurrencyAddSkillGemSocket" + x));
const artificer = currency("CurrencyAddEquipmentSocket");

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
  if (!recipe) return unknown("Не найден проверенный рецепт для этой базы.");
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
    if (x.mirrored || x.corrupted || x.sanctified || x.hidden)
      return blocked("Дополнительная вещь недоступна для перековки.");
    const issue = stateIssue(rulesFor(r.c, x.baseId), x);
    if (issue) return issue;
  }
  if (!r.c.data.base_items[baseId])
    return unknown("В каталоге нет результата рецепта.");
  return { status: "terminal", outcome: "reforged", baseId };
}

export function auxiliaryActions(r: Rules) {
  const catalysts = Object.keys(r.c.consumables).filter((id) =>
    r.jewel
      ? r.c.consumables[id] === "jewel_catalyst"
      : ["Ring", "Amulet"].includes(r.cls) &&
        r.c.consumables[id] === "catalyst",
  );
  return [
    ...quality,
    ...sockets,
    artificer,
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
  if (id === "reforge") return reforge(r, item, req.inputs);
  if (id === artificer) {
    if (r.gem || !cap.sockets)
      return blocked("Нужна броня или подходящее оружие.");
    if (item.sockets >= cap.sockets) return blocked("Достигнут предел гнёзд.");
    return applied({ ...item, sockets: item.sockets + 1 });
  }
  if (sockets.includes(id)) {
    const count = sockets.indexOf(id) + 3;
    if (!r.gem || item.sockets >= count)
      return blocked("Нужен камень умения с меньшим числом гнёзд поддержки.");
    return applied({ ...item, sockets: count });
  }
  if (kind === "augment") {
    if (!r.augments.has(id))
      return r.b.pages.length
        ? blocked("Вставка не подходит базе.")
        : unknown("Не проверена таблица вставок.");
    if (!item.sockets) return blocked("Нет гнёзд для вставки.");
    const limit = r.c.data.augments[id].limit;
    const slots = Array.from({ length: item.sockets }, (_, i) =>
      String(i),
    ).filter(
      (slot) =>
        !limit ||
        item.augments.every(
          (other, i) =>
            i === Number(slot) ||
            (limit === "1"
              ? other !== id
              : r.c.data.augments[other].limit !== limit),
        ),
    );
    if (!slots.length) return blocked("Достигнут лимит одинаковых вставок.");
    if (!outcomes.length) return ready("socket", slots, true);
    if (outcomes.length !== 1 || !slots.includes(outcomes[0]))
      return blocked("Недоступное гнездо.");
    const augments = [...item.augments];
    // Empty sockets are interchangeable. Filled ones retain their order.
    augments[Math.min(augments.length, Number(outcomes[0]))] = id;
    return applied({ ...item, augments });
  }
  const catalyst = kind === "catalyst" || kind === "jewel_catalyst";
  if (catalyst || quality.includes(id)) {
    const matches = catalyst
      ? kind === "jewel_catalyst"
        ? r.jewel
        : ["Ring", "Amulet"].includes(r.cls)
      : [
          r.martial,
          r.caster,
          r.armour,
          ["LifeFlask", "ManaFlask"].includes(r.cls),
          r.gem,
        ][quality.indexOf(id)];
    if (!matches) return blocked("Качество этого типа неприменимо.");
    const start = catalyst && item.catalyst !== id ? 0 : item.quality;
    if (start >= cap.quality) return blocked("Достигнут предел качества.");
    // Equipment gains depend on ilvl. Accept the observed total, not a guessed increment.
    const value = r.gem ? Math.min(cap.quality, start + 5) : req.quality;
    if (value === undefined) return ready("quality", []);
    if (value <= start || value > cap.quality)
      return blocked("Недопустимое итоговое качество.");
    return applied({
      ...item,
      quality: value,
      catalyst: catalyst ? id : undefined,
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
