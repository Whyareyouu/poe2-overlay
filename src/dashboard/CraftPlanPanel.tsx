import { useEffect, useMemo, useState } from "react";
import {
  Check,
  Coins,
  Dices,
  ExternalLink,
  History,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Sparkles,
  Square,
  Undo2,
  Waypoints,
  X,
} from "lucide-react";
import type { CraftSessionSnapshot } from "../model";
import { formatExalted, lookupPrice } from "../craft/pricing.mts";
import { formatZeroSuccesses } from "../craft/odds.mts";
import { strategyMeta, type StrategyId } from "../craft/strategies.mts";
import type { ExpenseLine } from "../craft/session.mts";
import type { VictimOutcome } from "../craft/mdp.mts";
import type { ItemState } from "../craft/rules.mts";
import { CurrencyIcon } from "../Currency";
import { PanelTitle } from "./shared";

type ConsumableEntry = { id: string; name: string; kind: string };

function pct(v: number) {
  if (v > 0 && v < 0.001) return (v * 100).toFixed(3) + "%";
  return (v * 100).toFixed(v < 0.1 && v > 0 ? 1 : 0) + "%";
}

function sourceLabel(source: string) {
  switch (source) {
    case "guaranteed":
      return "Гарантированный исход";
    case "community_weights":
      return "Веса PoE2DB (точный расчёт)";
    case "interval_weights":
      return "Интервальная оценка весов";
    case "simulation":
      return "Монте-Карло (независимая проверка)";
    default:
      return "Пробел в данных";
  }
}

function victimBadge(v: VictimOutcome["verdict"]) {
  switch (v) {
    case "goal_met":
      return { text: "✓ Закрывает цель", cls: "pos" };
    case "brick":
      return { text: "✗ Необратимый тупик", cls: "neg" };
    case "lose_protected":
      return { text: "⚠ Потеря защищённого", cls: "neg" };
    case "lose_condition":
      return { text: "⚠ Потеря условия", cls: "neg" };
    case "fracture_target":
      return { text: "★ Закрепление цели", cls: "pos" };
    case "fracture_useful":
      return { text: "◆ Закрепление полезного", cls: "gold" };
    default:
      return { text: "○ Расходный мод", cls: "muted" };
  }
}

function buildBaseTradeUrl(league: string, baseName: string, ilvl: number | null) {
  const q = {
    query: {
      status: { option: "available" },
      type: baseName,
      filters: ilvl
        ? { type_filters: { filters: { ilvl: { min: ilvl } } } }
        : undefined,
    },
    sort: { price: "asc" },
  };
  return `https://www.pathofexile.com/trade2/search/poe2/${encodeURIComponent(league || "Standard")}?q=${encodeURIComponent(JSON.stringify(q))}`;
}

