import { useEffect, useState } from "react";
import {
  Check,
  ClipboardPaste,
  Gem,
  Pin,
  PinOff,
  Plus,
  Target,
  X,
} from "lucide-react";
import { Heading, Modal, PanelTitle, Slot, useStored } from "./shared";
import { ConditionDialog, description, fields, rolls } from "./CraftCondition";
import { CraftPlanPanel } from "./CraftPlanPanel";
import type { CraftResponse, Inspection } from "../craft/builder.mts";
import type { Condition, Objective } from "../craft/objective.mts";
import type { ItemState } from "../craft/rules.mts";
import type { CraftSessionSnapshot } from "../model";
import "./craft.css";

type Catalog = Extract<CraftResponse, { kind: "catalog" }>;
type Edit = { group: number; choice?: number; manual?: boolean };
const priority = {
  required: "Обязательно",
  wanted: "Желательно",
  unwanted: "Нежелательно",
};
function blank(baseId: string): ItemState {
  return {
    baseId,
    ilvl: 82,
    rarity: "Normal",
    quality: 0,
    affixes: [],
    augments: [],
    sockets: 0,
  };
}
function errorText(error: unknown) {
  return String(error).replace(/^.*Error: /, "");
}
function ImportDialog({
  item,
  close,
  save,
}: {
  item?: ItemState;
  close: () => void;
  save: (item: ItemState) => void;
}) {
  const [text, set] = useState(item ? JSON.stringify(item, null, 2) : "");
  const [reply, show] = useState<Extract<CraftResponse, { kind: "import" }>>();
  const [error, warn] = useState("");
  const [busy, wait] = useState(false);
  async function load(baseId?: string) {
    wait(true);
    warn("");
    show(undefined);
    try {
      const data = await window.lens.craft({ kind: "import", text, baseId });
      if (data.kind === "import") {
        if (data.item) save(data.item);
        else show(data);
      }
    } catch (e) {
      warn(errorText(e));
    } finally {
      wait(false);
    }
  }
  return (
    <Modal title={item ? "Уточнить предмет" : "Импорт предмета"} close={close}>
      <p>
        Вставьте английское описание из игры (Ctrl+Alt+C) или JSON состояния.
        После проверки заменится исходная вещь. Условия цели сохранятся.
      </p>
      <textarea
        aria-label="Описание предмета"
        disabled={busy}
        rows={11}
        maxLength={50000}
        spellCheck={false}
        value={text}
        onChange={(e) => {
          set(e.target.value);
          show(undefined);
          warn("");
        }}
      />
      {error && <p role="alert">{error}</p>}
      {reply?.issues.map((i, n) => (
        <div key={n}>
          <p role="alert">{i.reason}</p>
          {i.candidates?.map((id) =>
            i.field === "baseId" ? (
              <button className="plain gold" key={id} onClick={() => load(id)}>
                {id}
              </button>
            ) : (
              <small key={id}>{id}</small>
            ),
          )}
        </div>
      ))}
      {reply?.draft && (
        <>
          <p>
            Черновик может быть неполным. Сверьте его с описанием и заполните
            пропуски перед применением.
          </p>
          <button
            className="btn"
            onClick={() => set(JSON.stringify(reply.draft, null, 2))}
          >
            Открыть черновик JSON
          </button>
        </>
      )}
      <button
        className="btn main"
        disabled={busy || !text.trim()}
        onClick={() => load()}
      >
        Проверить и применить
      </button>
    </Modal>
  );
}

function spaces(free: NonNullable<Inspection["free"]>) {
  return (
    "Свободно · префиксы " +
    free.prefix +
    " · суффиксы " +
    free.suffix +
    " · гнёзда " +
    free.sockets
  );
}

function conditionLabel(view: Inspection, c: Condition) {
  if (c.kind === "open_slot")
    return (
      <>
        Свободный {c.side === "prefix" ? "префикс" : "суффикс"} ≥ {c.min}
        <small>
          Сейчас свободно · {view.free?.[c.side] ?? "—"}
        </small>
      </>
    );
  if (c.kind === "total")
    return (
      <>
        {fields[c.field] ?? c.field} ≥ {c.min}
        <small>
          Сейчас ·{" "}
          {("values" in view.assessment
            ? view.assessment.values[c.field]
            : undefined) ?? "—"}
        </small>
      </>
    );
  const o = view.options.find((x) => x.modId === c.modId && x.via === c.via);
  return o ? (
    <>
      {o.label}
      <small>
        {description(o, c.better)}
        {c.fractured ? " · Закреплено" : ""}
        {c.minimum.some((n) => n !== null) ? " · ≥ " + rolls(o, c.minimum) : ""}
      </small>
    </>
  ) : (
    <>{c.modId} · недоступно</>
  );
}

