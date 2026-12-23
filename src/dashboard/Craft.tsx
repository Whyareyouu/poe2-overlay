import { useEffect, useMemo, useState } from "react";
import {
  Check,
  ClipboardPaste,
  FolderPlus,
  Lock,
  LockOpen,
  Pencil,
  Pin,
  PinOff,
  Plus,
  Settings2,
  Sparkles,
  Trash2,
  X,
} from "lucide-react";
import { Modal, Slot } from "./shared";
import { craftItemIcon } from "./craftArt";
import {
  ConditionDialog,
  ConditionPanel,
  description,
  fields,
  rolls,
} from "./CraftCondition";
import { CraftPlanPanel } from "./CraftPlanPanel";
import { CraftSimulatorTab } from "./CraftSimulatorTab";
import { CraftBasePicker } from "./CraftBasePicker";
import { CraftSettingsDrawer } from "./CraftSettingsDrawer";
import { CraftHistoryTab } from "./CraftHistoryTab";
import type { CraftResponse, Inspection } from "../craft/builder.mts";
import type { Condition, Objective } from "../craft/objective.mts";
import type { ItemState } from "../craft/rules.mts";
import { THEME_LABELS, type BuildTheme } from "../craft/value.mts";
import type { InlineAnswer } from "../craft/change.mts";
import type { CraftSessionSnapshot } from "../model";
import {
  craftConditionsToPendingRanges,
  craftItemToTryOn,
} from "../build/importers.mts";
import "./craft.css";

type Catalog = Extract<CraftResponse, { kind: "catalog" }>;
type Edit = { group: number; choice?: number; manual?: boolean };
type SubTab = "plan" | "simulator" | "history";

