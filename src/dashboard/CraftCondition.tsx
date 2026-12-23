import { useMemo, useState } from "react";
import { Check, X } from "lucide-react";
import { Modal } from "./shared";
import type { Option, Inspection } from "../craft/builder.mts";
import type { Condition, Objective } from "../craft/objective.mts";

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

const RU_SEARCH_ALIASES: Array<[RegExp, string[]]> = [
  [/жизн|хп|hp/, ["life", "maximum life"]],
  [/ман[аыу]/, ["mana"]],
  [/скор|бег|мув|мс/, ["movement", "speed", "attack speed", "cast speed"]],
  [/огон|огн|фаер/, ["fire"]],
  [/холод|лед|лёд|колд/, ["cold"]],
  [/молн|электр|лайтн/, ["lightning"]],
  [/хаос/, ["chaos"]],
  [/сопрот|резист|рез/, ["resistance"]],
  [/крит/, ["critical", "crit"]],
  [/физ/, ["physical"]],
  [/стих|элем/, ["elemental"]],
  [/урон|дпс|дамаг/, ["damage"]],
  [/брон/, ["armour"]],
  [/уклон|эвейж/, ["evasion"]],
  [/щит|эс|es/, ["energy shield"]],
  [/блок/, ["block"]],
  [/оберег|вард/, ["ward"]],
  [/дух|спирит/, ["spirit"]],
  [/сил[аыу]/, ["strength"]],
  [/ловк/, ["dexterity"]],
  [/интел|инт/, ["intelligence"]],
  [/атриб|стат/, ["attribute"]],
  [/точн|метк/, ["accuracy"]],
  [/уров|камн|скил|гем/, ["level", "skill", "gem"]],
  [/закл|спелл|каст/, ["spell", "cast"]],
  [/атак/, ["attack"]],
  [/приспеш|миньон/, ["minion"]],
  [/стрел|снаряд|продж/, ["arrow", "projectile"]],
  [/редк|рарит|мф/, ["rarity"]],
  [/реген/, ["regenerat"]],
  [/фласк/, ["flask"]],
  [/сущност|эссенц/, ["essence"]],
  [/десек/, ["desecrated"]],
];

function expandQueryTerms(raw: string): string[] {
  const q = raw.trim().toLowerCase();
  if (!q) return [];
  const terms = [q];
  for (const [re, mapped] of RU_SEARCH_ALIASES) {
    if (re.test(q)) terms.push(...mapped);
  }
  return terms;
}

export function humanStatLabel(statId: string): string {
  const map: Record<string, string> = {
    local_physical_damage_min: "Мин. физ. урон",
    local_physical_damage_max: "Макс. физ. урон",
    "local_physical_damage_+%": "% физ. урона",
    local_minimum_added_physical_damage: "Мин. физ. урон",
    local_maximum_added_physical_damage: "Макс. физ. урон",
    local_minimum_added_fire_damage: "Мин. урон огнём",
    local_maximum_added_fire_damage: "Макс. урон огнём",
    local_minimum_added_cold_damage: "Мин. урон холодом",
    local_maximum_added_cold_damage: "Макс. урон холодом",
    local_minimum_added_lightning_damage: "Мин. урон молнией",
    local_maximum_added_lightning_damage: "Макс. урон молнией",
    local_minimum_added_chaos_damage: "Мин. урон хаосом",
    local_maximum_added_chaos_damage: "Макс. урон хаосом",
    local_accuracy_rating: "Меткость",
    "local_attack_speed_+%": "% скорости атаки",
    local_critical_strike_chance: "Шанс крита",
    "local_physical_damage_reduction_rating_+%": "% брони",
    "local_evasion_rating_+%": "% уклонения",
    "local_energy_shield_+%": "% энергощита",
    base_maximum_life: "Здоровье",
    base_maximum_mana: "Мана",
    "base_movement_velocity_+%": "Скорость передвижения, %",
    "base_fire_damage_resistance_%": "Сопр. огню, %",
    "base_cold_damage_resistance_%": "Сопр. холоду, %",
    "base_lightning_damage_resistance_%": "Сопр. молнии, %",
    "base_chaos_damage_resistance_%": "Сопр. хаосу, %",
  };
  if (map[statId]) return map[statId];
  return statId
    .replace(/^local_|^base_/g, "")
    .replace(/_+%$/g, " (%)")
    .replace(/_/g, " ");
}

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

