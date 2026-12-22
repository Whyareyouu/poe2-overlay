import { useEffect, useMemo, useState } from "react";
import {
  Check,
  ClipboardPaste,
  FolderPlus,
  Gem,
  Lock,
  LockOpen,
  Pin,
  PinOff,
  Plus,
  Sparkles,
  Target,
  Trash2,
  X,
} from "lucide-react";
import { Heading, Modal, PanelTitle, Slot } from "./shared";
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
    <Modal title={item ? "Уточнить JSON предмета" : "Импорт предмета"} close={close}>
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

// Visual dialog for Well of Souls (3 shown Desecration Reveal options) without editing raw JSON!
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
          <label className="row small" style={{ marginTop: 18 }}>
            <input
              type="checkbox"
              checked={reroll}
              onChange={(e) => setReroll(e.target.checked)}
            />
            Доступен переброс (Omen of Abyssal Echoes)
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
          <div className="craft-picked-chips">
            {picked.map((id) => {
              const o = view.revealPool.find((x) => x.modId === id);
              return (
                <button
                  type="button"
                  key={id}
                  className="craft-chip"
                  onClick={() => togglePick(id)}
                >
                  {o?.label ?? id} <X size={13} />
                </button>
              );
            })}
          </div>
        )}

        <input
          type="search"
          placeholder="Поиск варианта (напр. Movement, Life, Resistance, Kurgal)"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
        />
        <div className="craft-options">
          {pool.slice(0, 120).map((o) => {
            const on = picked.includes(o.modId);
            return (
              <button
                type="button"
                className="plain"
                key={o.modId}
                aria-pressed={on}
                disabled={!on && picked.length >= 3}
                onClick={() => togglePick(o.modId)}
              >
                <span>{o.label}</span>
                <small>
                  {description(o)}
                  {o.level > 0 ? " · iLvl " + o.level : ""}
                </small>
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
        <small>Сейчас свободно · {view.free?.[c.side] ?? "—"}</small>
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

// Build practical slot-aware 1-click goal presets based on options actually available on this base!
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
        label: "Ботинки: 30%+ MS + Жизнь T2+ + 2 Резиста",
        goal: [
          { priority: "required", count: 1, choices: [modCond(ms)] },
          { priority: "required", count: 1, choices: [modCond(life)] },
          { priority: "required", count: 2, choices: resChoices },
        ],
      });
    }
    if (ms && resChoices.length >= 1) {
      presets.push({
        label: "Быстрые ботинки: 30%+ MS + 1 Резист",
        goal: [
          { priority: "required", count: 1, choices: [modCond(ms)] },
          { priority: "required", count: 1, choices: resChoices },
        ],
      });
    }
  } else if (
    ["Bow", "Crossbow", "Two Hand Mace", "One Hand Mace", "Warstaff", "Spear", "Dagger"].includes(
      cls,
    )
  ) {
    const as = findTier("LocalIncreasedAttackSpeed", 2);
    const physPct = findTier("LocalIncreasedPhysicalDamagePercent", 2);
    const physFlat = findTier("LocalAddedPhysicalDamage", 2);
    if (physPct && as) {
      presets.push({
        label: "Физ-оружие: % Физ T2+ + Скорость атаки T2+",
        goal: [
          { priority: "required", count: 1, choices: [modCond(physPct)] },
          { priority: "required", count: 1, choices: [modCond(as)] },
        ],
      });
    }
    if (physPct && physFlat) {
      presets.push({
        label: "Физ-оружие: pDPS ≥ 450",
        goal: [
          {
            priority: "required",
            count: 1,
            choices: [{ kind: "total", field: "pdps", min: 450 }],
          },
        ],
      });
    }
  } else if (life && resChoices.length >= 2) {
    presets.push({
      label: "Базовая защита: Жизнь T2+ + 2 Резиста T2+",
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
  const [dialog, open] = useState<Edit | "import" | "edit" | "reveal">();
  const [reply, show] = useState<{ state: typeof localState; view: Inspection }>();
  const [error, warn] = useState("");
  const [attempt, retry] = useState(0);
  const [augPick, setAugPick] = useState("");
  const [newProjName, setNewProjName] = useState("");
  const [showNewProj, setShowNewProj] = useState(false);
  const close = () => open(undefined);

  const { item, goal } = localState;

  // Single authoritative source of truth: Electron CraftSession (SQLite).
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
      .catch((e) => warn(errorText(e)));
  };

  const base = catalog.bases.find((b) => b.id === item.baseId);
  const classes = useMemo(
    () => [...new Set(catalog.bases.map((b) => b.cls))].sort(),
    [catalog.bases],
  );
  const bases = useMemo(
    () => catalog.bases.filter((b) => b.cls === base?.cls),
    [catalog.bases, base?.cls],
  );
  const change = (patch: Partial<ItemState>) =>
    set({ ...localState, item: { ...item, ...patch } });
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
          if (active && view.kind === "inspect") show({ state: localState, view });
        })
        .catch((e) => {
          if (active) warn(errorText(e));
        });
    }, 70);
    return () => {
      active = false;
      clearTimeout(timer);
    };
  }, [localState, attempt]);

  const view =
    reply?.state.item.baseId === item.baseId ? reply.view : undefined;
  const ready = reply?.state === localState;
  const result = ready ? view?.assessment : undefined;
  const progress = result && "groups" in result ? result.groups : undefined;
  const presets = useMemo(
    () => buildSlotPresets(base?.cls, view),
    [base?.cls, view],
  );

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

      {/* Multi-project session switcher bar */}
      {sessionSnap && (
        <div className="craft-projects panel row wrap">
          <label className="row small">
            Проект:
            <select
              aria-label="Активный проект крафта"
              value={sessionSnap.session.id}
              onChange={(e) =>
                void window.lens
                  .craftSession({
                    kind: "switch-session",
                    sessionId: e.target.value,
                  })
                  .then((next) => {
                    setSessionSnap(next);
                    setLocalState({
                      item: next.session.item,
                      goal: next.session.goal,
                    });
                  })
                  .catch((err) => warn(errorText(err)))
              }
            >
              {sessions.map((proj) => {
                const bName =
                  catalog.bases.find((b) => b.id === proj.baseId)?.name ?? "";
                return (
                  <option key={proj.id} value={proj.id}>
                    {proj.title || (proj.id === "active" ? "Основной проект" : proj.id)}
                    {bName ? ` · ${bName}` : ""}
                    {proj.stepsCount > 0 ? ` (${proj.stepsCount} ш.)` : ""}
                  </option>
                );
              })}
            </select>
          </label>
          {showNewProj ? (
            <div className="row small">
              <input
                placeholder="Название проекта (напр. Ботинки ES)"
                value={newProjName}
                onChange={(e) => setNewProjName(e.target.value)}
                style={{ width: 210 }}
              />
              <button
                className="btn main"
                onClick={() => {
                  void window.lens
                    .craftSession({
                      kind: "create-session",
                      title: newProjName.trim() || "Новый проект",
                      baseId: item.baseId,
                    })
                    .then((next) => {
                      setSessionSnap(next);
                      setLocalState({
                        item: next.session.item,
                        goal: next.session.goal,
                      });
                      setNewProjName("");
                      setShowNewProj(false);
                    })
                    .catch((err) => warn(errorText(err)));
                }}
              >
                Создать
              </button>
              <button
                className="btn flat"
                onClick={() => setShowNewProj(false)}
              >
                Отмена
              </button>
            </div>
          ) : (
            <button
              className="plain gold row small"
              onClick={() => setShowNewProj(true)}
            >
              <FolderPlus size={15} /> Новый проект
            </button>
          )}
          {sessions.length > 1 && (
            <button
              className="plain right small"
              title="Удалить неактивный проект"
              onClick={() => {
                const other = sessions.find(
                  (x) => x.id !== sessionSnap.session.id,
                );
                if (
                  other &&
                  confirm(
                    `Удалить проект «${other.title || other.id}» и его историю?`,
                  )
                ) {
                  void window.lens
                    .craftSession({
                      kind: "delete-session",
                      sessionId: other.id,
                    })
                    .then(setSessionSnap)
                    .catch((err) => warn(errorText(err)));
                }
              }}
            >
              <Trash2 size={14} /> Удалить другой
            </button>
          )}
        </div>
      )}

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
            max="50"
            value={item.quality || ""}
            placeholder="0"
            onChange={(e) =>
              change({ quality: Math.max(0, Math.min(50, Number(e.target.value) || 0)) })
            }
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
            {item.rarity === "Rare" && view && view.revealPool.length > 0 && (
              <button className="plain gold" onClick={() => open("reveal")}>
                <Sparkles size={14} /> Well of Souls (3 варианта)
              </button>
            )}
            <button className="plain" onClick={() => open("edit")}>
              JSON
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

            {/* Visual Item State Controls: Sockets, Catalyst, Corrupted */}
            <div className="craft-item-meta row wrap">
              {view && view.maxSockets > 0 && (
                <label className="row small">
                  Гнёзда:
                  <input
                    type="number"
                    min={0}
                    max={Math.max(view.maxSockets + 1, 5)}
                    style={{ width: 64 }}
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
              {view?.canCatalyst && view.availableCatalysts.length > 0 && (
                <label className="row small">
                  Катализатор:
                  <select
                    value={item.catalyst ?? ""}
                    onChange={(e) =>
                      change({
                        catalyst: e.target.value || undefined,
                      })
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
              <label className="row small">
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
                Corrupted
              </label>
            </div>

            {/* Visual Augments / Runes editor */}
            {view && item.sockets > 0 && view.availableAugments.length > 0 && (
              <div className="craft-aug-editor">
                <div className="row wrap">
                  <select
                    aria-label="Добавить вставку"
                    value={augPick}
                    onChange={(e) => setAugPick(e.target.value)}
                    disabled={item.augments.length >= item.sockets}
                  >
                    <option value="">
                      {item.augments.length >= item.sockets
                        ? "Все гнёзда заняты"
                        : "Добавить руну / вставку…"}
                    </option>
                    {view.availableAugments.map((aug) => (
                      <option key={aug.id} value={aug.id}>
                        {aug.name} · {aug.effect}
                      </option>
                    ))}
                  </select>
                  <button
                    type="button"
                    className="btn"
                    disabled={!augPick || item.augments.length >= item.sockets}
                    onClick={() => {
                      if (!augPick) return;
                      change({ augments: [...item.augments, augPick] });
                      setAugPick("");
                    }}
                  >
                    <Plus size={14} /> Вставить
                  </button>
                </div>
              </div>
            )}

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

            {/* Affixes with in-place Fractured toggle and inline roll editing */}
            {view?.affixes.map((a, i) => {
              const rawAffix = i < item.affixes.length ? item.affixes[i] : undefined;
              return (
                <div className="craft-affix-row" key={i}>
                  <div className="row">
                    <div className="grow">
                      {a.label}
                      <small>
                        {description(a)}
                        {a.values?.length ? " · " + rolls(a, a.values) : ""}
                      </small>
                    </div>
                    {rawAffix && (
                      <>
                        <button
                          type="button"
                          className={
                            "plain" + (rawAffix.fractured ? " gold" : "")
                          }
                          disabled={!ready}
                          title={
                            rawAffix.fractured
                              ? "Снять флаг Fractured"
                              : "Пометить как закреплённое (Fractured)"
                          }
                          onClick={() =>
                            change({
                              affixes: item.affixes.map((x, j) =>
                                j === i
                                  ? {
                                      ...x,
                                      fractured: x.fractured ? undefined : true,
                                    }
                                  : x,
                              ),
                            })
                          }
                        >
                          {rawAffix.fractured ? (
                            <Lock size={15} />
                          ) : (
                            <LockOpen size={15} />
                          )}
                        </button>
                        <button
                          type="button"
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
                      </>
                    )}
                  </div>
                  {rawAffix &&
                    a.stats.some((s) => s.min !== s.max) && (
                      <div className="row wrap craft-inline-rolls">
                        {a.stats.map(
                          (s, si) =>
                            s.min !== s.max && (
                              <label className="row small" key={si}>
                                <small>
                                  {s.min / s.scale}–{s.max / s.scale}:
                                </small>
                                <input
                                  type="number"
                                  min={s.min / s.scale}
                                  max={s.max / s.scale}
                                  step={1 / s.scale}
                                  style={{ width: 72, height: 28 }}
                                  value={
                                    rawAffix.values?.[si] === undefined
                                      ? ""
                                      : rawAffix.values[si] / s.scale
                                  }
                                  onChange={(e) => {
                                    const num = e.target.valueAsNumber;
                                    if (!Number.isFinite(num)) return;
                                    const nextVals = a.stats.map((x, sj) =>
                                      sj === si
                                        ? Math.round(num * x.scale)
                                        : (rawAffix.values?.[sj] ?? x.min),
                                    );
                                    change({
                                      affixes: item.affixes.map((x, j) =>
                                        j === i ? { ...x, values: nextVals } : x,
                                      ),
                                    });
                                  }}
                                />
                              </label>
                            ),
                        )}
                      </div>
                    )}
                </div>
              );
            })}

            {item.hidden && (
              <div className="row craft-hidden-badge">
                <span className="grow">
                  Скрытая десекрация ·{" "}
                  {item.hidden.side === "prefix" ? "Префикс" : "Суффикс"}
                  {item.hidden.options
                    ? ` (3 варианта${item.hidden.reroll ? ", Echoes активен" : ""})`
                    : ""}
                </span>
                <button
                  type="button"
                  className="plain gold"
                  onClick={() => open("reveal")}
                >
                  Изменить
                </button>
              </div>
            )}

            {item.forgemarks?.map((fm, i) => (
              <p key={i}>
                Метка кузни · {fm.kind} ({fm.side}
                {fm.minimum > 0 ? `, мин. ${fm.minimum}` : ""})
              </p>
            ))}

            {view?.augments.map((s, i) => (
              <div className="row" key={i}>
                <div className="grow">
                  {s}
                  <small>Вставка</small>
                </div>
                <button
                  type="button"
                  className="plain"
                  aria-label="Убрать вставку"
                  onClick={() =>
                    change({
                      augments: item.augments.filter((_, j) => j !== i),
                    })
                  }
                >
                  <X size={15} />
                </button>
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
                      <dt>{fields[k] ?? k}</dt>
                      <dd>{v}</dd>
                    </div>
                  ))}
              </dl>
            )}
          </div>
        </section>

        <section className="panel">
          <PanelTitle title="Целевой предмет" icon={Target}>
            {item.affixes.length > 0 && (
              <button
                className="plain gold"
                disabled={!ready}
                title="Добавить все текущие моды вещи как защищённые обязательные условия"
                onClick={addCurrentModsToGoal}
              >
                + Текущие моды вещи
              </button>
            )}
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
              <>
                <p className="muted">
                  Выберите модификатор или итоговый показатель. В одной группе
                  можно задать альтернативы (N из M). Пожелания влияют только на
                  разбор ничьих.
                </p>
                {presets.length > 0 && (
                  <div className="craft-presets">
                    <small>Быстрые шаблоны для «{base?.cls}»:</small>
                    <div className="row wrap">
                      {presets.map((pr, idx) => (
                        <button
                          type="button"
                          key={idx}
                          className="btn flat"
                          onClick={() => set({ item, goal: pr.goal })}
                        >
                          <Sparkles size={14} /> {pr.label}
                        </button>
                      ))}
                    </div>
                  </div>
                )}
              </>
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
                    <label
                      className="row small"
                      title="Исключить шаги, рискующие потерять это условие даже временно"
                    >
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
                Нажмите на условие, чтобы изменить его. Отметка «Нельзя терять»
                запрещает планировщику шаги (Chaos/Annul/Hysteria), способные
                снять уже выполненное условие.
              </small>
            )}
          </div>
        </section>
      </div>

      {sessionSnap && (
        <CraftPlanPanel
          snap={sessionSnap}
          baseName={base?.name}
          consumables={catalog.consumables}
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
      {dialog === "reveal" && view && (
        <RevealOptionsDialog
          view={view}
          item={item}
          close={close}
          save={(hidden) => change({ hidden })}
        />
      )}
      {(dialog === "import" || dialog === "edit") && (
        <ImportDialog
          item={dialog === "edit" ? item : undefined}
          close={close}
          save={(nextItem) => {
            set({ item: nextItem, goal });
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