const priorityLabel = {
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
    <Modal
      title={item ? "Уточнить JSON предмета" : "Импорт предмета"}
      close={close}
    >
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

function RevealOptionsDialog({
  view,
  item,
  close,
  save,
}: {
  view: Inspection;
  item: ItemState;
  close: () => void;
  save: (hidden: ItemState["hidden"]) => void;
}) {
  const [side, setSide] = useState<"prefix" | "suffix">(
    item.hidden?.side ?? "prefix",
  );
  const [reroll, setReroll] = useState(!!item.hidden?.reroll);
  const [picked, setPicked] = useState<string[]>(item.hidden?.options ?? []);
  const [query, setQuery] = useState("");

  const sideLabel = side === "prefix" ? "Префикс" : "Суффикс";
  const pool = useMemo(() => {
    const q = query.trim().toLowerCase();
    return view.revealPool.filter(
      (o) =>
        o.side === sideLabel &&
        (!q ||
          o.label.toLowerCase().includes(q) ||
          o.modId.toLowerCase().includes(q) ||
          o.source.toLowerCase().includes(q)),
    );
  }, [view.revealPool, sideLabel, query]);

  function togglePick(modId: string) {
    setPicked((prev) => {
      if (prev.includes(modId)) return prev.filter((x) => x !== modId);
      if (prev.length >= 3) return prev;
      return [...prev, modId];
    });
  }

  return (
    <Modal title="Раскрытие десекрации (Well of Souls)" close={close}>
      <div className="craft-form">
        <p className="muted">
          Выберите сторону и 3 варианта, показанных у Well of Souls. Помощник
          сравнит их по цели, защищённым условиям, цене снятия (Omen of Light) и
          подскажет, нужен ли переброс через Echoes.
        </p>
        <div className="row wrap">
          <label className="grow">
            Сторона раскрытия
            <select
              value={side}
              onChange={(e) => {
                setSide(e.target.value as "prefix" | "suffix");
                setPicked([]);
              }}
            >
              <option value="prefix">Префикс</option>
              <option value="suffix">Суффикс</option>
            </select>
          </label>
          <label className="wl-check" style={{ marginTop: 18 }}>
            <input
              type="checkbox"
              checked={reroll}
              onChange={(e) => setReroll(e.target.checked)}
            />
            <span>Доступен переброс (Echoes)</span>
          </label>
        </div>

        <div className="row wrap">
          <small>Выбрано вариантов: {picked.length} / 3</small>
          {picked.length > 0 && (
            <button
              type="button"
              className="plain right"
              onClick={() => setPicked([])}
            >
              Сбросить выбор
            </button>
          )}
        </div>
        {picked.length > 0 && (
          <div className="wl-chip-wrap">
            {picked.map((id) => {
              const o = view.revealPool.find((x) => x.modId === id);
              return (
                <button
                  type="button"
                  key={id}
                  className="wl-cap-pill"
                  onClick={() => togglePick(id)}
                >
                  {o?.label ?? id} ✕
                </button>
              );
            })}
          </div>
        )}

        <input
          type="search"
          placeholder="Поиск варианта (напр. Movement, Life, Resistance)"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="craft-options wl-scroll">
          {pool.slice(0, 120).map((o) => {
            const on = picked.includes(o.modId);
            return (
              <button
                type="button"
                className="wl-entry wl-mod-entry"
                key={o.modId}
                aria-pressed={on}
                disabled={!on && picked.length >= 3}
                onClick={() => togglePick(o.modId)}
              >
                <span className="wl-mod-entry-body">
                  <span>{o.label}</span>
                  <small className="muted">
                    {description(o)}
                    {o.level > 0 ? " · iLvl " + o.level : ""}
                  </small>
                </span>
              </button>
            );
          })}
        </div>

        <div className="row">
          <button
            type="button"
            className="btn main"
            disabled={picked.length !== 3}
            onClick={() => {
              save({
                side,
                minimum: item.hidden?.minimum ?? 0,
                options: picked,
                reroll,
              });
              close();
            }}
          >
            <Check size={16} /> Сравнить 3 варианта
          </button>
          {item.hidden && (
            <button
              type="button"
              className="btn flat"
              onClick={() => {
                save(undefined);
                close();
              }}
            >
              Убрать скрытое свойство
            </button>
          )}
        </div>
      </div>
    </Modal>
  );
}

function conditionLabel(view: Inspection, c: Condition) {
  if (c.kind === "open_slot")
    return (
      <>
        Свободный {c.side === "prefix" ? "префикс" : "суффикс"} ≥ {c.min}
      </>
    );
  if (c.kind === "total")
    return (
      <>
        {fields[c.field] ?? c.field} ≥ {c.min}
      </>
    );
  const o = view.options.find((x) => x.modId === c.modId && x.via === c.via);
  if (!o) return <>{c.modId} · недоступно</>;
  const tierStr = o.tier ? ` · T${o.tier}${c.better ? "+" : ""}` : "";
  const rollStr = c.minimum.some((n) => n !== null)
    ? " · ≥ " + rolls(o, c.minimum)
    : "";
  return (
    <>
      {o.label}
      <small className="muted">
        {o.side}
        {tierStr}
        {c.fractured ? " · Закреплено" : ""}
        {rollStr}
      </small>
    </>
  );
}

function buildSlotPresets(
  cls: string | undefined,
  view: Inspection | undefined,
): Array<{ label: string; goal: Objective }> {
  if (!view || !cls) return [];
  const findTier = (prefix: string, targetTier: number) => {
    const matches = view.options
      .filter(
        (o) =>
          o.source === "Обычный" &&
          o.modId.startsWith(prefix) &&
          typeof o.tier === "number",
      )
      .sort((a, b) => (a.tier ?? 99) - (b.tier ?? 99));
    return (
      matches.find((m) => m.tier === targetTier) ??
      matches[Math.min(targetTier - 1, matches.length - 1)]
    );
  };
  const modCond = (o: NonNullable<ReturnType<typeof findTier>>): Condition => ({
    kind: "mod",
    modId: o.modId,
    better: true,
    minimum: o.stats.map(() => null),
  });

  const presets: Array<{ label: string; goal: Objective }> = [];
  const life = findTier("IncreasedLife", 2);
  const fire = findTier("FireResist", 2);
  const cold = findTier("ColdResist", 2);
  const light = findTier("LightningResist", 2);
  const resChoices = [fire, cold, light]
    .filter((x): x is NonNullable<typeof x> => !!x)
    .map(modCond);

  if (cls === "Boots") {
    const ms = findTier("MovementVelocity", 2);
    if (ms && life && resChoices.length >= 2) {
      presets.push({
        label: "30%+ MS + Жизнь T2+ + 2 Резиста",
        goal: [
          { priority: "required", count: 1, choices: [modCond(ms)] },
          { priority: "required", count: 1, choices: [modCond(life)] },
          { priority: "required", count: 2, choices: resChoices },
        ],
      });
    }
  } else if (
    [
      "Bow",
      "Crossbow",
      "Two Hand Mace",
      "One Hand Mace",
      "Warstaff",
      "Spear",
      "Dagger",
    ].includes(cls)
  ) {
    const as = findTier("LocalIncreasedAttackSpeed", 2);
    const physPct = findTier("LocalIncreasedPhysicalDamagePercent", 2);
    if (physPct && as) {
      presets.push({
        label: "% Физ T2+ + Скорость атаки T2+",
        goal: [
          { priority: "required", count: 1, choices: [modCond(physPct)] },
          { priority: "required", count: 1, choices: [modCond(as)] },
        ],
      });
    }
  } else if (life && resChoices.length >= 2) {
    presets.push({
      label: "Жизнь T2+ + 2 Резиста T2+",
      goal: [
        { priority: "required", count: 1, choices: [modCond(life)] },
        { priority: "required", count: 2, choices: resChoices },
      ],
    });
  }
  return presets;
}

function Builder({ catalog }: { catalog: Catalog }) {
  const defaultBaseId = (
    catalog.bases.find((b) => b.name === "Dualstring Bow") ?? catalog.bases[0]
  ).id;
  const [sessionSnap, setSessionSnap] = useState<CraftSessionSnapshot>();
  const [localState, setLocalState] = useState<{
    item: ItemState;
    goal: Objective;
  }>({
    item: blank(defaultBaseId),
    goal: [],
  });
  const [subTab, setSubTab] = useState<SubTab>("plan");
  const [pickingBase, setPickingBase] = useState(false);
  const [drawerOpen, setDrawerOpen] = useState(false);
  const [condEdit, setCondEdit] = useState<Edit>();
  const [dialog, open] = useState<"import" | "edit" | "reveal" | "manual">();
  const [reply, show] = useState<{
    state: typeof localState;
    view: Inspection;
  }>();
  const [error, warn] = useState("");
  const [attempt, retry] = useState(0);
  const [augPick, setAugPick] = useState("");
  const [newProjName, setNewProjName] = useState("");
  const [showNewProj, setShowNewProj] = useState(false);

  const { item, goal } = localState;

  useEffect(() => {
    let active = true;
    void window.lens
      .craftSession({ kind: "get" })
      .then((snap) => {
        if (!active) return;
        setSessionSnap(snap);
        setLocalState({ item: snap.session.item, goal: snap.session.goal });
      })
      .catch(() => {});

    const off = window.lens.onCraftSession((snap) => {
      if (!active) return;
      setSessionSnap((prev) => {
        if (prev && prev.session.id !== snap.session.id) {
          setPickingBase(false);
          setCondEdit(undefined);
          setSubTab("plan");
        }
        return snap;
      });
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
      .catch((e) => warn(errorText(e)));
  };

  async function dispatch(
    act: Parameters<typeof window.lens.craftSession>[0],
    replan = false,
  ) {
    warn("");
    try {
      const next = await window.lens.craftSession(act);
      setSessionSnap(next);
      setLocalState({ item: next.session.item, goal: next.session.goal });
      if (replan && next.session.goal.some((g) => g.priority === "required")) {
        const planned = await window.lens.craftSession({ kind: "plan" });
        setSessionSnap(planned);
      }
    } catch (e) {
      warn(errorText(e));
    }
  }

  const base = catalog.bases.find((b) => b.id === item.baseId);
  const change = (patch: Partial<ItemState>) =>
    set({ ...localState, item: { ...item, ...patch } });
  const updateGoal = (i: number, patch: Partial<Objective[number]>) =>
    set({ item, goal: goal.map((g, j) => (i === j ? { ...g, ...patch } : g)) });
  const removeChoice = (i: number, j: number) => {
    const choices = goal[i].choices.filter((_, k) => k !== j);
    if (!choices.length) set({ item, goal: goal.filter((_, k) => i !== k) });
    else
      updateGoal(i, {
        choices,
        count: Math.min(goal[i].count, choices.length),
      });
  };

  const [theme, setTheme] = useState<BuildTheme | undefined>();
  const [inlineNotice, setInlineNotice] = useState<{
    modId: string;
    answer: InlineAnswer;
  } | null>(null);

  async function askInlineEdit(
    modId: string,
    ask: "remove" | "replace" | "value",
  ) {
    try {
      const res = await window.lens.craft({
        kind: "inline-edit",
        item,
        modId,
        ask,
      });
      if (res.kind !== "inline-edit") return;
      if (!res.answer.ok || ask === "value") {
        setInlineNotice({ modId, answer: res.answer });
        return;
      }
      setInlineNotice({ modId, answer: res.answer });
      if (ask === "remove") {
        const applied = await window.lens.craft({
          kind: "apply-card-edit",
          item,
          removeModIds: [modId],
          addModIds: [],
        });
        if (applied.kind === "apply-card-edit") {
          set({ item, goal: applied.goal });
        }
      } else if (ask === "replace") {
        const applied = await window.lens.craft({
          kind: "apply-card-edit",
          item,
          removeModIds: [modId],
          addModIds: [],
        });
        if (applied.kind === "apply-card-edit") {
          set({ item, goal: applied.goal });
          setCondEdit({ group: applied.goal.length });
        }
      }
    } catch (e) {
      warn(errorText(e));
    }
  }

  useEffect(() => {
    let active = true;
    warn("");
    const timer = setTimeout(() => {
      window.lens
        .craft({ kind: "inspect", item, goal, ...(theme ? { theme } : {}) })
        .then((view) => {
          if (active && view.kind === "inspect")
            show({ state: localState, view });
        })
        .catch((e) => {
          if (active) warn(errorText(e));
        });
    }, 70);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [localState, attempt, theme]);

  const view =
    reply?.state.item.baseId === item.baseId ? reply.view : undefined;
  const ready = reply?.state === localState;
  const result = ready ? view?.assessment : undefined;
  const progress = result && "groups" in result ? result.groups : undefined;
  const presets = useMemo(
    () => buildSlotPresets(base?.cls, view),
    [base?.cls, view],
  );

  function saveCondition(c: Condition) {
    if (!condEdit) return;
    const { group: i, choice: j } = condEdit;
    if (!goal[i]) {
      set({
        item,
        goal: [...goal, { priority: "required", count: 1, choices: [c] }],
      });
    } else {
      updateGoal(i, {
        choices:
          j === undefined
            ? [...goal[i].choices, c]
            : goal[i].choices.map((x, k) => (k === j ? c : x)),
      });
    }
    setCondEdit(undefined);
  }

  function saveManualAffix(c: Condition) {
    if (c.kind !== "mod") return;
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
    open(undefined);
  }

  function addCurrentModsToGoal() {
    if (!view || !item.affixes.length) return;
    const existingModIds = new Set(
      goal.flatMap((g) =>
        g.choices.filter((c) => c.kind === "mod").map((c) => c.modId),
      ),
    );
    const additions: Objective = [];
    for (const a of item.affixes) {
      if (existingModIds.has(a.modId)) continue;
      const opt = view.options.find(
        (o) => o.modId === a.modId && o.via === a.via,
      );
      if (!opt) continue;
      additions.push({
        priority: "required",
        protect: true,
        count: 1,
        choices: [
          {
            kind: "mod",
            modId: a.modId,
            via: a.via,
            better: !!opt.tier && !a.via,
            minimum: opt.stats.map(() => null),
          },
        ],
      });
    }
    if (additions.length) {
      set({ item, goal: [...goal, ...additions].slice(0, 32) });
    }
  }

  const pinned = !!sessionSnap?.session.pinned;
  const sessions = sessionSnap?.sessions ?? [];
  const stepsCount = sessionSnap?.expenses.stepsCount ?? 0;
  const hasMissingPrices =
    (sessionSnap?.comparison?.all.some((p) => !p.cost.complete) ?? false) &&
    sessionSnap?.plan?.status !== "met";
  const calculatedStats =
    result && "values" in result
      ? Object.entries(result.values).filter(([, v]) => v !== 0)
      : [];

  return (
    <div className="wl-craft-shell">
      <datalist id="craft-consumables-list">
        {catalog.consumables.map((c) => (
          <option key={c.id} value={c.name} />
        ))}
      </datalist>

      {/* Unified Page Header */}
      <div className="wl-header">
        <div className="wl-header-left">
          <h1>Item Craft Helper</h1>
          {!pickingBase && (
            <button
              type="button"
              className="btn flat wl-sm-btn"
              onClick={() => {
                setCondEdit(undefined);
                setPickingBase(true);
              }}
            >
              Выбрать базу
            </button>
          )}
          {!pickingBase && sessionSnap && sessions.length > 0 && (
            <div className="wl-proj-inline">
              <select
                aria-label="Активный проект крафта"
                value={sessionSnap.session.id}
                onChange={(e) =>
                  void dispatch({
                    kind: "switch-session",
                    sessionId: e.target.value,
                  })
                }
              >
                {sessions.map((proj) => {
                  const bName =
                    catalog.bases.find((b) => b.id === proj.baseId)?.name ?? "";
                  return (
                    <option key={proj.id} value={proj.id}>
                      {proj.title ||
                        (proj.id === "active" ? "Основной проект" : proj.id)}
                      {bName ? ` · ${bName}` : ""}
                    </option>
                  );
                })}
              </select>
              {showNewProj ? (
                <div className="row small">
                  <input
                    placeholder="Название…"
                    value={newProjName}
                    onChange={(e) => setNewProjName(e.target.value)}
                    style={{ width: 135, height: 32 }}
                  />
                  <button
                    type="button"
                    className="btn main wl-sm-btn"
                    onClick={() => {
                      void dispatch({
                        kind: "create-session",
                        title: newProjName.trim() || "Новый проект",
                        baseId: item.baseId,
                      });
                      setNewProjName("");
                      setShowNewProj(false);
                    }}
                  >
                    OK
                  </button>
                  <button
                    type="button"
                    className="btn flat wl-sm-btn"
                    onClick={() => setShowNewProj(false)}
                  >
                    ✕
                  </button>
                </div>
              ) : (
                <button
                  type="button"
                  className="plain gold"
                  title="Новый проект"
                  aria-label="Новый проект"
                  onClick={() => setShowNewProj(true)}
                >
                  <FolderPlus size={16} />
                </button>
              )}
              <button
                type="button"
                className="plain muted wl-proj-del"
                title="Удалить текущий проект"
                aria-label="Удалить текущий проект"
                onClick={() => {
                  const cur = sessionSnap.session;
                  const title =
                    cur.title ||
                    (cur.id === "active" ? "Основной проект" : cur.id);
                  const msg =
                    sessions.length > 1
                      ? `Удалить проект «${title}» и всю его историю?`
                      : `Удалить и очистить проект «${title}»?`;
                  if (confirm(msg)) {
                    void dispatch({
                      kind: "delete-session",
                      sessionId: cur.id,
                    });
                  }
                }}
              >
                <Trash2 size={15} />
              </button>
            </div>
          )}
        </div>

        {!pickingBase && (
          <div className="wl-header-right">
            <button
              type="button"
              className="btn flat"
              onClick={() => open("import")}
            >
              <ClipboardPaste size={15} /> Импорт предмета
            </button>
            <button
              type="button"
              className="btn flat wl-settings-btn"
              onClick={() => setDrawerOpen(true)}
            >
              <Settings2 size={15} /> Цены и лимиты
              {hasMissingPrices && <span className="wl-dot-warn" />}
            </button>
            <button
              type="button"
              className={pinned ? "btn" : "btn main"}
              onClick={() =>
                void dispatch({ kind: "pin", pinned: !pinned })
              }
            >
              {pinned ? <PinOff size={15} /> : <Pin size={15} />}
              {pinned ? "Открепить карточку" : "Закрепить в игре"}
            </button>
          </div>
        )}
      </div>

      {/* Sub-tabs (hidden during Base Picker) */}
      {!pickingBase && (
        <div className="wl-subtabs" role="tablist">
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "plan"}
            className={"wl-subtab" + (subTab === "plan" ? " on" : "")}
            onClick={() => setSubTab("plan")}
          >
            План крафта
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "simulator"}
            className={"wl-subtab" + (subTab === "simulator" ? " on" : "")}
            onClick={() => {
              setCondEdit(undefined);
              setSubTab("simulator");
            }}
          >
            Симулятор
          </button>
          <button
            type="button"
            role="tab"
            aria-selected={subTab === "history"}
            className={"wl-subtab" + (subTab === "history" ? " on" : "")}
            onClick={() => {
              setCondEdit(undefined);
              setSubTab("history");
            }}
          >
            <span>История и расходы</span>
            <span className="wl-tab-badge">{stepsCount}</span>
          </button>
        </div>
      )}

      {error && (
        <div role="alert" className="panel wl-pad row wrap" style={{ marginBottom: 14 }}>
          <span className="grow">{error}</span>
          <button
            type="button"
            className="btn"
            onClick={() => retry(attempt + 1)}
          >
            Повторить
          </button>
          <button
            type="button"
            className="btn flat"
            onClick={() => set({ item: blank(catalog.bases[0].id), goal: [] })}
          >
            Сбросить ввод
          </button>
        </div>
      )}

      {/* Main Content Area */}
      {pickingBase ? (
        <CraftBasePicker
          bases={catalog.bases}
          currentItem={item}
          onCancel={() => setPickingBase(false)}
          onImport={() => open("import")}
          onConfirm={(nextItem) => {
            set({ item: nextItem, goal });
            setPickingBase(false);
            setSubTab("plan");
            if (goal.length === 0) setCondEdit({ group: 0 });
          }}
        />
      ) : subTab === "history" && sessionSnap ? (
        <CraftHistoryTab
          snap={sessionSnap}
          consumables={catalog.consumables}
          onDispatch={dispatch}
        />
      ) : (
        /* Workspace 2-Column Activity Layout */
        <div className="wl-activity">
          {/* Left Column: Item Card + Goals Card */}
          <div className="wl-left-col">
            {/* Item Summary Card */}
            <section className="panel wl-card">
              <div className="wl-item-head">
                <span className="wl-entry-art xl">
                  <Slot
                    base={base?.name ?? ""}
                    icon={craftItemIcon(item.baseId, base?.name, base?.cls)}
                  />
                </span>
                <div className="grow min-w-0">
                  <h3 className="wl-serif-h3">{base?.name ?? item.baseId}</h3>
                  <div className="muted small">
                    {item.rarity} · iLvl {item.ilvl ?? "—"} · Качество{" "}
                    {item.quality}%
                  </div>
                  {ready && view?.free && (
                    <div className="muted tiny">
                      Свободно: П {view.free.prefix} · С {view.free.suffix}
                      {view.maxSockets > 0 ? ` · Гнёзда ${view.free.sockets}` : ""}
                    </div>
                  )}
                </div>
                <div className="wl-item-actions">
                  <button
                    type="button"
                    className="btn flat wl-icon-btn"
                    title="Изменить базу"
                    aria-label="Изменить базу"
                    onClick={() => {
                      setCondEdit(undefined);
                      setPickingBase(true);
                    }}
                  >
                    <Pencil size={14} />
                  </button>
                  <button
                    type="button"
                    className="btn flat wl-icon-btn small"
                    title="Примерить в Build Helper"
                    onClick={() => {
                      const ranges = craftConditionsToPendingRanges(
                        goal.flatMap((g) => g.choices),
                      );
                      window.lens?.sendToBuild?.(
                        craftItemToTryOn(
                          item,
                          base?.name ?? item.baseId,
                          base?.name,
                          ranges.length ? ranges : undefined,
                        ),
                      );
                    }}
                  >
                    В Build Helper
                  </button>
                  <button
                    type="button"
                    className="btn flat wl-icon-btn small"
                    title="Редактировать JSON"
                    onClick={() => open("edit")}
                  >
                    JSON
                  </button>
                </div>
              </div>

              {/* Current properties collapsible details (open if item has affixes/stats) */}
              <details
                className="wl-item-details"
                open={
                  item.affixes.length > 0 ||
                  calculatedStats.length > 0 ||
                  !!item.hidden
                }
              >
                <summary className="muted small">
                  Текущие свойства
                  {item.affixes.length > 0 ? ` (${item.affixes.length})` : ""}
                </summary>

                <div className="wl-item-body">
                  {/* Compact inline meta: rarity / iLvl / quality / sockets / catalyst / corrupted */}
                  <div className="wl-meta-row">
                    <label>
                      iLvl
                      <input
                        type="number"
                        min={1}
                        max={100}
                        value={item.ilvl ?? ""}
                        onChange={(e) =>
                          change({
                            ilvl: e.target.value
                              ? e.target.valueAsNumber
                              : null,
                          })
                        }
                      />
                    </label>
                    <label>
                      Редкость
                      <select
                        value={item.rarity}
                        onChange={(e) =>
                          change({
                            rarity: e.target.value as ItemState["rarity"],
                          })
                        }
                      >
                        <option>Normal</option>
                        <option disabled={base?.cls === "Active Skill Gem"}>
                          Magic
                        </option>
                        <option
                          disabled={
                            base?.cls === "Active Skill Gem" || view?.magicOnly
                          }
                        >
                          Rare
                        </option>
                      </select>
                    </label>
                    <label>
                      Кач., %
                      <input
                        type="number"
                        min={0}
                        max={50}
                        value={item.quality || ""}
                        placeholder="0"
                        onChange={(e) =>
                          change({
                            quality: Math.max(
                              0,
                              Math.min(50, Number(e.target.value) || 0),
                            ),
                          })
                        }
                      />
                    </label>
                    {view && view.maxSockets > 0 && (
                      <label>
                        Гнёзда
                        <input
                          type="number"
                          min={0}
                          max={Math.max(view.maxSockets + 1, 5)}
                          value={item.sockets}
                          onChange={(e) => {
                            const nextSockets = Math.max(
                              0,
                              Math.min(5, Math.floor(e.target.valueAsNumber || 0)),
                            );
                            change({
                              sockets: nextSockets,
                              augments: item.augments.slice(0, nextSockets),
                            });
                          }}
                        />
                      </label>
                    )}
                  </div>

                  <div className="row wrap small">
                    {view?.canCatalyst && view.availableCatalysts.length > 0 && (
                      <label className="row small grow">
                        Катализатор:
                        <select
                          style={{ height: 30 }}
                          value={item.catalyst ?? ""}
                          onChange={(e) =>
                            change({ catalyst: e.target.value || undefined })
                          }
                        >
                          <option value="">Нет</option>
                          {view.availableCatalysts.map((cat) => (
                            <option key={cat.id} value={cat.id}>
                              {cat.name}
                            </option>
                          ))}
                        </select>
                      </label>
                    )}
                    <label className="wl-check">
                      <input
                        type="checkbox"
                        checked={!!item.corrupted}
                        onChange={(e) =>
                          change({
                            corrupted: e.target.checked || undefined,
                            doubleCorrupted: e.target.checked
                              ? item.doubleCorrupted
                              : undefined,
                          })
                        }
                      />
                      <span>Corrupted</span>
                    </label>
                  </div>

                  {view &&
                    item.sockets > 0 &&
                    view.availableAugments.length > 0 && (
                      <div className="row small">
                        <select
                          aria-label="Добавить вставку"
                          style={{ height: 30 }}
                          value={augPick}
                          onChange={(e) => setAugPick(e.target.value)}
                          disabled={item.augments.length >= item.sockets}
                        >
                          <option value="">
                            {item.augments.length >= item.sockets
                              ? "Все гнёзда заняты"
                              : "Добавить руну…"}
                          </option>
                          {view.availableAugments.map((aug) => (
                            <option key={aug.id} value={aug.id}>
                              {aug.name}
                            </option>
                          ))}
                        </select>
                        <button
                          type="button"
                          className="btn flat wl-sm-btn"
                          disabled={
                            !augPick || item.augments.length >= item.sockets
                          }
                          onClick={() => {
                            if (!augPick) return;
                            change({ augments: [...item.augments, augPick] });
                            setAugPick("");
                          }}
                        >
                          +
                        </button>
                      </div>
                    )}

                  {view?.implicits.map((o) => (
                    <div key={o.modId} className="wl-affix-line">
                      <div className="wl-affix-text">{o.label}</div>
                      <small className="muted">Встроенное свойство</small>
                    </div>
                  ))}

                  {view?.affixes.map((a, i) => {
                    const rawAffix =
                      i < item.affixes.length ? item.affixes[i] : undefined;
                    return (
                      <div className="wl-affix-row" key={i}>
                    <div className="row">
                          <div className="grow">
                            <span
                              className={
                                rawAffix?.fractured
                                  ? "wl-affix-frac"
                                  : "wl-affix-text"
                              }
                            >
                              {a.label}
                              {rawAffix?.fractured ? " · закреплено" : ""}
                            </span>
                            <small className="muted">
                              {description(a)}
                              {a.values?.length
                                ? " · " + rolls(a, a.values)
                                : ""}
                              {"origin" in a && a.origin && a.origin.kind !== "normal" && (
                                <span
                                  className="wl-origin-pill"
                                  title={a.origin.detail}
                                >
                                  {a.origin.badge}
                                </span>
                              )}
                            </small>
                          </div>
                          {rawAffix && (
                            <div className="wl-affix-actions row small">
                              <button
                                type="button"
                                className="plain tiny"
                                disabled={!ready}
                                title="Пометить в цели как нежелательный (убрать крафтом)"
                                onClick={() => void askInlineEdit(a.modId, "remove")}
                              >
                                Снять
                              </button>
                              <button
                                type="button"
                                className="plain tiny"
                                disabled={!ready}
                                title="Заменить этот мод на другой и подобрать маршрут"
                                onClick={() => void askInlineEdit(a.modId, "replace")}
                              >
                                Заменить
                              </button>
                              <button
                                type="button"
                                className="plain tiny"
                                disabled={!ready}
                                title="Как изменить числовой ролл этого мода"
                                onClick={() => void askInlineEdit(a.modId, "value")}
                              >
                                Ролл
                              </button>
                              <button
                                type="button"
                                className={
                                  "plain" + (rawAffix.fractured ? " gold" : "")
                                }
                                disabled={!ready}
                                title={
                                  rawAffix.fractured
                                    ? "Снять Fractured"
                                    : "Закрепить (Fractured)"
                                }
                                onClick={() =>
                                  change({
                                    affixes: item.affixes.map((x, j) =>
                                      j === i
                                        ? {
                                            ...x,
                                            fractured: x.fractured
                                              ? undefined
                                              : true,
                                          }
                                        : x,
                                    ),
                                  })
                                }
                              >
                                {rawAffix.fractured ? (
                                  <Lock size={14} />
                                ) : (
                                  <LockOpen size={14} />
                                )}
                              </button>
                              <button
                                type="button"
                                className="plain"
                                disabled={!ready}
                                aria-label="Убрать свойство"
                                onClick={() =>
                                  change({
                                    affixes: item.affixes.filter(
                                      (_, j) => i !== j,
                                    ),
                                  })
                                }
                              >
                                <X size={15} />
                              </button>
                            </div>
                          )}
                        </div>
                        {inlineNotice?.modId === a.modId && (
                          <div className="wl-inline-note">
                            <div className="row">
                              <strong className="grow">
                                {inlineNotice.answer.title}
                              </strong>
                              <button
                                type="button"
                                className="plain"
                                onClick={() => setInlineNotice(null)}
                              >
                                <X size={12} />
                              </button>
                            </div>
                            <div className="small muted">
                              {inlineNotice.answer.text}
                            </div>
                            {inlineNotice.answer.suggestions.length > 0 && (
                              <ul className="wl-inline-sugg">
                                {inlineNotice.answer.suggestions.map((sg, k) => (
                                  <li key={k}>{sg}</li>
                                ))}
                              </ul>
                            )}
                          </div>
                        )}
                      </div>
                    );
                  })}

                  {item.hidden && (
                    <div className="craft-hidden-badge row">
                      <span className="grow small">
                        Десекрация ·{" "}
                        {item.hidden.side === "prefix" ? "Префикс" : "Суффикс"}
                        {item.hidden.options ? " (3 вар.)" : ""}
                      </span>
                      <button
                        type="button"
                        className="plain gold small"
                        onClick={() => open("reveal")}
                      >
                        Изменить
                      </button>
                    </div>
                  )}

                  {view?.augments.map((s, i) => (
                    <div className="row small" key={i}>
                      <span className="grow">{s}</span>
                      <button
                        type="button"
                        className="plain muted"
                        aria-label="Убрать вставку"
                        onClick={() =>
                          change({
                            augments: item.augments.filter((_, j) => j !== i),
                          })
                        }
                      >
                        <X size={14} />
                      </button>
                    </div>
                  ))}

                  <div className="row wrap">
                    {item.rarity !== "Normal" && (
                      <button
                        type="button"
                        className="btn flat wl-sm-btn"
                        disabled={!ready}
                        onClick={() => open("manual")}
                      >
                        <Plus size={14} /> Добавить свойство
                      </button>
                    )}
                    {item.rarity === "Rare" &&
                      view &&
                      view.revealPool.length > 0 && (
                        <button
                          type="button"
                          className="btn flat wl-sm-btn gold"
                          onClick={() => open("reveal")}
                        >
                          <Sparkles size={14} /> Well of Souls
                        </button>
                      )}
                  </div>

                  {ready &&
                    view?.issues.map((i, n) => (
                      <p key={n} role="alert" className="small">
                        {i.reason}
                      </p>
                    ))}

                  {calculatedStats.length > 0 && (
                    <dl className="wl-stats-dl">
                      {calculatedStats.map(([k, v]) => (
                        <div key={k}>
                          <dt>{fields[k] ?? k}</dt>
                          <dd>{v}</dd>
                        </div>
                      ))}
                    </dl>
                  )}

                  {ready && view?.rating && (
                    <div className="wl-rating-box">
                      <div className="row wrap">
                        <strong className={`wl-rating-badge ${view.rating.label}`}>
                          {view.rating.labelText}
                        </strong>
                        <span className="small muted grow">
                          {view.rating.summary}
                        </span>
                      </div>
                      {view.rating.themes.length > 1 && (
                        <div className="wl-chip-wrap" style={{ marginTop: 6 }}>
                          {view.rating.themes.map((t) => (
                            <button
                              key={t}
                              type="button"
                              className={
                                "wl-strat-pill" +
                                (view.rating!.theme === t ? " active" : "")
                              }
                              onClick={() => setTheme(t)}
                            >
                              {THEME_LABELS[t]}
                            </button>
                          ))}
                        </div>
                      )}
                    </div>
                  )}

                  {ready && view?.clues && view.clues.length > 0 && (
                    <details className="wl-clues-box">
                      <summary className="small muted">
                        Как сделана вещь ({view.clues.length})
                      </summary>
                      <ul className="wl-clues-list">
                        {view.clues.map((c, idx) => (
                          <li key={idx}>
                            <strong>{c.title}</strong> — {c.text}
                          </li>
                        ))}
                      </ul>
                    </details>
                  )}
                </div>
              </details>
            </section>

            {/* Goals Card ("Нужные модификаторы") */}
            <section className="panel wl-card">
              <div className="row">
                <h3 className="wl-serif-h3 grow">Нужные модификаторы</h3>
                {item.affixes.length > 0 && (
                  <button
                    type="button"
                    className="plain gold small"
                    disabled={!ready}
                    title="Сохранить все текущие моды вещи как защищённые условия"
                    onClick={addCurrentModsToGoal}
                  >
                    + Текущие
                  </button>
                )}
                {goal.length > 0 && (
                  <button
                    type="button"
                    className="plain muted small"
                    onClick={() => set({ item, goal: [] })}
                  >
                    Очистить
                  </button>
                )}
              </div>

              {ready && view?.proposals && view.proposals.length > 0 && (
                <div className="wl-proposals">
                  <div className="tiny muted">Авто-подбор цели:</div>
                  <div className="wl-chip-wrap">
                    {view.proposals.map((prop) => (
                      <button
                        key={prop.id}
                        type="button"
                        className="btn flat wl-sm-btn"
                        title={`${prop.about}\n${prop.targetLabels.join(" · ")}`}
                        onClick={() => set({ item, goal: prop.goal })}
                      >
                        <Sparkles size={13} /> {prop.name} ({prop.targetModIds.length})
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {goal.length > 0 && (
                <div className="wl-goal-list">
                  {goal.map((g, i) => {
                    const grpProgress = progress?.[i];
                    const grpMet =
                      grpProgress !== undefined && grpProgress.hits >= g.count;
                    return (
                      <div className="wl-goal-group" key={i}>
                        {(goal.length > 1 ||
                          g.choices.length > 1 ||
                          g.priority !== "required" ||
                          g.protect) && (
                          <div className="wl-goal-controls">
                            <select
                              aria-label="Приоритет"
                              value={g.priority}
                              onChange={(e) =>
                                updateGoal(i, {
                                  priority: e.target.value as typeof g.priority,
                                })
                              }
                            >
                              {Object.entries(priorityLabel).map(([k, v]) => (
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
                                  updateGoal(i, {
                                    count: Number(e.target.value),
                                  })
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
                              <label
                                className="wl-check tiny"
                                title="Исключить шаги, рискующие потерять это условие"
                              >
                                <input
                                  type="checkbox"
                                  checked={!!g.protect}
                                  onChange={(e) =>
                                    updateGoal(i, {
                                      protect: e.target.checked || undefined,
                                    })
                                  }
                                />
                                <span>Не терять</span>
                              </label>
                            )}
                          </div>
                        )}

                        {g.choices.map((c, j) => {
                          const choice = grpProgress?.choices[j];
                          const isHit = !!choice?.hit || grpMet;
                          return (
                            <div key={j} className="wl-goal-row">
                              <button
                                type="button"
                                className="plain wl-goal-btn"
                                disabled={!ready}
                                onClick={() =>
                                  setCondEdit({ group: i, choice: j })
                                }
                              >
                                <span
                                  className={
                                    isHit
                                      ? g.priority === "unwanted"
                                        ? "neg"
                                        : "pos"
                                      : "wl-goal-pending"
                                  }
                                >
                                  {isHit ? "✓ " : ""}
                                  {view && conditionLabel(view, c)}
                                </span>
                                {choice?.issue && (
                                  <small className="neg">{choice.issue}</small>
                                )}
                              </button>
                              <button
                                type="button"
                                className="plain wl-goal-del"
                                aria-label="Удалить условие"
                                onClick={() => removeChoice(i, j)}
                              >
                                <X size={15} />
                              </button>
                            </div>
                          );
                        })}

                        <button
                          type="button"
                          className="plain muted tiny"
                          disabled={!ready || g.choices.length >= 32}
                          onClick={() => setCondEdit({ group: i })}
                        >
                          + Альтернатива
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}

              {!condEdit && (
                <button
                  type="button"
                  className={
                    "wl-full " + (goal.length ? "btn" : "btn main")
                  }
                  disabled={!ready || goal.length >= 32}
                  onClick={() => setCondEdit({ group: goal.length })}
                >
                  <Plus size={15} /> Добавить модификатор
                </button>
              )}

              {!goal.length && presets.length > 0 && (
                <div className="wl-presets">
                  <small className="muted">Быстрые шаблоны:</small>
                  {presets.map((pr, idx) => (
                    <button
                      key={idx}
                      type="button"
                      className="btn flat wl-sm-btn wl-full"
                      onClick={() => set({ item, goal: pr.goal })}
                    >
                      <Sparkles size={13} /> {pr.label}
                    </button>
                  ))}
                </div>
              )}

              <p className="muted tiny">
                Остальные свойства могут измениться.
              </p>
            </section>
          </div>

          {/* Right Column: Inline Condition Picker OR Plan Panel OR Simulator */}
          {condEdit && view ? (
            <ConditionPanel
              view={view}
              goal={goal}
              initial={
                condEdit.choice === undefined
                  ? undefined
                  : goal[condEdit.group]?.choices[condEdit.choice]
              }
              close={() => setCondEdit(undefined)}
              save={saveCondition}
            />
          ) : subTab === "simulator" && sessionSnap ? (
            <CraftSimulatorTab
              snap={sessionSnap}
              consumables={catalog.consumables}
              goalLabels={goal.map((g, i) =>
                view && g.choices.length > 0
                  ? g.choices.map((c) => conditionLabel(view, c)).join(" / ")
                  : `Условие ${i + 1}`,
              )}
            />
          ) : (
            sessionSnap && (
              <CraftPlanPanel
                snap={sessionSnap}
                view={view}
                baseName={base?.name}
                consumables={catalog.consumables}
                onDispatch={dispatch}
                onOpenSettings={() => setDrawerOpen(true)}
                onOpenHistory={() => setSubTab("history")}
                onOpenReveal={() => open("reveal")}
              />
            )
          )}
        </div>
      )}

      {/* Slide-over Settings Drawer */}
      {drawerOpen && sessionSnap && (
        <CraftSettingsDrawer
          snap={sessionSnap}
          consumables={catalog.consumables}
          onDispatch={dispatch}
          onClose={() => setDrawerOpen(false)}
        />
      )}

      {/* Modals for Import / JSON / Manual Affix / Reveal Options */}
      {dialog === "manual" && view && (
        <ConditionDialog
          view={view}
          manual
          close={() => open(undefined)}
          save={saveManualAffix}
        />
      )}
      {dialog === "reveal" && view && (
        <RevealOptionsDialog
          view={view}
          item={item}
          close={() => open(undefined)}
          save={(hidden) => change({ hidden })}
        />
      )}
      {(dialog === "import" || dialog === "edit") && (
        <ImportDialog
          item={dialog === "edit" ? item : undefined}
          close={() => open(undefined)}
          save={(nextItem) => {
            set({ item: nextItem, goal });
            setPickingBase(false);
            open(undefined);
          }}
        />
      )}
    </div>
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
          <div className="wl-header">
            <h1>Item Craft Helper</h1>
          </div>
          {error ? (
            <p role="alert">
              {error}{" "}
              <button className="btn" onClick={start}>
                Повторить
              </button>
            </p>
          ) : (
            <p className="muted">Загружаем локальный каталог…</p>
          )}
        </>
      )}
    </div>
  );
}