export function CraftPlanPanel({
  snap,
  baseName,
  consumables = [],
  onSyncSession,
}: {
  snap: CraftSessionSnapshot;
  baseName?: string;
  consumables?: ConsumableEntry[];
  onSyncSession: (next: CraftSessionSnapshot) => void;
}) {
  const { session, plan, comparison, expenses, priceSheet } = snap;
  const [showLimits, setShowLimits] = useState(false);
  const [basePriceDraft, setBasePriceDraft] = useState(
    session.basePrice !== undefined ? String(session.basePrice) : "",
  );
  const [missSalvageDraft, setMissSalvageDraft] = useState(
    session.missSalvage !== undefined ? String(session.missSalvage) : "",
  );
  const [budgetDraft, setBudgetDraft] = useState(
    session.limits.budget !== undefined ? String(session.limits.budget) : "",
  );
  const [manualName, setManualName] = useState("");
  const [manualPrice, setManualPrice] = useState("");
  const [inlinePrices, setInlinePrices] = useState<Record<string, string>>({});
  const [excludePick, setExcludePick] = useState("");
  const [capName, setCapName] = useState("");
  const [capQty, setCapQty] = useState("");
  const [draftExpenses, setDraftExpenses] = useState<ExpenseLine[]>([]);
  const [addExpName, setAddExpName] = useState("");
  const [addExpQty, setAddExpQty] = useState("1");
  const [acceptBase, setAcceptBase] = useState(false);
  const [editingStep, setEditingStep] = useState<string | null>(null);
  const [editLines, setEditLines] = useState<ExpenseLine[]>([]);
  const [editAddName, setEditAddName] = useState("");
  const [localError, setLocalError] = useState("");
  const [sandbox, setSandbox] = useState<{
    busy: boolean;
    item?: ItemState;
    summary?: string;
    error?: string;
  }>({ busy: false });

  const proposal = session.pendingProposal;
  useEffect(() => {
    if (proposal) {
      setDraftExpenses(proposal.proposed.map((e) => ({ ...e })));
      setAcceptBase(false);
      setLocalError("");
    }
  }, [proposal?.operationId]);

  useEffect(() => {
    setBasePriceDraft(
      session.basePrice !== undefined ? String(session.basePrice) : "",
    );
    setMissSalvageDraft(
      session.missSalvage !== undefined ? String(session.missSalvage) : "",
    );
    setBudgetDraft(
      session.limits.budget !== undefined ? String(session.limits.budget) : "",
    );
  }, [session.basePrice, session.missSalvage, session.limits.budget]);

  useEffect(() => {
    setSandbox({ busy: false });
  }, [session.version]);

  async function dispatch(
    act: Parameters<typeof window.lens.craftSession>[0],
    replan = false,
  ) {
    setLocalError("");
    try {
      const next = await window.lens.craftSession(act);
      onSyncSession(next);
      if (replan && next.session.goal.some((g) => g.priority === "required")) {
        const planned = await window.lens.craftSession({ kind: "plan" });
        onSyncSession(planned);
      }
    } catch (e) {
      setLocalError(String(e).replace(/^.*Error: /, ""));
    }
  }

  const activePlan =
    comparison?.byStrategy[session.selectedStrategy] ??
    comparison?.recommended[0];

  const allMissingPrices = useMemo(() => {
    const raw = [
      ...(activePlan?.cost.missingItems ?? []),
      ...(comparison?.all.flatMap((p) => p.cost.missingItems) ?? []),
      ...expenses.historicalMissing,
    ];
    return [...new Set(raw)].slice(0, 8);
  }, [activePlan, comparison, expenses.historicalMissing]);

  const missingBaseOnly = allMissingPrices.filter((m) =>
    m.startsWith("База «"),
  );
  const missingConsumables = allMissingPrices.filter(
    (m) => !m.startsWith("База «"),
  );

  const consumableByName = useMemo(
    () => new Map(consumables.map((c) => [c.name.toLowerCase(), c])),
    [consumables],
  );
  const consumableById = useMemo(
    () => new Map(consumables.map((c) => [c.id, c])),
    [consumables],
  );

  function addExpenseRow(
    targetSetter: React.Dispatch<React.SetStateAction<ExpenseLine[]>>,
    rawName: string,
    qty: number,
  ) {
    const clean = rawName.trim();
    if (!clean) return;
    const found = consumableByName.get(clean.toLowerCase());
    const id = found?.id ?? clean;
    const name = found?.name ?? clean;
    const quote = lookupPrice(priceSheet, id, name);
    targetSetter((prev) => [
      ...prev,
      {
        itemId: id,
        name,
        quantity: Math.max(1, Math.floor(qty || 1)),
        unitPrice: quote.price,
        priceKnown: quote.price !== null,
      },
    ]);
  }

  async function runSandbox(
    actionId: string,
    omens: string[] = [],
    outcomes: string[] = [],
  ) {
    setSandbox({ busy: true });
    try {
      const res = await window.lens.craft({
        kind: "simulate-step",
        item: session.item,
        actionId,
        omens,
        outcomes,
        seed: (Date.now() ^ Math.floor(Math.random() * 1e9)) & 0x7fffffff,
        includeLegacy: session.limits.includeLegacyConsumables,
      });
      if (res.kind === "simulate-step") {
        if (res.ok) {
          setSandbox({ busy: false, item: res.item, summary: res.summary });
        } else {
          setSandbox({ busy: false, error: res.reason });
        }
      }
    } catch (e) {
      setSandbox({
        busy: false,
        error: String(e).replace(/^.*Error: /, ""),
      });
    }
  }

  const commonExclusions = [
    ["Metadata/Items/Currency/CurrencyUpgradeToRare", "Orb of Alchemy"],
    ["Metadata/Items/Currency/CurrencyRerollRare", "Chaos Orb"],
    ["Metadata/Items/Currency/CurrencyRemoveMod", "Orb of Annulment"],
    ["Metadata/Items/Currency/CurrencyModValues", "Divine Orb"],
    ["Metadata/Items/Currency/CurrencyFractureRare", "Fracturing Orb"],
    ["Metadata/Items/Currency/OmenOnChaosLowestLevelMod", "Omen of Whittling"],
  ] as const;

  const capEntries = Object.entries(session.limits.consumableCaps ?? {});

  return (
    <div className="craft-advanced">
      <datalist id="craft-consumables-list">
        {consumables.map((c) => (
          <option key={c.id} value={c.name} />
        ))}
      </datalist>

      {proposal && (
        <section className="panel craft-proposal" data-testid="dashboard-proposal">
          <PanelTitle title="Подтверждение обновления предмета" icon={Check} />
          <div className="craft-body">
            <p>{proposal.diff.summary}</p>
            {proposal.baseMismatch && (
              <label className="row">
                <input
                  type="checkbox"
                  checked={acceptBase}
                  onChange={(e) => setAcceptBase(e.target.checked)}
                />
                Импортирована другая база — подтвердить замену активного предмета
              </label>
            )}
            {draftExpenses.length > 0 ? (
              <div className="craft-expense-grid">
                {draftExpenses.map((line, i) => (
                  <div className="craft-roll" key={line.itemId + i}>
                    <span className="row small">
                      <CurrencyIcon name={line.name} />
                      <span>
                        {line.name}{" "}
                        <small>
                          {line.priceKnown && line.unitPrice !== null
                            ? formatExalted(line.unitPrice, priceSheet) + " / шт."
                            : "цена неизвестна"}
                        </small>
                      </span>
                    </span>
                    <div className="row small">
                      <input
                        type="number"
                        min={0}
                        max={999}
                        aria-label={`Количество: ${line.name}`}
                        value={line.quantity}
                        onChange={(e) =>
                          setDraftExpenses((prev) =>
                            prev.map((x, j) =>
                              j === i
                                ? {
                                    ...x,
                                    quantity: Math.max(
                                      0,
                                      Math.floor(e.target.valueAsNumber || 0),
                                    ),
                                  }
                                : x,
                            ),
                          )
                        }
                      />
                      <button
                        type="button"
                        className="plain"
                        aria-label="Удалить строку расхода"
                        onClick={() =>
                          setDraftExpenses((prev) =>
                            prev.filter((_, j) => j !== i),
                          )
                        }
                      >
                        <X size={15} />
                      </button>
                    </div>
                  </div>
                ))}
              </div>
            ) : (
              <small>
                Расходники не предложены (изменений нет или шаг бесплатный).
                Можно добавить фактически потраченную валюту ниже.
              </small>
            )}

            {/* Add ANY actually spent currency/omen */}
            <div className="row wrap">
              <input
                list="craft-consumables-list"
                placeholder="Добавить фактический расходник (напр. Chaos Orb)…"
                value={addExpName}
                onChange={(e) => setAddExpName(e.target.value)}
                style={{ flex: "1 1 220px" }}
              />
              <input
                type="number"
                min={1}
                max={999}
                value={addExpQty}
                onChange={(e) => setAddExpQty(e.target.value)}
                style={{ width: 72 }}
              />
              <button
                type="button"
                className="btn"
                disabled={!addExpName.trim()}
                onClick={() => {
                  addExpenseRow(
                    setDraftExpenses,
                    addExpName,
                    Number(addExpQty) || 1,
                  );
                  setAddExpName("");
                  setAddExpQty("1");
                }}
              >
                <Plus size={14} /> Добавить
              </button>
            </div>

            <div className="row">
              <button
                className="btn main"
                disabled={proposal.baseMismatch && !acceptBase}
                onClick={() =>
                  void dispatch({
                    kind: "confirm-proposal",
                    operationId: proposal.operationId,
                    expectedVersion: proposal.baseVersion,
                    confirmed: draftExpenses,
                    acceptBaseMismatch: acceptBase,
                  })
                }
              >
                <Check size={16} /> Подтвердить шаг
              </button>
              <button
                className="btn flat"
                onClick={() => void dispatch({ kind: "discard-proposal" })}
              >
                <X size={16} /> Отмена
              </button>
            </div>
          </div>
        </section>
      )}

      {localError && <p role="alert">{localError}</p>}
      {snap.importError && <p role="alert">{snap.importError}</p>}

      <section className="panel">
        <PanelTitle title="Маршруты и стратегии" icon={Waypoints}>
          {baseName && (
            <button
              className="plain"
              title="Открыть поиск аналогичной базы на PoE2 Trade для оценки цены базы и сравнения «купить vs крафтить»"
              onClick={() =>
                window.lens.trade(
                  buildBaseTradeUrl(
                    priceSheet.league || "Standard",
                    baseName,
                    session.item.ilvl,
                  ),
                )
              }
            >
              <ExternalLink size={14} /> База на Trade
            </button>
          )}
          <button
            className="plain gold"
            onClick={() => setShowLimits((v) => !v)}
          >
            <SlidersHorizontal size={15} /> Цены и ограничения
          </button>
          {snap.busy ? (
            <button
              className="btn"
              onClick={() => void dispatch({ kind: "cancel" })}
            >
              <Square size={14} /> Отмена
            </button>
          ) : (
            <button
              className="btn main"
              onClick={() => void dispatch({ kind: "plan" })}
            >
              <Play size={15} /> Рассчитать маршруты
            </button>
          )}
        </PanelTitle>

        <div className="craft-body">
          {showLimits && (
            <div className="craft-limits">
              <div className="craft-limits-grid">
                <label>
                  Цена новой базы (Ex)
                  <input
                    type="number"
                    min={0}
                    step="any"
                    placeholder="Не задана"
                    value={basePriceDraft}
                    onChange={(e) => setBasePriceDraft(e.target.value)}
                    onBlur={() => {
                      const val = basePriceDraft.trim()
                        ? Number(basePriceDraft)
                        : undefined;
                      void dispatch(
                        {
                          kind: "update",
                          patch: {
                            basePrice:
                              val !== undefined &&
                              Number.isFinite(val) &&
                              val >= 0
                                ? val
                                : undefined,
                          },
                        },
                        true,
                      );
                    }}
                  />
                </label>
                <label>
                  Выручка с промаха (Ex, опционально)
                  <input
                    type="number"
                    min={0}
                    step="any"
                    placeholder="0"
                    value={missSalvageDraft}
                    onChange={(e) => setMissSalvageDraft(e.target.value)}
                    onBlur={() => {
                      const val = missSalvageDraft.trim()
                        ? Number(missSalvageDraft)
                        : undefined;
                      void dispatch(
                        {
                          kind: "update",
                          patch: {
                            missSalvage:
                              val !== undefined &&
                              Number.isFinite(val) &&
                              val >= 0
                                ? val
                                : undefined,
                          },
                        },
                        true,
                      );
                    }}
                  />
                </label>
                <label>
                  Режим бюджета (Ex, опционально)
                  <input
                    type="number"
                    min={1}
                    step="any"
                    placeholder="Без лимита бюджета"
                    value={budgetDraft}
                    onChange={(e) => setBudgetDraft(e.target.value)}
                    onBlur={() => {
                      const val = budgetDraft.trim()
                        ? Number(budgetDraft)
                        : undefined;
                      void dispatch(
                        {
                          kind: "update",
                          patch: {
                            limits: {
                              ...session.limits,
                              budget:
                                val !== undefined &&
                                Number.isFinite(val) &&
                                val > 0
                                  ? val
                                  : undefined,
                            },
                          },
                        },
                        true,
                      );
                    }}
                  />
                </label>
              </div>

              <div className="craft-exclusions">
                <label className="row small">
                  <input
                    type="checkbox"
                    checked={session.limits.allowRestart}
                    onChange={(e) =>
                      void dispatch(
                        {
                          kind: "update",
                          patch: {
                            limits: {
                              ...session.limits,
                              allowRestart: e.target.checked,
                            },
                          },
                        },
                        true,
                      )
                    }
                  />
                  Разрешить перезапуск на новой базе (если выключено — невоспроизводимая заготовка)
                </label>
                <label className="row small">
                  <input
                    type="checkbox"
                    checked={session.limits.allowIntervalWeights ?? true}
                    onChange={(e) =>
                      void dispatch(
                        {
                          kind: "update",
                          patch: {
                            limits: {
                              ...session.limits,
                              allowIntervalWeights: e.target.checked,
                            },
                          },
                        },
                        true,
                      )
                    }
                  />
                  Интервальная оценка весов для баз с пробелами PoE2DB (луки, кольца, амулеты, жезлы)
                </label>
                <label className="row small">
                  <input
                    type="checkbox"
                    checked={!!session.limits.includeLegacyConsumables}
                    onChange={(e) =>
                      void dispatch(
                        {
                          kind: "update",
                          patch: {
                            limits: {
                              ...session.limits,
                              includeLegacyConsumables: e.target.checked,
                            },
                          },
                        },
                        true,
                      )
                    }
                  />
                  Разрешить устаревшие/Standard омены (Greater Annulment, Coronation, Alchemy и др.)
                </label>

                <small>Исключить расходники из маршрутов:</small>
                <div className="row wrap">
                  {commonExclusions.map(([id, label]) => {
                    const excluded =
                      session.limits.excludedConsumables.includes(id);
                    return (
                      <label key={id} className="row small">
                        <input
                          type="checkbox"
                          checked={excluded}
                          onChange={(e) => {
                            const next = e.target.checked
                              ? [...session.limits.excludedConsumables, id]
                              : session.limits.excludedConsumables.filter(
                                  (x) => x !== id,
                                );
                            void dispatch(
                              {
                                kind: "update",
                                patch: {
                                  limits: {
                                    ...session.limits,
                                    excludedConsumables: next,
                                  },
                                },
                              },
                              true,
                            );
                          }}
                        />
                        {label}
                      </label>
                    );
                  })}
                </div>

                {/* Arbitrary consumable exclusion picker */}
                <div className="row wrap">
                  <input
                    list="craft-consumables-list"
                    placeholder="Исключить любой омен/сферу/сущность…"
                    value={excludePick}
                    onChange={(e) => setExcludePick(e.target.value)}
                    style={{ flex: "1 1 200px" }}
                  />
                  <button
                    type="button"
                    className="btn"
                    disabled={!excludePick.trim()}
                    onClick={() => {
                      const found = consumableByName.get(
                        excludePick.trim().toLowerCase(),
                      );
                      const id = found?.id ?? excludePick.trim();
                      if (
                        !session.limits.excludedConsumables.includes(id)
                      ) {
                        void dispatch(
                          {
                            kind: "update",
                            patch: {
                              limits: {
                                ...session.limits,
                                excludedConsumables: [
                                  ...session.limits.excludedConsumables,
                                  id,
                                ],
                              },
                            },
                          },
                          true,
                        );
                      }
                      setExcludePick("");
                    }}
                  >
                    Исключить
                  </button>
                </div>
                {session.limits.excludedConsumables.some(
                  (id) => !commonExclusions.some(([cid]) => cid === id),
                ) && (
                  <div className="craft-picked-chips">
                    {session.limits.excludedConsumables
                      .filter(
                        (id) => !commonExclusions.some(([cid]) => cid === id),
                      )
                      .map((id) => (
                        <button
                          type="button"
                          key={id}
                          className="craft-chip"
                          onClick={() =>
                            void dispatch(
                              {
                                kind: "update",
                                patch: {
                                  limits: {
                                    ...session.limits,
                                    excludedConsumables:
                                      session.limits.excludedConsumables.filter(
                                        (x) => x !== id,
                                      ),
                                  },
                                },
                              },
                              true,
                            )
                          }
                        >
                          {consumableById.get(id)?.name ?? id} <X size={13} />
                        </button>
                      ))}
                  </div>
                )}

                {/* Consumable Stock Caps (stash limits) */}
                <small>Лимиты запаса валюты в стеше (опционально):</small>
                <div className="row wrap">
                  <input
                    list="craft-consumables-list"
                    placeholder="Расходник (напр. Perfect Exalted Orb)"
                    value={capName}
                    onChange={(e) => setCapName(e.target.value)}
                    style={{ flex: "1 1 200px" }}
                  />
                  <input
                    type="number"
                    min={0}
                    max={999}
                    placeholder="Шт."
                    value={capQty}
                    onChange={(e) => setCapQty(e.target.value)}
                    style={{ width: 80 }}
                  />
                  <button
                    type="button"
                    className="btn"
                    disabled={!capName.trim() || capQty === ""}
                    onClick={() => {
                      const found = consumableByName.get(
                        capName.trim().toLowerCase(),
                      );
                      const id = found?.id ?? capName.trim();
                      const qty = Math.max(0, Math.floor(Number(capQty) || 0));
                      void dispatch(
                        {
                          kind: "update",
                          patch: {
                            limits: {
                              ...session.limits,
                              consumableCaps: {
                                ...session.limits.consumableCaps,
                                [id]: qty,
                              },
                            },
                          },
                        },
                        true,
                      );
                      setCapName("");
                      setCapQty("");
                    }}
                  >
                    Задать лимит
                  </button>
                </div>
                {capEntries.length > 0 && (
                  <div className="craft-picked-chips">
                    {capEntries.map(([id, qty]) => (
                      <button
                        type="button"
                        key={id}
                        className="craft-chip"
                        onClick={() => {
                          const next = { ...session.limits.consumableCaps };
                          delete next[id];
                          void dispatch(
                            {
                              kind: "update",
                              patch: {
                                limits: {
                                  ...session.limits,
                                  consumableCaps: next,
                                },
                              },
                            },
                            true,
                          );
                        }}
                      >
                        {consumableById.get(id)?.name ?? id}: ≤{qty}{" "}
                        <X size={13} />
                      </button>
                    ))}
                  </div>
                )}
              </div>

              <div className="craft-manual-price">
                <small>
                  Ручная цена расходника (Ex · лига{" "}
                  {priceSheet.league || "локально без Trade"}):
                </small>
                <div className="row">
                  <input
                    list="craft-consumables-list"
                    placeholder="Название расходника (напр. Chaos Orb)"
                    value={manualName}
                    onChange={(e) => setManualName(e.target.value)}
                  />
                  <input
                    type="number"
                    min={0}
                    step="any"
                    placeholder="Ex"
                    style={{ width: 95 }}
                    value={manualPrice}
                    onChange={(e) => setManualPrice(e.target.value)}
                  />
                  <button
                    className="btn"
                    disabled={!manualName.trim() || !manualPrice.trim()}
                    onClick={() => {
                      const v = Number(manualPrice);
                      if (!Number.isFinite(v) || v < 0) return;
                      void dispatch(
                        {
                          kind: "update",
                          patch: {
                            manualPrices: {
                              ...session.manualPrices,
                              [manualName.trim()]: v,
                            },
                          },
                        },
                        true,
                      );
                      setManualName("");
                      setManualPrice("");
                    }}
                  >
                    Сохранить
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Inline quick-fix bar for missing basePrice or missing consumable quotes! */}
          {plan &&
            plan.status !== "met" &&
            (missingBaseOnly.length > 0 || missingConsumables.length > 0) && (
              <div className="craft-inline-missing">
                <small className="gold">
                  Укажите недостающие цены (Ex), чтобы активировать стратегию
                  «Экономная» и точный расчёт стоимости:
                </small>
                <div className="row wrap">
                  {missingBaseOnly.length > 0 && session.limits.allowRestart && (
                    <div className="row small craft-inline-quote">
                      <span>{missingBaseOnly[0]}</span>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        placeholder="Ex"
                        style={{ width: 78, height: 30 }}
                        value={basePriceDraft}
                        onChange={(e) => setBasePriceDraft(e.target.value)}
                      />
                      <button
                        type="button"
                        className="btn"
                        disabled={!basePriceDraft.trim()}
                        onClick={() => {
                          const v = Number(basePriceDraft);
                          if (!Number.isFinite(v) || v < 0) return;
                          void dispatch(
                            { kind: "update", patch: { basePrice: v } },
                            true,
                          );
                        }}
                      >
                        OK
                      </button>
                    </div>
                  )}
                  {missingConsumables.slice(0, 4).map((name) => (
                    <div className="row small craft-inline-quote" key={name}>
                      <span>{name}</span>
                      <input
                        type="number"
                        min={0}
                        step="any"
                        placeholder="Ex"
                        style={{ width: 78, height: 30 }}
                        value={inlinePrices[name] ?? ""}
                        onChange={(e) =>
                          setInlinePrices((prev) => ({
                            ...prev,
                            [name]: e.target.value,
                          }))
                        }
                      />
                      <button
                        type="button"
                        className="btn"
                        disabled={!inlinePrices[name]?.trim()}
                        onClick={() => {
                          const v = Number(inlinePrices[name]);
                          if (!Number.isFinite(v) || v < 0) return;
                          void dispatch(
                            {
                              kind: "update",
                              patch: {
                                manualPrices: {
                                  ...session.manualPrices,
                                  [name]: v,
                                },
                              },
                            },
                            true,
                          );
                          setInlinePrices((prev) => {
                            const next = { ...prev };
                            delete next[name];
                            return next;
                          });
                        }}
                      >
                        OK
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}

          {snap.busy && (
            <div className="craft-progress" aria-live="polite">
              Рассчитываем вероятности и маршруты…
              {snap.progress && snap.progress.total > 0
                ? ` (${snap.progress.stage}: ${snap.progress.done}/${snap.progress.total})`
                : ""}
            </div>
          )}

          {snap.error && (
            <div role="alert" className="row">
              <span>{snap.error}</span>
              <button
                className="btn"
                onClick={() => void dispatch({ kind: "plan" })}
              >
                <RotateCcw size={14} /> Повторить
              </button>
            </div>
          )}

          {!plan && !snap.busy && (
            <p className="muted">
              Задайте обязательную цель и нажмите «Рассчитать маршруты», чтобы
              сравнить экономную, вероятную, безопасную и сбалансированную
              стратегии.
            </p>
          )}

          {plan && (
            <>
              <div className="row wrap">
                <strong>
                  {plan.status === "met"
                    ? "Цель достигнута — можно остановиться"
                    : plan.status === "blocked"
                      ? "Цель недостижима из текущего состояния"
                      : plan.status === "unknown"
                        ? "Не хватает данных для расчёта"
                        : plan.status === "partial"
                          ? "Показан лучший из найденных маршрутов (лимит поиска)"
                          : "Сравнение стратегий"}
                </strong>
                <small className="right">
                  Состояний: {plan.searchStats.exploredStates} ·{" "}
                  {plan.searchStats.elapsedMs} мс · движок v
                  {plan.searchStats.engineVersion} · патч{" "}
                  {plan.searchStats.catalogPatch}
                </small>
              </div>
              <p className="muted">{plan.reason}</p>

              {plan.status === "blocked" && (
                <button
                  className="btn"
                  onClick={() =>
                    void dispatch({
                      kind: "reset",
                      keepGoal: true,
                      keepHistory: true,
                    })
                  }
                >
                  Начать заново на чистой базе (сохранить цель и историю)
                </button>
              )}

              {/* Dedicated Reveal Decision Card (3 shown options at Well of Souls) */}
              {plan.revealDecision && (
                <div className="craft-reveal-card">
                  <div className="row wrap">
                    <strong>
                      <Sparkles size={15} /> Сравнение 3 вариантов раскрытия (
                      {plan.revealDecision.side === "prefix"
                        ? "Префикс"
                        : "Суффикс"}
                      )
                    </strong>
                    {plan.revealDecision.recommendReroll && (
                      <span className="craft-badge">
                        Рекомендуется переброс (Echoes)
                      </span>
                    )}
                  </div>
                  {plan.revealDecision.rerollNote && (
                    <small className="muted">
                      {plan.revealDecision.rerollNote}
                    </small>
                  )}
                  <div className="craft-reveal-grid">
                    {plan.revealDecision.choices.map((ch) => (
                      <div
                        key={ch.modId}
                        className={
                          "craft-reveal-opt" +
                          (ch.status === "met"
                            ? " met"
                            : ch.status === "blocked" || !ch.preservesProtected
                              ? " blocked"
                              : "")
                        }
                      >
                        <div className="row">
                          <strong className="grow">{ch.label}</strong>
                          <span
                            className={
                              ch.status === "met"
                                ? "pos"
                                : ch.status === "blocked"
                                  ? "neg"
                                  : "gold"
                            }
                          >
                            {ch.status === "met"
                              ? "✓ Цель"
                              : ch.status === "blocked"
                                ? "✗ Тупик"
                                : `${ch.hits}/${ch.need}`}
                          </span>
                        </div>
                        <small>{ch.reason}</small>
                        {ch.removalCost && ch.status !== "met" && (
                          <small className="muted">
                            Снятие ({ch.removalCost.label}):{" "}
                            {ch.removalCost.cost.complete
                              ? formatExalted(
                                  ch.removalCost.cost.knownCost,
                                  priceSheet,
                                )
                              : "нет цены"}
                          </small>
                        )}
                        {ch.blockedWeight > 0 && ch.status !== "met" && (
                          <small className="muted">
                            Блокируемый вес семейства: {ch.blockedWeight}
                          </small>
                        )}
                        {ch.status !== "blocked" && ch.preservesProtected && (
                          <button
                            type="button"
                            className="btn"
                            onClick={() =>
                              void runSandbox("choose", [], [ch.modId])
                            }
                          >
                            Примерить выбор
                          </button>
                        )}
                      </div>
                    ))}
                  </div>
                </div>
              )}

              {comparison && comparison.recommended.length > 0 && (
                <>
                  <div className="craft-strategies" role="tablist">
                    {(
                      ["balanced", "economical", "max_chance", "safe"] as StrategyId[]
                    ).map((id) => {
                      const p = comparison.byStrategy[id];
                      const active = session.selectedStrategy === id;
                      return (
                        <button
                          key={id}
                          role="tab"
                          aria-selected={active}
                          disabled={!p}
                          className={
                            "craft-strat-btn" + (active ? " active" : "")
                          }
                          onClick={() =>
                            void dispatch({
                              kind: "update",
                              patch: { selectedStrategy: id },
                            })
                          }
                        >
                          <strong>{strategyMeta[id].label}</strong>
                          {p ? (
                            <small>
                              Шанс {pct(p.attemptSuccess)} · Риск{" "}
                              {pct(p.risk.total)} ·{" "}
                              {p.cost.complete && p.cost.expectedTotalCost !== null
                                ? formatExalted(
                                    p.cost.expectedTotalCost,
                                    priceSheet,
                                  )
                                : "неполная цена"}
                            </small>
                          ) : (
                            <small>Укажите цены выше</small>
                          )}
                        </button>
                      );
                    })}
                  </div>

                  {comparison.notes.map((note, idx) => (
                    <small key={idx} className="neg">
                      {note}
                    </small>
                  ))}

                  {activePlan && (
                    <div className="craft-plan-detail">
                      <div className="row wrap">
                        <div className="row small">
                          {activePlan.nextStep.actionId && (
                            <CurrencyIcon
                              name={
                                consumableById.get(activePlan.nextStep.actionId)
                                  ?.name ?? activePlan.nextStep.name
                              }
                            />
                          )}
                          <h3>{activePlan.nextStep.name}</h3>
                        </div>
                        <span className="craft-badges">
                          {activePlan.strategyLabels.map((lbl) => (
                            <span key={lbl} className="craft-badge">
                              {lbl}
                            </span>
                          ))}
                          <span className="craft-badge dim">
                            {activePlan.accuracyLabel}
                          </span>
                        </span>
                      </div>

                      <div className="row wrap">
                        <p className="grow" style={{ margin: 0 }}>
                          {activePlan.nextStep.expectedEffect}
                        </p>
                        {activePlan.nextStep.kind === "action" &&
                          activePlan.nextStep.actionId && (
                            <button
                              type="button"
                              className="btn"
                              disabled={sandbox.busy}
                              title="Смоделировать один случайный исход этого шага без записи в историю"
                              onClick={() =>
                                void runSandbox(
                                  activePlan.nextStep.actionId!,
                                  activePlan.nextStep.omens,
                                  activePlan.nextStep.outcomes ?? [],
                                )
                              }
                            >
                              <Dices size={15} />{" "}
                              {sandbox.busy
                                ? "Симуляция…"
                                : "Симулировать шаг"}
                            </button>
                          )}
                      </div>

                      {/* Interactive Step Sandbox Result */}
                      {(sandbox.summary || sandbox.error) && (
                        <div className="craft-sandbox">
                          <div className="row wrap">
                            <strong>Песочница (пробный бросок):</strong>
                            <span className={sandbox.error ? "neg" : "gold"}>
                              {sandbox.error || sandbox.summary}
                            </span>
                          </div>
                          {sandbox.item && (
                            <div className="row wrap">
                              <button
                                type="button"
                                className="btn main"
                                onClick={() => {
                                  const simItem = sandbox.item!;
                                  setSandbox({ busy: false });
                                  void dispatch(
                                    { kind: "update", patch: { item: simItem } },
                                    true,
                                  );
                                }}
                              >
                                Применить к черновику (без истории)
                              </button>
                              {activePlan.nextStep.actionId && (
                                <button
                                  type="button"
                                  className="btn"
                                  onClick={() =>
                                    void runSandbox(
                                      activePlan.nextStep.actionId!,
                                      activePlan.nextStep.omens,
                                      activePlan.nextStep.outcomes ?? [],
                                    )
                                  }
                                >
                                  Бросить ещё раз
                                </button>
                              )}
                              <button
                                type="button"
                                className="btn flat"
                                onClick={() => setSandbox({ busy: false })}
                              >
                                Закрыть
                              </button>
                            </div>
                          )}
                        </div>
                      )}

                      <dl className="craft-kpis">
                        <div>
                          <dt>Шанс за попытку</dt>
                          <dd>
                            {activePlan.successes === 0 &&
                            activePlan.source === "simulation"
                              ? formatZeroSuccesses(
                                  activePlan.completed,
                                  activePlan.ci,
                                )
                              : activePlan.ci.low !== activePlan.ci.high
                                ? `${pct(activePlan.attemptSuccess)} (${pct(activePlan.ci.low)}–${pct(activePlan.ci.high)})`
                                : pct(activePlan.attemptSuccess)}
                          </dd>
                        </div>
                        <div>
                          <dt>Шанс первого шага</dt>
                          <dd>{pct(activePlan.nextStep.stepChance)}</dd>
                        </div>
                        <div>
                          <dt>Риск потери / тупика</dt>
                          <dd>
                            {pct(activePlan.risk.total)} (условия{" "}
                            {pct(activePlan.risk.loseCondition)} · тупик{" "}
                            {pct(activePlan.risk.brick)})
                          </dd>
                        </div>
                        <div>
                          <dt>Цена шага / попытки</dt>
                          <dd>
                            {formatExalted(activePlan.cost.stepCost, priceSheet)}{" "}
                            /{" "}
                            {formatExalted(
                              activePlan.cost.attemptCost,
                              priceSheet,
                            )}
                          </dd>
                        </div>
                        <div>
                          <dt>Ожидаемая стоимость до цели</dt>
                          <dd>
                            {activePlan.cost.expectedTotalCost !== null
                              ? formatExalted(
                                  activePlan.cost.expectedTotalCost,
                                  priceSheet,
                                ) +
                                (activePlan.cost.complete ? "" : " (частично)")
                              : "—"}
                          </dd>
                        </div>
                        <div>
                          <dt>Источник оценки</dt>
                          <dd>{sourceLabel(activePlan.source)}</dd>
                        </div>
                      </dl>

                      {/* Concrete Per-Affix Victim Risk Breakdown */}
                      {activePlan.nextStep.victims &&
                        activePlan.nextStep.victims.length > 0 && (
                          <div className="craft-victims">
                            <strong>
                              Какие свойства под риском на этом шаге:
                            </strong>
                            {activePlan.nextStep.victims.map((v) => {
                              const badge = victimBadge(v.verdict);
                              return (
                                <div key={v.modId} className="craft-victim-row">
                                  <span className="grow">
                                    {v.label}{" "}
                                    <small>
                                      ({v.side === "prefix" ? "П" : "С"})
                                    </small>
                                  </span>
                                  <span className={badge.cls}>
                                    {badge.text}
                                  </span>
                                  <strong>{pct(v.chance)}</strong>
                                </div>
                              );
                            })}
                          </div>
                        )}

                      {/* Multi-step Roadmap Timeline */}
                      {activePlan.stepsPreview &&
                        activePlan.stepsPreview.length > 1 && (
                          <div className="craft-timeline">
                            <strong>Основная траектория шагов</strong>
                            <ol>
                              {activePlan.stepsPreview.map((st, idx) => (
                                <li key={idx}>
                                  <div className="row wrap">
                                    <strong>{st.step}</strong>
                                    {st.cost !== undefined && (
                                      <small className="gold right">
                                        {formatExalted(st.cost, priceSheet)}
                                      </small>
                                    )}
                                  </div>
                                  <small>{st.detail}</small>
                                </li>
                              ))}
                            </ol>
                          </div>
                        )}

                      {activePlan.cost.budget && (
                        <p className="muted">
                          В бюджете{" "}
                          {formatExalted(
                            activePlan.cost.budget.budget,
                            priceSheet,
                          )}
                          :{" "}
                          <strong>
                            {pct(activePlan.cost.budget.budgetSuccess)}
                          </strong>{" "}
                          ({activePlan.cost.budget.attempts} попыток · риск
                          исчерпания{" "}
                          {pct(activePlan.cost.budget.exhaustionChance)})
                        </p>
                      )}

                      {activePlan.unfinishedBounds && (
                        <small className="neg">
                          Завершено: {activePlan.completed} · Обрезано по
                          глубине: {activePlan.unfinished}
                          {(activePlan.unknownRuns ?? 0) > 0
                            ? ` · Неизвестный исход: ${activePlan.unknownRuns}`
                            : ""}{" "}
                          из {activePlan.runs}. Успех за горизонт:{" "}
                          {pct(
                            activePlan.horizonSuccess ??
                              activePlan.attemptSuccess,
                          )}{" "}
                          · границы с учётом незавершённых:{" "}
                          {pct(activePlan.unfinishedBounds.low)}–
                          {pct(activePlan.unfinishedBounds.high)}.
                        </small>
                      )}

                      {activePlan.deltas.length > 0 && (
                        <div className="craft-deltas">
                          <small>Отличия от ближайших стратегий:</small>
                          {activePlan.deltas.slice(0, 3).map((d, i) => (
                            <small key={i}>
                              vs {d.vs}: шанс{" "}
                              {d.successDiff >= 0 ? "+" : ""}
                              {pct(d.successDiff)} · риск{" "}
                              {d.riskDiff >= 0 ? "+" : ""}
                              {pct(d.riskDiff)}
                              {d.costDiff !== null
                                ? ` · цена ${d.costDiff >= 0 ? "+" : ""}${formatExalted(d.costDiff, priceSheet)}`
                                : ""}
                            </small>
                          ))}
                        </div>
                      )}

                      <div className="craft-branches">
                        <strong>Развилки после шага</strong>
                        {activePlan.branches.map((br, i) => (
                          <div key={i} className="craft-branch-row">
                            <div>
                              <strong>{br.condition}</strong> (
                              {pct(br.probability)})
                              <small>{br.expectedEffect}</small>
                              {br.riskNote && (
                                <small className="neg">{br.riskNote}</small>
                              )}
                            </div>
                            <span className="gold">{br.nextAction}</span>
                          </div>
                        ))}
                      </div>

                      <small>
                        <strong>Остановка:</strong> {activePlan.stopCondition}
                        <br />
                        <strong>При отклонении:</strong>{" "}
                        {activePlan.deviationAdvice}
                      </small>

                      {activePlan.limitations.map((lim, i) => (
                        <small key={i} className="neg">
                          <ShieldAlert size={13} /> {lim}
                        </small>
                      ))}
                    </div>
                  )}
                </>
              )}

              {/* Structured Desecration Guidance (without inventing reveal weights) */}
              {plan.desecrationGuide && (
                <details className="craft-gaps">
                  <summary>
                    Альтернатива: Десекрация ({plan.desecrationGuide.boneName}) —
                    структурный план без вымышленных весов
                  </summary>
                  <div className="craft-desecration-guide">
                    <p>
                      <strong>Кость:</strong> {plan.desecrationGuide.boneName}
                    </p>
                    {plan.desecrationGuide.directionOmen && (
                      <p>
                        <strong>Направление:</strong>{" "}
                        {plan.desecrationGuide.directionOmen.needed
                          ? `Нужен ${plan.desecrationGuide.directionOmen.name}`
                          : `${plan.desecrationGuide.directionOmen.name} не требуется`}{" "}
                        — {plan.desecrationGuide.directionOmen.reason}
                      </p>
                    )}
                    {plan.desecrationGuide.lichOmen && (
                      <p>
                        <strong>Омен лича ({plan.desecrationGuide.lichOmen.faction}):</strong>{" "}
                        {plan.desecrationGuide.lichOmen.name}
                      </p>
                    )}
                    <p>{plan.desecrationGuide.echoesNote}</p>
                    {plan.desecrationGuide.removalCost && (
                      <p>
                        <strong>Снятие промаха ({plan.desecrationGuide.removalCost.label}):</strong>{" "}
                        {plan.desecrationGuide.removalCost.cost.complete
                          ? formatExalted(
                              plan.desecrationGuide.removalCost.cost.knownCost,
                              priceSheet,
                            )
                          : "неполные цены (" +
                            plan.desecrationGuide.removalCost.cost.missingItems.join(
                              ", ",
                            ) +
                            ")"}
                      </p>
                    )}
                    {plan.desecrationGuide.warning && (
                      <p className="neg">{plan.desecrationGuide.warning}</p>
                    )}
                  </div>
                </details>
              )}

              {plan.unmodelledActions.length > 0 && (
                <details className="craft-gaps">
                  <summary>
                    Неподтверждённые вероятности (
                    {plan.unmodelledActions.length})
                  </summary>
                  <ul>
                    {plan.unmodelledActions.slice(0, 12).map((u) => (
                      <li key={u.id}>
                        <strong>{u.name}</strong> — {u.reason}
                      </li>
                    ))}
                  </ul>
                </details>
              )}
            </>
          )}
        </div>
      </section>

      <section className="panel">
        <PanelTitle title="История и подтверждённые расходы" icon={History}>
          <span className="muted">
            <Coins size={14} /> Зафиксировано:{" "}
            <strong>
              {formatExalted(expenses.historicalKnown, priceSheet)}
            </strong>
          </span>
          {session.steps.length > 0 && (
            <>
              <button
                className="plain gold row small"
                title="Откатить последний подтверждённый шаг и вернуть предыдущее состояние предмета"
                onClick={() => void dispatch({ kind: "undo-step" })}
              >
                <Undo2 size={14} /> Отменить шаг
              </button>
              <button
                className="plain"
                onClick={() =>
                  void dispatch({
                    kind: "reset",
                    keepGoal: true,
                    keepHistory: false,
                  })
                }
              >
                Очистить историю
              </button>
            </>
          )}
        </PanelTitle>
        <div className="craft-body">
          {expenses.stepsCount === 0 ? (
            <p className="muted">
              После ручного применения расходника обновите предмет (горячей
              клавишей или через «Импорт предмета») и подтвердите затраты.
            </p>
          ) : (
            <>
              <div className="row wrap">
                <small>
                  Шагов: {expenses.stepsCount} · Переоценка по текущим курсам (
                  {priceSheet.league || "локально"}):{" "}
                  <strong>
                    {formatExalted(expenses.currentKnown, priceSheet)}
                  </strong>
                </small>
                {expenses.quantities.length > 0 && (
                  <small>
                    Расходники:{" "}
                    {expenses.quantities
                      .map((q) => `${q.name} ×${q.quantity}`)
                      .join(", ")}
                  </small>
                )}
              </div>
              {expenses.historicalMissing.length > 0 && (
                <small className="neg">
                  Без цены на момент подтверждения:{" "}
                  {expenses.historicalMissing.join(", ")}
                </small>
              )}
              <div className="craft-history-list">
                {[...session.steps].reverse().map((st) => {
                  const isEditing = editingStep === st.operationId;
                  return (
                    <div key={st.operationId} className="craft-history-row">
                      <div className="row">
                        <strong>
                          #{st.seq} · {st.actionLabel}
                        </strong>
                        <small className="right">
                          {st.league || "—"} ·{" "}
                          {new Date(st.createdAt * 1000).toLocaleTimeString(
                            "ru-RU",
                            { hour: "2-digit", minute: "2-digit" },
                          )}
                        </small>
                      </div>
                      {isEditing ? (
                        <div className="craft-expense-grid">
                          {editLines.map((line, i) => (
                            <label key={line.itemId + i} className="craft-roll">
                              <span>{line.name}</span>
                              <input
                                type="number"
                                min={0}
                                max={999}
                                value={line.quantity}
                                onChange={(e) =>
                                  setEditLines((prev) =>
                                    prev.map((x, j) =>
                                      j === i
                                        ? {
                                            ...x,
                                            quantity: Math.max(
                                              0,
                                              Math.floor(
                                                e.target.valueAsNumber || 0,
                                              ),
                                            ),
                                          }
                                        : x,
                                    ),
                                  )
                                }
                              />
                            </label>
                          ))}
                          <div className="row wrap">
                            <input
                              list="craft-consumables-list"
                              placeholder="Добавить расходник…"
                              value={editAddName}
                              onChange={(e) => setEditAddName(e.target.value)}
                              style={{ flex: "1 1 180px" }}
                            />
                            <button
                              type="button"
                              className="btn"
                              disabled={!editAddName.trim()}
                              onClick={() => {
                                addExpenseRow(setEditLines, editAddName, 1);
                                setEditAddName("");
                              }}
                            >
                              <Plus size={14} /> Добавить
                            </button>
                          </div>
                          <div className="row">
                            <button
                              className="btn main"
                              onClick={() => {
                                void dispatch({
                                  kind: "edit-step",
                                  operationId: st.operationId,
                                  confirmed: editLines,
                                });
                                setEditingStep(null);
                              }}
                            >
                              Сохранить
                            </button>
                            <button
                              className="btn flat"
                              onClick={() => setEditingStep(null)}
                            >
                              Отмена
                            </button>
                          </div>
                        </div>
                      ) : (
                        <div className="row">
                          <small className="grow">
                            Подтверждено:{" "}
                            {st.confirmed.length
                              ? st.confirmed
                                  .map((c) => `${c.name} ×${c.quantity}`)
                                  .join(", ")
                              : "0 расходников"}
                            {st.forecast
                              ? ` · прогноз шага ${pct(st.forecast.stepChance)}`
                              : ""}
                          </small>
                          <button
                            className="plain gold"
                            onClick={() => {
                              setEditingStep(st.operationId);
                              setEditLines(st.confirmed.map((c) => ({ ...c })));
                            }}
                          >
                            Изменить
                          </button>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            </>
          )}
        </div>
      </section>
    </div>
  );
}