function familySignature(o: Option): string {
  if (o.source !== "Обычный" || !o.tier)
    return "single:" + o.modId + ":" + (o.via ?? "");
  const shape = o.label
    .replace(/\(\d+(?:\.\d+)?-\d+(?:\.\d+)?\)/g, "#")
    .replace(/[+-]?\d+(?:\.\d+)?/g, "#");
  return `norm:${o.side}:${shape}`;
}

type OptionFamily = {
  key: string;
  lead: Option;
  tiers: Option[];
};

function ConditionForm({
  view,
  initial,
  goal = [],
  close,
  save,
  manual = false,
  inline = false,
}: {
  view: Inspection;
  initial?: Condition;
  goal?: Objective;
  close: () => void;
  save: (value: Condition) => void;
  manual?: boolean;
  inline?: boolean;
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
  const [side, setSide] = useState<"" | "Префикс" | "Суффикс">("");
  const [sourceFilter, setSourceFilter] = useState("");
  const [selected, select] = useState(
    initial?.kind === "mod"
      ? view.options.find(
          (o) => o.modId === initial.modId && o.via === initial.via,
        )
      : undefined,
  );
  const [better, setBetter] = useState(
    initial?.kind === "mod" ? initial.better : true,
  );
  const [fractured, setFractured] = useState(
    initial?.kind === "mod" && !!initial.fractured,
  );
  const [limits, setLimits] = useState<(number | null)[]>(
    initial?.kind === "mod" ? initial.minimum : [],
  );

  const options = useMemo(
    () => view.options.filter((o) => !manual || (o.side && o.canAdd)),
    [view.options, manual],
  );
  const issue = (o: Option) => (manual ? o.manualIssue : o.issue);
  const tags = useMemo(
    () => [...new Set(options.flatMap((o) => o.tags))].sort(),
    [options],
  );
  const sourceCategories = useMemo(() => {
    const set = new Set<string>();
    for (const o of options) {
      if (
        o.source === "Обычный" ||
        o.source === "Десекрация" ||
        o.source === "Коррапт" ||
        o.source === "Bloodmark"
      )
        set.add(o.source);
      else if (o.source.startsWith("Влияние")) set.add("Влияние");
      else set.add("Эссенции / Сплавы");
    }
    return [...set];
  }, [options]);

  const goalModIds = useMemo(
    () =>
      new Set(
        goal.flatMap((g) =>
          g.choices
            .filter((c): c is Extract<Condition, { kind: "mod" }> => c.kind === "mod")
            .map((c) => c.modId),
        ),
      ),
    [goal],
  );

  const families = useMemo<OptionFamily[]>(() => {
    const terms = expandQueryTerms(query);
    const filtered = options.filter((o) => {
      if (side && o.side !== side) return false;
      if (tag && !o.tags.includes(tag)) return false;
      if (sourceFilter) {
        if (sourceFilter === "Влияние" && !o.source.startsWith("Влияние"))
          return false;
        else if (
          sourceFilter === "Эссенции / Сплавы" &&
          (["Обычный", "Десекрация", "Коррапт", "Bloodmark"].includes(
            o.source,
          ) ||
            o.source.startsWith("Влияние"))
        )
          return false;
        else if (
          !["Влияние", "Эссенции / Сплавы"].includes(sourceFilter) &&
          o.source !== sourceFilter
        )
          return false;
      }
      if (!terms.length) return true;
      const hay = [o.label, o.source, o.modId, ...o.tags]
        .join(" ")
        .toLowerCase();
      return terms.some((t) => hay.includes(t));
    });

    const map = new Map<string, Option[]>();
    for (const o of filtered) {
      const k = familySignature(o);
      const arr = map.get(k) ?? [];
      arr.push(o);
      map.set(k, arr);
    }
    const list: OptionFamily[] = [];
    for (const [key, arr] of map) {
      arr.sort((a, b) => (a.tier ?? 999) - (b.tier ?? 999));
      list.push({ key, lead: arr[0], tiers: arr });
    }
    list.sort((a, b) => {
      const normA = a.lead.source === "Обычный" ? 0 : 1;
      const normB = b.lead.source === "Обычный" ? 0 : 1;
      if (normA !== normB) return normA - normB;
      return a.lead.label.localeCompare(b.lead.label);
    });
    return list;
  }, [options, side, tag, sourceFilter, query]);

  const selectedFamily = useMemo(() => {
    if (!selected) return undefined;
    const sig = familySignature(selected);
    const siblings = options
      .filter((o) => familySignature(o) === sig)
      .sort((a, b) => (a.tier ?? 999) - (b.tier ?? 999));
    return siblings.length > 1 ? siblings : undefined;
  }, [selected, options]);

  function choose(o: Option) {
    select(o);
    setBetter(!!o.tier && !manual);
    setLimits(o.stats.map((s) => (manual && s.min === s.max ? s.min : null)));
  }

  return (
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
        <div className="wl-mode-tabs">
          <button
            type="button"
            className={"wl-strat-pill" + (mode === "mod" ? " active" : "")}
            onClick={() => setMode("mod")}
          >
            Модификатор
          </button>
          <button
            type="button"
            className={"wl-strat-pill" + (mode === "total" ? " active" : "")}
            onClick={() => setMode("total")}
          >
            Итоговый показатель
          </button>
          <button
            type="button"
            className={
              "wl-strat-pill" + (mode === "open_slot" ? " active" : "")
            }
            onClick={() => setMode("open_slot")}
          >
            Свободный слот
          </button>
        </div>
      )}

      {mode === "open_slot" ? (
        <div className="wl-drawer-grid2">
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
                setSlotMin(
                  Math.max(1, Math.min(6, Number(e.target.value) || 1)),
                )
              }
            />
          </label>
        </div>
      ) : mode === "total" ? (
        Object.keys(values).length ? (
          <div className="wl-drawer-grid2">
            <label>
              Показатель
              <select value={field} onChange={(e) => setField(e.target.value)}>
                {!Object.hasOwn(values, field) && (
                  <option disabled value={field}>
                    Выберите показатель
                  </option>
                )}
                {Object.keys(values).map((k) => (
                  <option key={k} value={k}>
                    {fields[k] ?? k} · сейчас {values[k]}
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
          </div>
        ) : (
          <p className="muted">
            Для этой вещи нет рассчитанных показателей. Проверьте исходные
            данные.
          </p>
        )
      ) : (
        <>
          <input
            type="search"
            aria-label="Поиск модификатора"
            placeholder="Поиск на русском или английском (напр. жизнь, огонь, Attack Speed)"
            value={query}
            onChange={(e) => search(e.target.value)}
          />
          <div className="wl-cond-filter-bar">
            <div className="wl-chip-wrap">
              {(
                [
                  ["", "Все"],
                  ["Префикс", "Префиксы"],
                  ["Суффикс", "Суффиксы"],
                ] as const
              ).map(([key, label]) => (
                <button
                  key={label}
                  type="button"
                  className={"wl-strat-pill" + (side === key ? " active" : "")}
                  onClick={() => setSide(key)}
                >
                  {label}
                </button>
              ))}
            </div>
            <div className="wl-cond-selects">
              <select
                aria-label="Источник"
                value={sourceFilter}
                onChange={(e) => setSourceFilter(e.target.value)}
              >
                <option value="">Все источники</option>
                {sourceCategories.map((src) => (
                  <option key={src}>{src}</option>
                ))}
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
          </div>

          <div className="craft-options wl-scroll">
            {!families.length && (
              <p className="muted" style={{ padding: 12 }}>
                Нет совпадений. Измените запрос или фильтр.
              </p>
            )}
            {families.map((fam) => {
              const isSelectedFam =
                selected && familySignature(selected) === fam.key;
              const lead = fam.lead;
              const inGoal = fam.tiers.some((t) => goalModIds.has(t.modId));
              const isPrefix = lead.side === "Префикс";
              const isSuffix = lead.side === "Суффикс";
              return (
                <button
                  type="button"
                  className="wl-entry wl-mod-entry"
                  key={fam.key}
                  aria-pressed={!!isSelectedFam}
                  onClick={() => choose(lead)}
                >
                  {(isPrefix || isSuffix) && (
                    <span
                      title={lead.side}
                      className={
                        "wl-side-badge " +
                        (isPrefix ? "wl-badge-p" : "wl-badge-s")
                      }
                    >
                      {isPrefix ? "П" : "С"}
                    </span>
                  )}
                  <span className="wl-mod-entry-body">
                    <span>{lead.label}</span>
                    <small className="muted">
                      {fam.tiers.length > 1
                        ? `T1–T${fam.tiers[fam.tiers.length - 1].tier} (${fam.tiers.length} тиров)`
                        : lead.tier
                          ? `T${lead.tier}`
                          : ""}
                      {lead.source !== "Обычный" ? ` · ${lead.source}` : ""}
                      {lead.level > 0 && fam.tiers.length === 1
                        ? " · iLvl " + lead.level
                        : ""}
                    </small>
                    {fam.tiers.length === 1 && issue(lead) && (
                      <small className="neg">{issue(lead)}</small>
                    )}
                    {!issue(lead) && lead.reachWhy && (
                      <small
                        className={
                          lead.reachState === "never"
                            ? "neg"
                            : lead.reachState === "have"
                              ? "pos"
                              : "muted"
                        }
                      >
                        {lead.reachWhy}
                      </small>
                    )}
                  </span>
                  {inGoal ? (
                    <span className="pos small">В цели</span>
                  ) : lead.reachState === "have" ? (
                    <span className="pos tiny">Есть</span>
                  ) : lead.reachState === "later" ? (
                    <span className="muted tiny">Позже</span>
                  ) : lead.reachState === "never" ? (
                    <span className="neg tiny">Нельзя</span>
                  ) : null}
                </button>
              );
            })}
          </div>

          {selected && (
            <div className="wl-tier-panel">
              <div className="gold">
                <strong>{selected.label}</strong>
                <small className="muted">
                  {description(selected)}
                  {selected.level > 0 ? " · iLvl " + selected.level : ""}
                </small>
              </div>
              {selectedFamily && (
                <div className="craft-tier-picker">
                  <div className="row wrap">
                    {selectedFamily.map((t) => {
                      const blockedTier = !!issue(t);
                      return (
                        <button
                          type="button"
                          key={t.modId}
                          className={
                            "craft-tier-pill" +
                            (t.modId === selected.modId ? " active" : "") +
                            (blockedTier ? " dim" : "")
                          }
                          title={`${t.label} (iLvl ${t.level})${blockedTier ? " — " + issue(t) : ""}`}
                          onClick={() => {
                            select(t);
                            setLimits(
                              t.stats.map((s) =>
                                manual && s.min === s.max ? s.min : null,
                              ),
                            );
                          }}
                        >
                          <span>T{t.tier}</span>
                          <small>iLvl {t.level}</small>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
              {selected.tier && !manual && (
                <label className="wl-check">
                  <input
                    type="checkbox"
                    checked={better}
                    onChange={(e) => setBetter(e.target.checked)}
                  />
                  <span>T{selected.tier} или лучше</span>
                </label>
              )}
              {!manual && (
                <label className="wl-check">
                  <input
                    type="checkbox"
                    checked={fractured}
                    onChange={(e) => setFractured(e.target.checked)}
                  />
                  <span>Должно быть закреплено (Fractured)</span>
                </label>
              )}
              {selected.stats.map(
                (s, i) =>
                  s.min !== s.max && (
                    <label className="craft-roll" key={s.id + i}>
                      <span>
                        {selected.stats.length > 1
                          ? humanStatLabel(s.id)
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
            </div>
          )}
        </>
      )}

      <div className="wl-cond-actions">
        {inline && (
          <button type="button" className="btn" onClick={close}>
            К плану
          </button>
        )}
        <button
          type="submit"
          className="btn main"
          disabled={
            mode === "total"
              ? !Object.hasOwn(values, field)
              : mode === "open_slot"
                ? false
                : !selected || (manual && !!selected.manualIssue)
          }
        >
          <Check size={16} />
          {initial
            ? "Сохранить изменения"
            : manual
              ? "Добавить свойство"
              : "Добавить в цель"}
        </button>
      </div>
    </form>
  );
}

export function ConditionPanel({
  view,
  initial,
  goal,
  close,
  save,
}: {
  view: Inspection;
  initial?: Condition;
  goal: Objective;
  close: () => void;
  save: (value: Condition) => void;
}) {
  return (
    <section className="panel wl-cond-panel">
      <div className="wl-cond-head">
        <h3 className="wl-serif-h3">
          {initial ? "Изменить модификатор" : "Выбор модификатора"}
        </h3>
        <button
          type="button"
          className="btn flat wl-icon-btn"
          aria-label="Закрыть"
          onClick={close}
        >
          <X size={16} />
        </button>
      </div>
      <ConditionForm
        view={view}
        initial={initial}
        goal={goal}
        close={close}
        save={save}
        inline
      />
    </section>
  );
}

export function ConditionDialog({
  view,
  initial,
  goal,
  close,
  save,
  manual = false,
}: {
  view: Inspection;
  initial?: Condition;
  goal?: Objective;
  close: () => void;
  save: (value: Condition) => void;
  manual?: boolean;
}) {
  return (
    <Modal
      title={
        manual
          ? "Свойство предмета"
          : initial
            ? "Изменить условие"
            : "Выбор модификатора"
      }
      close={close}
    >
      <ConditionForm
        view={view}
        initial={initial}
        goal={goal}
        close={close}
        save={save}
        manual={manual}
      />
    </Modal>
  );
}
