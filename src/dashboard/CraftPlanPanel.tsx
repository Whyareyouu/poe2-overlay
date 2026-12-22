import { useEffect, useState } from "react";
import {
  Check,
  Coins,
  History,
  Play,
  RotateCcw,
  ShieldAlert,
  SlidersHorizontal,
  Square,
  Waypoints,
  X,
} from "lucide-react";
import type { CraftSessionSnapshot } from "../model";
import { formatExalted } from "../craft/pricing.mts";
import { formatZeroSuccesses } from "../craft/odds.mts";
import { strategyMeta, type StrategyId } from "../craft/strategies.mts";
import type { ExpenseLine } from "../craft/session.mts";
import { PanelTitle } from "./shared";

function pct(v: number) {
  return (v * 100).toFixed(v < 0.1 && v > 0 ? 1 : 0) + "%";
}

function sourceLabel(source: string) {
  switch (source) {
    case "guaranteed":
      return "Гарантированный исход";
    case "community_weights":
      return "Веса PoE2DB (точный расчёт)";
    case "simulation":
      return "Монте-Карло (независимая проверка)";
    default:
      return "Пробел в данных";
  }
}

export function CraftPlanPanel({
  snap,
  onSyncSession,
}: {
  snap: CraftSessionSnapshot;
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
  const [draftExpenses, setDraftExpenses] = useState<ExpenseLine[]>([]);
  const [acceptBase, setAcceptBase] = useState(false);
  const [editingStep, setEditingStep] = useState<string | null>(null);
  const [editLines, setEditLines] = useState<ExpenseLine[]>([]);
  const [localError, setLocalError] = useState("");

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

  async function dispatch(
    act: Parameters<typeof window.lens.craftSession>[0],
  ) {
    setLocalError("");
    try {
      const next = await window.lens.craftSession(act);
      onSyncSession(next);
    } catch (e) {
      setLocalError(String(e).replace(/^.*Error: /, ""));
    }
  }

  const activePlan =
    comparison?.byStrategy[session.selectedStrategy] ??
    comparison?.recommended[0];

  const allMissingPrices = [
    ...new Set([
      ...(activePlan?.cost.missingItems ?? []),
      ...expenses.historicalMissing,
    ]),
  ];

  const commonExclusions = [
    ["Metadata/Items/Currency/CurrencyUpgradeToRare", "Orb of Alchemy"],
    ["Metadata/Items/Currency/CurrencyRerollRare", "Chaos Orb"],
    ["Metadata/Items/Currency/CurrencyRemoveMod", "Orb of Annulment"],
    ["Metadata/Items/Currency/CurrencyModValues", "Divine Orb"],
    ["Metadata/Items/Currency/CurrencyFractureRare", "Fracturing Orb"],
  ] as const;

  return (
    <div className="craft-advanced">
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
                  <label className="craft-roll" key={line.itemId + i}>
                    <span>
                      {line.name}{" "}
                      <small>
                        {line.priceKnown && line.unitPrice !== null
                          ? formatExalted(line.unitPrice, priceSheet) + " / шт."
                          : "цена неизвестна"}
                      </small>
                    </span>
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
                  </label>
                ))}
              </div>
            ) : (
              <small>
                Расходники не предложены (изменений нет или шаг бесплатный).
              </small>
            )}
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
                      void dispatch({
                        kind: "update",
                        patch: {
                          basePrice:
                            val !== undefined && Number.isFinite(val) && val >= 0
                              ? val
                              : undefined,
                        },
                      });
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
                      void dispatch({
                        kind: "update",
                        patch: {
                          missSalvage:
                            val !== undefined && Number.isFinite(val) && val >= 0
                              ? val
                              : undefined,
                        },
                      });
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
                      void dispatch({
                        kind: "update",
                        patch: {
                          limits: {
                            ...session.limits,
                            budget:
                              val !== undefined && Number.isFinite(val) && val > 0
                                ? val
                                : undefined,
                          },
                        },
                      });
                    }}
                  />
                </label>
              </div>
              <div className="craft-exclusions">
                <label className="row small">
                  <input
                    type="checkbox"
                    checked={!!session.limits.includeLegacyConsumables}
                    onChange={(e) =>
                      void dispatch({
                        kind: "update",
                        patch: {
                          limits: {
                            ...session.limits,
                            includeLegacyConsumables: e.target.checked,
                          },
                        },
                      })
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
                            void dispatch({
                              kind: "update",
                              patch: {
                                limits: {
                                  ...session.limits,
                                  excludedConsumables: next,
                                },
                              },
                            });
                          }}
                        />
                        {label}
                      </label>
                    );
                  })}
                </div>
              </div>
              <div className="craft-manual-price">
                <small>
                  Ручная цена расходника (Ex · лига{" "}
                  {priceSheet.league || "локально без Trade"}):
                </small>
                <div className="row">
                  <input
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
                      void dispatch({
                        kind: "update",
                        patch: {
                          manualPrices: {
                            ...session.manualPrices,
                            [manualName.trim()]: v,
                          },
                        },
                      });
                      setManualName("");
                      setManualPrice("");
                    }}
                  >
                    Сохранить
                  </button>
                </div>
                {allMissingPrices.length > 0 && (
                  <small className="neg">
                    Не хватает котировок: {allMissingPrices.join(", ")}
                  </small>
                )}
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
                  {plan.searchStats.elapsedMs} мс · патч{" "}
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
                            <small>Нет подтверждённой цены</small>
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
                        <h3>{activePlan.nextStep.name}</h3>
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
                      <p>{activePlan.nextStep.expectedEffect}</p>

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
                              : `${pct(activePlan.attemptSuccess)} (95%: ${pct(activePlan.ci.low)}–${pct(activePlan.ci.high)})`}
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
                                ) + (activePlan.cost.complete ? "" : " (частично)")
                              : "—"}
                          </dd>
                        </div>
                        <div>
                          <dt>Источник оценки</dt>
                          <dd>{sourceLabel(activePlan.source)}</dd>
                        </div>
                      </dl>

                      {activePlan.cost.budget && (
                        <p className="muted">
                          В бюджете{" "}
                          {formatExalted(activePlan.cost.budget.budget, priceSheet)}:{" "}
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
                          Завершено: {activePlan.completed} · Обрезано по глубине:{" "}
                          {activePlan.unfinished}
                          {(activePlan.unknownRuns ?? 0) > 0
                            ? ` · Неизвестный исход: ${activePlan.unknownRuns}`
                            : ""}{" "}
                          из {activePlan.runs}. Успех за горизонт:{" "}
                          {pct(activePlan.horizonSuccess ?? activePlan.attemptSuccess)}{" "}
                          · границы с учётом незавершённых:{" "}
                          {pct(activePlan.unfinishedBounds.low)}–
                          {pct(activePlan.unfinishedBounds.high)}.
                        </small>
                      )}
                      {plan.revealDecision && (
                        <div className="craft-branches">
                          <strong>
                            Решение по текущим трём вариантам раскрытия (
                            {plan.revealDecision.side})
                          </strong>
                          {plan.revealDecision.rerollNote && (
                            <small className="muted">
                              {plan.revealDecision.rerollNote}
                            </small>
                          )}
                        </div>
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
                              <strong>{br.condition}</strong> ({pct(br.probability)})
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
