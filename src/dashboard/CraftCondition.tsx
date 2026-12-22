import { useState } from "react";
import { Check } from "lucide-react";
import { Modal } from "./shared";
import type { Option, Inspection } from "../craft/builder.mts";
import type { Condition } from "../craft/objective.mts";

export const fields: Record<string, string> = {
  dps: "Общий DPS",
  pdps: "Физический DPS",
  edps: "Стихийный DPS",
  attacksPerSecond: "Атак в секунду",
  critChance: "Шанс крит. удара, %",
  armour: "Броня",
  evasion: "Уклонение",
  block: "Шанс блока, %",
  energyShield: "Энергетический щит",
  ward: "Оберег",
  life: "Здоровье",
  mana: "Мана",
  movement: "Скорость передвижения, %",
  spirit: "Дух",
  fire: "Сопротивление огню, %",
  cold: "Сопротивление холоду, %",
  lightning: "Сопротивление молнии, %",
  chaos: "Сопротивление хаосу, %",
  elementalResistance: "Сумма стихийных сопротивлений, %",
  resistance: "Сумма сопротивлений, %",
  strength: "Сила",
  dexterity: "Ловкость",
  intelligence: "Интеллект",
  attributes: "Сумма атрибутов",
  recovery: "Восстановление",
  duration: "Длительность, с",
  chargesMax: "Максимум зарядов",
  chargesUsed: "Расход зарядов",
  gemLevel: "Уровень камня",
};

type Mod = Pick<Option, "side" | "tier" | "source" | "stats">;
export function description(m: Mod, better = false) {
  return [
    m.side,
    m.tier ? "T" + m.tier + (better ? " или лучше" : "") : "",
    m.source,
  ]
    .filter(Boolean)
    .join(" · ");
}
export function rolls(m: Mod, values?: (number | null)[]) {
  return m.stats
    .map((s, i) => (values?.[i] == null ? "—" : String(values[i]! / s.scale)))
    .join(" / ");
}