function Builder({ catalog }: { catalog: Catalog }) {
  const defaultBaseId = (
    catalog.bases.find((b) => b.name === "Dualstring Bow") ?? catalog.bases[0]
  ).id;
  const [state, setLocalState, failed] = useStored<{
    item: ItemState;
    goal: Objective;
  }>("craft.v1", {
    item: blank(defaultBaseId),
    goal: [],
  });
  const [sessionSnap, setSessionSnap] = useState<CraftSessionSnapshot>();
  const { item, goal } = state;
  const [dialog, open] = useState<Edit | "import" | "edit">();
  const [reply, show] = useState<{ state: typeof state; view: Inspection }>();
  const [error, warn] = useState("");
  const [attempt, retry] = useState(0);
  const close = () => open(undefined);

  // Sync local builder state with authoritative Electron CraftSession coordinator.
  useEffect(() => {
    let active = true;
    void window.lens
      .craftSession({ kind: "get" })
      .then((snap) => {
        if (!active) return;
        setSessionSnap(snap);
        if (snap.session.steps.length > 0 || snap.session.goal.length > 0) {
          setLocalState({ item: snap.session.item, goal: snap.session.goal });
        } else {
          void window.lens
            .craftSession({ kind: "update", patch: { item, goal } })
            .then((synced) => {
              if (active) setSessionSnap(synced);
            })
            .catch(() => {});
        }
      })
      .catch(() => {});

    const off = window.lens.onCraftSession((snap) => {
      if (!active) return;
      setSessionSnap(snap);
      setLocalState((prev) =>
        JSON.stringify(prev.item) === JSON.stringify(snap.session.item) &&
        JSON.stringify(prev.goal) === JSON.stringify(snap.session.goal)
          ? prev
          : { item: snap.session.item, goal: snap.session.goal },
      );
    });
    return () => {
      active = false;
      off();
    };
  }, []);

  const set = (next: { item: ItemState; goal: Objective }) => {
    setLocalState(next);
    void window.lens
      .craftSession({ kind: "update", patch: next })
      .then((snap) => setSessionSnap(snap))
      .catch(() => {});
  };

  const base = catalog.bases.find((b) => b.id === item.baseId);
  const classes = [...new Set(catalog.bases.map((b) => b.cls))].sort();
  const bases = catalog.bases.filter((b) => b.cls === base?.cls);
  const change = (patch: Partial<ItemState>) =>
    set({ ...state, item: { ...item, ...patch } });
  const replace = (id: string) => set({ item: blank(id), goal });
  const update = (i: number, patch: Partial<Objective[number]>) =>
    set({ item, goal: goal.map((g, j) => (i === j ? { ...g, ...patch } : g)) });
  const remove = (i: number, j: number) => {
    const choices = goal[i].choices.filter((_, k) => k !== j);
    if (!choices.length) set({ item, goal: goal.filter((_, k) => i !== k) });
    else update(i, { choices, count: Math.min(goal[i].count, choices.length) });
  };
  useEffect(() => {
    let active = true;
    warn("");
    const timer = setTimeout(() => {
      window.lens
        .craft({ kind: "inspect", item, goal })
        .then((view) => {
          if (active && view.kind === "inspect") show({ state, view });
        })
        .catch((e) => {
          if (active) warn(errorText(e));
        });
    }, 70);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [state, attempt]);
  const view =
    reply?.state.item.baseId === item.baseId ? reply.view : undefined;
  const ready = reply?.state === state;
  const result = ready ? view?.assessment : undefined;
  const progress = result && "groups" in result ? result.groups : undefined;
  function save(c: Condition) {
    if (!dialog || typeof dialog === "string") return;
    const { group: i, choice: j, manual } = dialog;
    if (manual && c.kind === "mod") {
      const option = view?.options.find(
        (o) => o.modId === c.modId && o.via === c.via,
      );
      if (!option?.canAdd || option.manualIssue) return;
      change({
        affixes: [
          ...item.affixes,
          {
            modId: c.modId,
            via: c.via,
            fractured: option.fractured,
            values: c.minimum.map(Number),
          },
        ],
      });
    } else if (!goal[i]) {
      set({
        item,
        goal: [...goal, { priority: "required", count: 1, choices: [c] }],
      });
    } else
      update(i, {
        choices:
          j === undefined
            ? [...goal[i].choices, c]
            : goal[i].choices.map((x, k) => (k === j ? c : x)),
      });
    close();
  }
  const pinned = !!sessionSnap?.session.pinned;
  return (
    <>
      <Heading title="Item Craft Helper">
        <span className="muted">
          {catalog.fallback ? "Резервный каталог" : "RePoE"} ·{" "}
          {catalog.release.patch}
        </span>
        <button
          className="btn"
          onClick={() =>
            void window.lens
              .craftSession({ kind: "pin", pinned: !pinned })
              .then(setSessionSnap)
              .catch((e) => warn(errorText(e)))
          }
        >
          {pinned ? <PinOff size={16} /> : <Pin size={16} />}
          {pinned ? "Открепить карточку" : "Закрепить карточку"}
        </button>
        <button className="btn" onClick={() => open("import")}>
          <ClipboardPaste size={17} />
          Импорт предмета
        </button>
      </Heading>
      {failed && <p role="alert">Не удалось сохранить цель на диске.</p>}
      <div className="craft-base panel">
        <label>
          Класс
          <select
            value={base?.cls ?? ""}
            onChange={(e) =>
              replace(catalog.bases.find((b) => b.cls === e.target.value)!.id)
            }
          >
            {!base && (
              <option disabled value="">
                Выберите класс
              </option>
            )}
            {classes.map((k) => (
              <option key={k}>{k}</option>
            ))}
          </select>
        </label>
        <label>
          База
          <select value={item.baseId} onChange={(e) => replace(e.target.value)}>
            {bases.map((b) => (
              <option key={b.id} value={b.id}>
                {b.name} · ур. {b.level}
                {bases.some((x) => x !== b && x.name === b.name)
                  ? " · " + b.id.split("/").pop()
                  : ""}
              </option>
            ))}
          </select>
        </label>
        <label>
          iLvl
          <input
            type="number"
            min="1"
            max="100"
            value={item.ilvl ?? ""}
            onChange={(e) =>
              change({ ilvl: e.target.value ? e.target.valueAsNumber : null })
            }
          />
        </label>
        <label>
          Редкость
          <select
            value={item.rarity}
            onChange={(e) =>
              change({ rarity: e.target.value as ItemState["rarity"] })
            }
          >
            <option>Normal</option>
            <option disabled={base?.cls === "Active Skill Gem"}>Magic</option>
            <option
              disabled={base?.cls === "Active Skill Gem" || view?.magicOnly}
            >
              Rare
            </option>
          </select>
        </label>
        <label>
          Качество, %
          <input
            type="number"
            min="0"
            value={item.quality || ""}
            placeholder="0"
            onChange={(e) => change({ quality: Number(e.target.value) })}
          />
        </label>
      </div>
      {error && (
        <div role="alert">
          {error}{" "}
          <button className="btn" onClick={() => retry(attempt + 1)}>
            Повторить
          </button>
          <button
            className="btn"
            onClick={() => set({ item: blank(catalog.bases[0].id), goal: [] })}
          >
            Сбросить ввод
          </button>
        </div>
      )}
      <div className="craft-columns">
        <section className="panel">
          <PanelTitle title="Исходный предмет" icon={Gem}>
            <button className="plain gold" onClick={() => open("edit")}>
              Уточнить
            </button>
          </PanelTitle>
          <div className="craft-body">
            <div className="row">
              <Slot base={base?.name ?? ""} />
              <div>
                <h3>{base?.name}</h3>
                <small>{view?.tags.join(" · ")}</small>
              </div>
            </div>
            {base?.cls === "Active Skill Gem" && (
              <label>
                Уровень камня
                <input
                  type="number"
                  min={1}
                  value={item.gemLevel ?? ""}
                  onChange={(e) =>
                    change({
                      gemLevel: e.target.value
                        ? Number(e.target.value)
                        : undefined,
                    })
                  }
                />
              </label>
            )}
            {view?.implicits.map((o) => (
              <div key={o.modId}>
                {o.label}
                <small>Встроенное свойство</small>
                {o.stats.map(
                  (s, i) =>
                    s.min !== s.max && (
                      <label className="craft-roll" key={i}>
                        {s.min / s.scale}…{s.max / s.scale}
                        <input
                          type="number"
                          min={s.min / s.scale}
                          max={s.max / s.scale}
                          step={1 / s.scale}
                          placeholder="Уточните"
                          value={
                            item.implicitValues?.[o.modId]?.[i] === undefined
                              ? ""
                              : item.implicitValues[o.modId][i] / s.scale
                          }
                          onChange={(e) => {
                            const implicitValues = { ...item.implicitValues };
                            if (!e.target.value) delete implicitValues[o.modId];
                            else
                              implicitValues[o.modId] = o.stats.map((x, j) =>
                                j === i
                                  ? Math.round(Number(e.target.value) * x.scale)
                                  : (implicitValues[o.modId]?.[j] ?? x.min),
                              );
                            change({ implicitValues });
                          }}
                        />
                      </label>
                    ),
                )}
              </div>
            ))}
            {view?.affixes.map((a, i) => (
              <div className="row" key={i}>
                <div className="grow">
                  {a.label}
                  <small>
                    {description(a)}
                    {a.values?.length ? " · " + rolls(a, a.values) : ""}
                  </small>
                </div>
                {i < item.affixes.length && (
                  <button
                    className="plain"
                    disabled={!ready}
                    aria-label="Убрать свойство"
                    onClick={() =>
                      change({
                        affixes: item.affixes.filter((_, j) => i !== j),
                      })
                    }
                  >
                    <X size={16} />
                  </button>
                )}
              </div>
            ))}
            {item.hidden && (
              <p>
                Скрытое свойство · {item.hidden.side}
                {item.hidden.options
                  ? ` (показано 3 варианта${item.hidden.reroll ? ", доступен переброс Echoes" : ""})`
                  : ""}
              </p>
            )}
            {item.forgemarks?.map((fm, i) => (
              <p key={i}>
                Метка кузни · {fm.kind} ({fm.side}
                {fm.minimum > 0 ? `, мин. ${fm.minimum}` : ""})
              </p>
            ))}
            {view?.augments.map((s, i) => (
              <div key={i}>
                {s}
                <small>Вставка</small>
              </div>
            ))}
            {ready && view?.free && <small>{spaces(view.free)}</small>}
            {item.rarity !== "Normal" && (
              <button
                className="btn flat"
                disabled={!ready}
                onClick={() => open({ manual: true, group: -1 })}
              >
                <Plus size={16} />
                Добавить свойство
              </button>
            )}
            {ready &&
              view?.issues.map((i, n) => (
                <p key={n} role="alert">
                  {i.reason}
                </p>
              ))}
            {result && "values" in result && (
              <dl>
                {Object.entries(result.values)
                  .filter(([, v]) => v !== 0)
                  .map(([k, v]) => (
                    <div key={k}>
                      <dt>{fields[k]}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
              </dl>
            )}
          </div>
        </section>
        <section className="panel">
          <PanelTitle title="Целевой предмет" icon={Target}>
            <button
              className="btn main"
              disabled={!ready || goal.length >= 32}
              onClick={() => open({ group: goal.length })}
            >
              <Plus size={16} />
              Условие
            </button>
          </PanelTitle>
          <div className="craft-body">
            <div aria-live="polite">
              <h3
                className={
                  result?.status === "met"
                    ? "pos"
                    : result?.status === "blocked"
                      ? "neg"
                      : "gold"
                }
              >
                {!result
                  ? error
                    ? "Проверьте ввод"
                    : "Проверка…"
                  : {
                      met: "Цель достигнута",
                      pending: "Цель не достигнута",
                      empty: "Задайте цель",
                      blocked: "Есть противоречие",
                      unknown: "Нужно уточнение",
                    }[result.status]}
              </h3>
              <p>{result?.reason}</p>
              {result && "free" in result && (
                <small>
                  {base?.name}
                  {result.status !== "met" && " · пример размещения"} ·{" "}
                  {result.rarity}
                  <br />
                  {spaces(result.free)}
                </small>
              )}
              {result &&
                "wanted" in result &&
                goal.some((g) => g.priority !== "required") && (
                  <small>
                    Желательных совпадений · {result.wanted}　Нежелательных ·{" "}
                    {result.unwanted}
                  </small>
                )}
            </div>
            {!goal.length && (
              <p className="muted">
                Выберите модификатор или итоговый показатель. В одной группе
                можно задать альтернативы и число разных совпадений. Пожелания
                не влияют на успех.
              </p>
            )}
            {goal.map((g, i) => (
              <div className="craft-group" key={i}>
                <div className="row">
                  <select
                    aria-label="Приоритет"
                    value={g.priority}
                    onChange={(e) =>
                      update(i, {
                        priority: e.target.value as typeof g.priority,
                      })
                    }
                  >
                    {Object.entries(priority).map(([k, v]) => (
                      <option key={k} value={k}>
                        {v}
                      </option>
                    ))}
                  </select>
                  {g.choices.length > 1 && (
                    <select
                      aria-label="Нужно разных совпадений"
                      value={g.count}
                      onChange={(e) =>
                        update(i, { count: Number(e.target.value) })
                      }
                    >
                      {g.choices.map((_, j) => (
                        <option key={j} value={j + 1}>
                          {j + 1} из {g.choices.length}
                        </option>
                      ))}
                    </select>
                  )}
                  {g.priority === "required" && (
                    <label className="row small" title="Исключить шаги, рискующие потерять это условие даже временно">
                      <input
                        type="checkbox"
                        checked={!!g.protect}
                        onChange={(e) =>
                          update(i, { protect: e.target.checked || undefined })
                        }
                      />
                      Нельзя терять
                    </label>
                  )}
                  <span className="right muted">
                    {progress?.[i]?.hits ?? "—"} / {g.count}
                  </span>
                </div>
                {g.choices.map((c, j) => {
                  const choice = progress?.[i]?.choices[j];
                  return (
                    <div key={j}>
                      {j > 0 && g.count === 1 && <small>ИЛИ</small>}
                      <div className="row">
                        {choice?.hit && (
                          <Check
                            size={17}
                            className={
                              g.priority === "unwanted" ? "neg" : "pos"
                            }
                          />
                        )}
                        <button
                          className="plain grow"
                          disabled={!ready}
                          onClick={() => open({ group: i, choice: j })}
                        >
                          {view && conditionLabel(view, c)}
                        </button>
                        <button
                          className="plain"
                          aria-label="Удалить условие"
                          onClick={() => remove(i, j)}
                        >
                          <X size={17} />
                        </button>
                      </div>
                      {choice?.issue && (
                        <small className="neg">{choice.issue}</small>
                      )}
                    </div>
                  );
                })}
                <button
                  className="plain gold"
                  disabled={!ready || g.choices.length >= 32}
                  onClick={() => open({ group: i })}
                >
                  + Альтернатива
                </button>
              </div>
            ))}
            {goal.length > 0 && (
              <small>
                Нажмите на условие, чтобы изменить его. Свободные места для цели
                учитывают закреплённые и выбранные аффиксы. Достижимость
                итоговых чисел проверяется по фактической вещи.
              </small>
            )}
          </div>
        </section>
      </div>
      {sessionSnap && (
        <CraftPlanPanel
          snap={sessionSnap}
          onSyncSession={(next) => {
            setSessionSnap(next);
            setLocalState({ item: next.session.item, goal: next.session.goal });
          }}
        />
      )}
      {typeof dialog === "object" && view && (
        <ConditionDialog
          view={view}
          manual={dialog.manual}
          initial={
            dialog.choice === undefined
              ? undefined
              : goal[dialog.group].choices[dialog.choice]
          }
          close={close}
          save={save}
        />
      )}
      {typeof dialog === "string" && (
        <ImportDialog
          item={dialog === "edit" ? item : undefined}
          close={close}
          save={(item) => {
            set({ item, goal });
            close();
          }}
        />
      )}
    </>
  );
}

export function Craft() {
  const [catalog, load] = useState<Catalog>();
  const [error, warn] = useState("");
  function start() {
    warn("");
    window.lens
      .craft({ kind: "catalog" })
      .then((c) => {
        if (c.kind === "catalog" && c.bases.length) load(c);
        else warn("Каталог пуст.");
      })
      .catch((e) => warn(errorText(e)));
  }
  useEffect(start, []);
  return (
    <div className="craft">
      {catalog ? (
        <Builder catalog={catalog} />
      ) : (
        <>
          <Heading title="Item Craft Helper" />
          {error ? (
            <p role="alert">
              {error}{" "}
              <button className="btn" onClick={start}>
                Повторить
              </button>
            </p>
          ) : (
            <p>Загружаем локальный каталог…</p>
          )}
        </>
      )}
    </div>
  );
}