export function ConditionDialog({
  view,
  initial,
  close,
  save,
  manual = false,
}: {
  view: Inspection;
  initial?: Condition;
  close: () => void;
  save: (value: Condition) => void;
  manual?: boolean;
}) {
  const values = "values" in view.assessment ? view.assessment.values : {};
  const [mode, setMode] = useState<"mod" | "total" | "open_slot">(
    initial?.kind ?? "mod",
  );
  const [field, setField] = useState(
    initial?.kind === "total" ? initial.field : Object.keys(values)[0],
  );
  const [min, setMin] = useState(
    initial?.kind === "total" ? String(initial.min) : "",
  );
  const [slotSide, setSlotSide] = useState<"prefix" | "suffix">(
    initial?.kind === "open_slot" ? initial.side : "suffix",
  );
  const [slotMin, setSlotMin] = useState(
    initial?.kind === "open_slot" ? initial.min : 1,
  );
  const [query, search] = useState("");
  const [tag, filter] = useState("");
  const [side, setSide] = useState("");
  const [selected, select] = useState(
    initial?.kind === "mod"
      ? view.options.find(
          (o) => o.modId === initial.modId && o.via === initial.via,
        )
      : undefined,
  );
  const [better, setBetter] = useState(
    initial?.kind === "mod" && initial.better,
  );
  const [fractured, setFractured] = useState(
    initial?.kind === "mod" && !!initial.fractured,
  );
  const [limits, setLimits] = useState<(number | null)[]>(
    initial?.kind === "mod" ? initial.minimum : [],
  );
  const options = view.options.filter((o) => !manual || (o.side && o.canAdd));
  const issue = (o: Option) => (manual ? o.manualIssue : o.issue);
  const tags = [...new Set(options.flatMap((o) => o.tags))].sort();
  const list = options.filter(
    (o) =>
      (!side || o.side === side) &&
      (!tag || o.tags.includes(tag)) &&
      [o.label, o.source, o.modId, ...o.tags]
        .join(" ")
        .toLowerCase()
        .includes(query.trim().toLowerCase()),
  );
  function choose(o: Option) {
    select(o);
    setBetter(!!o.tier && !manual);
    setLimits(o.stats.map((s) => (manual && s.min === s.max ? s.min : null)));
  }
  return (
    <Modal
      title={
        manual
          ? "Свойство предмета"
          : initial
            ? "Изменить условие"
            : "Новое условие"
      }
      close={close}
    >
      <form
        className="craft-form"
        onSubmit={(e) => {
          e.preventDefault();
          if (mode === "total" && Object.hasOwn(values, field))
            save({ kind: "total", field, min: Number(min) });
          else if (mode === "open_slot")
            save({ kind: "open_slot", side: slotSide, min: slotMin });
          else if (mode === "mod" && selected && !(manual && selected.manualIssue))
            save({
              kind: "mod",
              modId: selected.modId,
              via: selected.via,
              better,
              minimum: limits,
              ...(fractured && !manual ? { fractured: true } : {}),
            });
        }}
      >
        {!manual && (
          <div className="row">
            <button
              type="button"
              className={"btn grow" + (mode === "mod" ? " main" : "")}
              onClick={() => setMode("mod")}
            >
              Модификатор
            </button>
            <button
              type="button"
              className={"btn grow" + (mode === "total" ? " main" : "")}
              onClick={() => setMode("total")}
            >
              Итоговый показатель
            </button>
            <button
              type="button"
              className={"btn grow" + (mode === "open_slot" ? " main" : "")}
              onClick={() => setMode("open_slot")}
            >
              Свободный слот
            </button>
          </div>
        )}
        {mode === "open_slot" ? (
          <>
            <label>
              Сторона слота
              <select
                value={slotSide}
                onChange={(e) =>
                  setSlotSide(e.target.value as "prefix" | "suffix")
                }
              >
                <option value="prefix">Префикс</option>
                <option value="suffix">Суффикс</option>
              </select>
            </label>
            <label>
              Минимум свободных мест
              <input
                type="number"
                min={1}
                max={6}
                value={slotMin}
                onChange={(e) =>
                  setSlotMin(Math.max(1, Math.min(6, Number(e.target.value) || 1)))
                }
              />
            </label>
          </>
        ) : mode === "total" ? (
          Object.keys(values).length ? (
            <>
              <label>
                Показатель
                <select
                  value={field}
                  onChange={(e) => setField(e.target.value)}
                >
                  {!Object.hasOwn(values, field) && (
                    <option disabled value={field}>
                      Выберите показатель
                    </option>
                  )}
                  {Object.keys(values).map((k) => (
                    <option key={k} value={k}>
                      {fields[k]} · сейчас {values[k]}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Не менее
                <input
                  required
                  type="number"
                  step="any"
                  value={min}
                  onChange={(e) => setMin(e.target.value)}
                />
              </label>
            </>
          ) : (
            <p>
              Для этой вещи нет рассчитанных показателей. Проверьте исходные
              данные.
            </p>
          )
        ) : (
          <>
            <div className="craft-filters">
              <input
                type="search"
                aria-label="Поиск модификатора"
                placeholder="Например, Attack Speed"
                value={query}
                onChange={(e) => search(e.target.value)}
              />
              <select
                aria-label="Сторона"
                value={side}
                onChange={(e) => setSide(e.target.value)}
              >
                <option value="">Обе стороны</option>
                <option>Префикс</option>
                <option>Суффикс</option>
              </select>
              <select
                aria-label="Тег"
                value={tag}
                onChange={(e) => filter(e.target.value)}
              >
                <option value="">Все теги</option>
                {tags.map((t) => (
                  <option key={t}>{t}</option>
                ))}
              </select>
            </div>
            <div className="craft-options">
              {!list.length && (
                <p className="muted">Нет совпадений. Измените фильтры.</p>
              )}
              {list.map((o, i) => (
                <button
                  type="button"
                  className="plain"
                  key={i}
                  aria-pressed={o === selected}
                  onClick={() => choose(o)}
                >
                  <span>{o.label}</span>
                  <small>
                    {description(o)}
                    {o.level > 0 ? " · iLvl " + o.level : ""}
                  </small>
                  {issue(o) && <small className="neg">{issue(o)}</small>}
                </button>
              ))}
            </div>
            {selected && (
              <>
                <div className="gold">
                  {selected.label}
                  <small>{description(selected)}</small>
                </div>
                {selected.tier && !manual && (
                  <label className="row">
                    <input
                      type="checkbox"
                      checked={better}
                      onChange={(e) => setBetter(e.target.checked)}
                    />
                    T{selected.tier} или лучше
                  </label>
                )}
                {!manual && (
                  <label className="row">
                    <input
                      type="checkbox"
                      checked={fractured}
                      onChange={(e) => setFractured(e.target.checked)}
                    />
                    Должно быть закреплено (Fractured)
                  </label>
                )}
                {selected.stats.map(
                  (s, i) =>
                    s.min !== s.max && (
                      <label className="craft-roll" key={s.id + i}>
                        <span>
                          {selected.stats.length > 1
                            ? s.id
                            : manual
                              ? "Значение"
                              : "Минимум"}{" "}
                          <small>
                            {s.min / s.scale}…{s.max / s.scale}
                          </small>
                        </span>
                        <input
                          type="number"
                          required={manual}
                          min={s.min / s.scale}
                          max={s.max / s.scale}
                          step={1 / s.scale}
                          placeholder="Любое"
                          value={limits[i] == null ? "" : limits[i]! / s.scale}
                          onChange={(e) =>
                            setLimits(
                              limits.map((n, j) =>
                                j === i
                                  ? e.target.value === ""
                                    ? null
                                    : Math.round(
                                        e.target.valueAsNumber * s.scale,
                                      )
                                  : n,
                              ),
                            )
                          }
                        />
                      </label>
                    ),
                )}
                {issue(selected) && <p role="alert">{issue(selected)}</p>}
              </>
            )}
          </>
        )}
        <button
          className="btn main"
          disabled={
            mode === "total"
              ? !Object.hasOwn(values, field)
              : mode === "open_slot"
                ? false
                : !selected || (manual && !!selected.manualIssue)
          }
        >
          <Check size={17} />
          {initial ? "Сохранить" : "Добавить"}
        </button>
      </form>
    </Modal>
  );
}
