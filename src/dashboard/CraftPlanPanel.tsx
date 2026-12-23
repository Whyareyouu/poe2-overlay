import { useEffect, useMemo, useState } from "react";
import {
  Check,
  ExternalLink,
  FlaskConical,
  Hammer,
  Play,
  Plus,
  RotateCcw,
  ShieldAlert,
  Sparkles,
  Square,
  X,
} from "lucide-react";
import type { CraftSessionSnapshot } from "../model";
import { formatExalted, lookupPrice } from "../craft/pricing.mts";
import { formatZeroSuccesses } from "../craft/odds.mts";
import { strategyMeta, type StrategyId } from "../craft/strategies.mts";
import type { ExpenseLine } from "../craft/session.mts";
import type { VictimOutcome } from "../craft/mdp.mts";
import type { ItemState } from "../craft/rules.mts";
import type { Inspection } from "../craft/builder.mts";
import { CurrencyIcon } from "../Currency";
import { artwork } from "./profile";
import { Corners } from "./shared";
import type { ConsumableEntry } from "./CraftSettingsDrawer";

function pct(v: number) {
  if (v > 0 && v < 0.001) return (v * 100).toFixed(3) + "%";
  return (v * 100).toFixed(v < 0.1 && v > 0 ? 1 : 0) + "%";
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

function StepIconTile({
  name,
  active,
}: {
  name: string;
  active?: boolean;
}) {
  const hasArt = Boolean(artwork(name));
  return (
    <span className={"wl-step-icon-tile" + (active ? " active" : "")}>
      {hasArt ? (
        <CurrencyIcon name={name} size={22} />
      ) : (
        <Hammer size={15} className="wl-step-icon-fallback" />
      )}
    </span>
  );
}

function buildBaseTradeUrl(
  league: string,
  baseName: string,
  ilvl: number | null,
) {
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
  view,
  baseName,
  consumables = [],
  onDispatch,
  onOpenSettings,
  onOpenHistory,
  onOpenReveal,
}: {
  snap: CraftSessionSnapshot;
  view?: Inspection;
  baseName?: string;
  consumables?: ConsumableEntry[];
  onDispatch: (
    act: Parameters<typeof window.lens.craftSession>[0],
    replan?: boolean,
  ) => Promise<void>;
  onOpenSettings: () => void;
  onOpenHistory: () => void;
  onOpenReveal?: () => void;
}) {
  const { session, plan, comparison, priceSheet } = snap;
  const [draftExpenses, setDraftExpenses] = useState<ExpenseLine[]>([]);
  const [addExpName, setAddExpName] = useState("");
  const [addExpQty, setAddExpQty] = useState("1");
  const [acceptBase, setAcceptBase] = useState(false);
  const [localError, setLocalError] = useState("");
  const [wosTried, setWosTried] = useState<string | null>(null);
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
    setSandbox({ busy: false });
    setWosTried(null);
  }, [session.version]);

  const activePlan =
    comparison?.byStrategy[session.selectedStrategy] ??
    comparison?.recommended[0];

  const consumableByName = useMemo(
    () => new Map(consumables.map((c) => [c.name.toLowerCase(), c])),
    [consumables],
  );
  const consumableById = useMemo(
    () => new Map(consumables.map((c) => [c.id, c])),
    [consumables],
  );

  function addExpenseRow(rawName: string, qty: number) {
    const clean = rawName.trim();
    if (!clean) return;
    const found = consumableByName.get(clean.toLowerCase());
    const id = found?.id ?? clean;
    const name = found?.name ?? clean;
    const quote = lookupPrice(priceSheet, id, name);
    setDraftExpenses((prev) => [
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

  const assessment = view?.assessment;
  const hasGoals = session.goal.length > 0;
  const isMet = plan?.status === "met" || (!plan && assessment?.status === "met");
  const isBlocked =
    plan?.status === "blocked" || (!plan && assessment?.status === "blocked");
  const proposalTotal = draftExpenses.reduce(
    (s, e) => s + (e.unitPrice ?? 0) * e.quantity,
    0,
  );
  const canReveal =
    session.item.rarity === "Rare" && (view?.revealPool.length ?? 0) > 0;

  const paretoSteps = useMemo(() => {
    if (!comparison) return [];
    const uniqueSteps: typeof comparison.all = [];
    const seenStepNames = new Set<string>();
    for (const p of [
      ...comparison.recommended,
      ...comparison.all.filter((x) => x.pareto),
    ]) {
      if (seenStepNames.has(p.nextStep.name)) continue;
      seenStepNames.add(p.nextStep.name);
      uniqueSteps.push(p);
      if (uniqueSteps.length >= 6) break;
    }
    return uniqueSteps;
  }, [comparison]);

  const riskSummary = useMemo(() => {
    if (!activePlan) return null;
    const { total, brick, loseCondition, loseProtected } = activePlan.risk;
    if (total <= 0) {
      return {
        label: "Риск маршрута",
        value: "Безопасно",
        sub: "без потерь и тупика",
        cls: "pos",
        title: "Маршрут не рискует потерять нужные свойства или испортить базу.",
      };
    }
    const hasLoss = loseCondition > 0 || (loseProtected ?? 0) > 0;
    if (brick > 0 && !hasLoss) {
      return {
        label: "Риск тупика",
        value: pct(brick),
        sub: "испортить базу (brick)",
        cls: "neg",
        title:
          "Вероятность попасть в необратимый тупик на маршруте (например, закрепить не то свойство), после чего потребуется новая база.",
      };
    }
    const parts: string[] = [];
    if (loseCondition > 0) parts.push(`потеря: ${pct(loseCondition)}`);
    if (brick > 0) parts.push(`тупик: ${pct(brick)}`);
    return {
      label: "Риск маршрута",
      value: pct(total),
      sub: parts.join(" · ") || "потеря свойства",
      cls: "neg",
      title:
        "Суммарный риск на маршруте: потеря уже полученного свойства или необратимый тупик.",
    };
  }, [activePlan]);

  return (
    <div className="wl-plan-col">
      {/* Pending Alt+C / Import Confirmation Card */}
      {proposal && (
        <section
          className="wl-hud-inline"
          data-testid="dashboard-proposal"
        >
          <div className="row">
            <h3 className="wl-serif-h3 gold">Изменения предмета</h3>
            <strong className="gold right">
              {formatExalted(proposalTotal, priceSheet)}
            </strong>
          </div>
          <p className="pos small">{proposal.diff.summary}</p>
          {proposal.baseMismatch && (
            <label className="wl-check">
              <input
                type="checkbox"
                checked={acceptBase}
                onChange={(e) => setAcceptBase(e.target.checked)}
              />
              <span>
                Импортирована другая база — подтвердить замену активного
                предмета
              </span>
            </label>
          )}
          {draftExpenses.length > 0 ? (
            <div className="wl-exp-rows">
              {draftExpenses.map((line, i) => (
                <div className="wl-exp-row" key={line.itemId + i}>
                  <span className="row small grow">
                    <CurrencyIcon name={line.name} />
                    <span>
                      {line.name}{" "}
                      <small className="muted">
                        {line.priceKnown && line.unitPrice !== null
                          ? formatExalted(line.unitPrice, priceSheet)
                          : "цена ?"}
                      </small>
                    </span>
                  </span>
                  <div className="wl-stepper">
                    <button
                      type="button"
                      className="btn flat wl-step-btn"
                      aria-label={`Уменьшить ${line.name}`}
                      onClick={() =>
                        setDraftExpenses((prev) =>
                          prev.map((x, j) =>
                            j === i
                              ? { ...x, quantity: Math.max(0, x.quantity - 1) }
                              : x,
                          ),
                        )
                      }
                    >
                      −
                    </button>
                    <input
                      type="number"
                      min={0}
                      max={999}
                      aria-label={`Количество: ${line.name}`}
                      className="wl-step-input"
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
                      className="btn flat wl-step-btn"
                      aria-label={`Увеличить ${line.name}`}
                      onClick={() =>
                        setDraftExpenses((prev) =>
                          prev.map((x, j) =>
                            j === i ? { ...x, quantity: x.quantity + 1 } : x,
                          ),
                        )
                      }
                    >
                      +
                    </button>
                    <button
                      type="button"
                      className="plain muted"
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
            <small className="muted">
              Расходники не предложены. Можно добавить фактически потраченную
              валюту ниже.
            </small>
          )}

          <div className="row wrap">
            <input
              list="craft-consumables-list"
              placeholder="Добавить расходник (напр. Chaos Orb)…"
              value={addExpName}
              onChange={(e) => setAddExpName(e.target.value)}
              style={{ flex: "1 1 180px", height: 32 }}
            />
            <input
              type="number"
              min={1}
              max={999}
              value={addExpQty}
              onChange={(e) => setAddExpQty(e.target.value)}
              style={{ width: 64, height: 32 }}
            />
            <button
              type="button"
              className="btn flat"
              disabled={!addExpName.trim()}
              onClick={() => {
                addExpenseRow(addExpName, Number(addExpQty) || 1);
                setAddExpName("");
                setAddExpQty("1");
              }}
            >
              <Plus size={14} /> Добавить
            </button>
          </div>

          <div className="row">
            <button
              type="button"
              className="btn main grow"
              disabled={proposal.baseMismatch && !acceptBase}
              onClick={() =>
                void onDispatch({
                  kind: "confirm-proposal",
                  operationId: proposal.operationId,
                  expectedVersion: proposal.baseVersion,
                  confirmed: draftExpenses,
                  acceptBaseMismatch: acceptBase,
                })
              }
            >
              <Check size={16} /> Подтвердить
            </button>
            <button
              type="button"
              className="btn flat"
              onClick={() => void onDispatch({ kind: "discard-proposal" })}
            >
              Отмена
            </button>
          </div>
        </section>
      )}

      {localError && <p role="alert">{localError}</p>}
      {snap.importError && <p role="alert">{snap.importError}</p>}
      {snap.error && (
        <div role="alert" className="panel wl-pad row wrap">
          <span className="grow">{snap.error}</span>
          <button
            type="button"
            className="btn"
            onClick={() => void onDispatch({ kind: "plan" })}
          >
            <RotateCcw size={14} /> Повторить
          </button>
        </div>
      )}

      {/* Empty Goal State */}
      {!hasGoals ? (
        <section className="panel wl-empty-plan">
          <h3 className="wl-serif-h3 gold">Задайте цель</h3>
          <p className="muted">
            Выберите только те свойства, которые хотите получить или сохранить.
            Остальные свойства могут измениться.
          </p>
        </section>
      ) : isMet ? (
        /* Goal Achieved State */
        <section className="panel wl-met-card">
          <h3 className="wl-serif-h2 pos">Цель достигнута</h3>
          <p>
            {plan?.status === "met"
              ? "Цель достигнута — можно остановиться. Все выбранные свойства уже есть на предмете."
              : "Все выбранные свойства уже есть на предмете."}
          </p>
          <div className="row wrap">
            {!plan && (
              <button
                type="button"
                className="btn main"
                onClick={() => void onDispatch({ kind: "plan" })}
              >
                <Play size={15} /> Рассчитать маршруты
              </button>
            )}
            <button
              type="button"
              className="btn"
              onClick={onOpenHistory}
            >
              История и расходы
            </button>
          </div>
        </section>
      ) : isBlocked ? (
        /* Blocked / Conflict State */
        <section className="panel wl-blocked-card">
          <h3 className="wl-serif-h3 neg">
            {plan?.status === "blocked"
              ? "Цель недостижима из текущего состояния"
              : "Есть противоречие"}
          </h3>
          <p className="neg">{plan?.reason || assessment?.reason}</p>
          <div className="row wrap">
            <button
              type="button"
              className="btn"
              onClick={() =>
                void onDispatch({
                  kind: "reset",
                  keepGoal: true,
                  keepHistory: true,
                })
              }
            >
              Начать заново на чистой базе (сохранить цель и историю)
            </button>
          </div>
        </section>
      ) : (
        <>
          {/* Strategy Selector Cards */}
          {comparison && comparison.recommended.length > 0 && (
            <div className="wl-strat-grid" role="tablist" aria-label="Стратегия крафта">
              {(
                ["balanced", "economical", "max_chance"] as StrategyId[]
              ).map((id) => {
                const p = comparison.byStrategy[id];
                const active =
                  (session.selectedStrategy === "safe"
                    ? "balanced"
                    : session.selectedStrategy) === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={active}
                    title={strategyMeta[id].criterion}
                    disabled={!p}
                    className={"wl-strat" + (active ? " active" : "")}
                    onClick={() =>
                      void onDispatch({
                        kind: "update",
                        patch: { selectedStrategy: id },
                      })
                    }
                  >
                    <span className="wl-strat-name">
                      {strategyMeta[id].label}
                    </span>
                    <span className="wl-strat-meta">
                      {p
                        ? `${
                            p.cost.complete && p.cost.expectedTotalCost !== null
                              ? formatExalted(
                                  p.cost.expectedTotalCost,
                                  priceSheet,
                                )
                              : "нет цены"
                          } · ${pct(p.attemptSuccess)}`
                        : "Нет маршрута"}
                    </span>
                  </button>
                );
              })}
            </div>
          )}

          {/* Progress indicator when calculating */}
          {snap.busy && (
            <div className="craft-progress row" aria-live="polite">
              <span className="grow">
                Рассчитываем вероятности и маршруты…
                {snap.progress && snap.progress.total > 0
                  ? ` (${snap.progress.stage}: ${snap.progress.done}/${snap.progress.total})`
                  : ""}
              </span>
              <button
                type="button"
                className="btn flat"
                onClick={() => void onDispatch({ kind: "cancel" })}
              >
                <Square size={13} /> Отмена
              </button>
            </div>
          )}

          {/* Summary Card + Unified Affixsmith-Style Step-by-Step Timeline */}
          {activePlan ? (
            <>
              <section className="wl-hero wl-summary-hero">
                <Corners />
                <div className="wl-summary-head">
                  <div className="row wrap">
                    <span className="gold small">План крафта</span>
                    <span className="craft-badge dim">
                      {activePlan.accuracyLabel}
                    </span>
                    {baseName && (
                      <button
                        type="button"
                        className="plain muted small row"
                        title="Найти аналогичную базу на PoE2 Trade"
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
                        <ExternalLink size={13} /> Trade
                      </button>
                    )}
                  </div>
                  <div className="row wrap">
                    {!activePlan.cost.complete && (
                      <button
                        type="button"
                        className="btn flat wl-sm-btn"
                        onClick={onOpenSettings}
                      >
                        Указать цены ({activePlan.cost.missingItems.length})
                      </button>
                    )}
                    {canReveal && onOpenReveal && (
                      <button
                        type="button"
                        className="btn flat wl-sm-btn"
                        onClick={onOpenReveal}
                      >
                        <Sparkles size={13} /> Well of Souls
                      </button>
                    )}
                    <button
                      type="button"
                      className="btn main wl-sm-btn"
                      disabled={snap.busy}
                      onClick={() => void onDispatch({ kind: "plan" })}
                    >
                      <Play size={13} /> Пересчитать
                    </button>
                  </div>
                </div>

                {/* 3-Column KPI Strip */}
                <div className="wl-hero-kpis">
                  <div
                    className="wl-hero-kpi"
                    title="Вероятность полностью довести предмет до цели за одну попытку (на одной базе) без тупика"
                  >
                    <div className="wl-kpi-title">Шанс закрыть цель</div>
                    <div className="wl-hero-kpi-val">
                      {activePlan.successes === 0 &&
                      activePlan.source === "simulation"
                        ? formatZeroSuccesses(activePlan.completed, activePlan.ci)
                        : pct(activePlan.attemptSuccess)}
                    </div>
                    <div className="wl-kpi-sub">
                      {activePlan.nextStep.stepChance >= 1 - 1e-9
                        ? "за этот шаг"
                        : `на 1 базе · этот шаг: ${pct(activePlan.nextStep.stepChance)}`}
                    </div>
                  </div>
                  <div
                    className="wl-hero-kpi"
                    title="Ожидаемые суммарные затраты до достижения цели с учётом вероятности успеха"
                  >
                    <div className="wl-kpi-title">Ожидаемая цена</div>
                    <div className="wl-hero-kpi-val gold">
                      {activePlan.cost.expectedTotalCost !== null
                        ? formatExalted(
                            activePlan.cost.expectedTotalCost,
                            priceSheet,
                          )
                        : "—"}
                    </div>
                    <div className="wl-kpi-sub">
                      этот шаг:{" "}
                      {formatExalted(activePlan.cost.stepCost, priceSheet)}
                    </div>
                  </div>
                  {riskSummary && (
                    <div className="wl-hero-kpi" title={riskSummary.title}>
                      <div className="wl-kpi-title">{riskSummary.label}</div>
                      <div className={"wl-hero-kpi-val " + riskSummary.cls}>
                        {riskSummary.value}
                      </div>
                      <div className="wl-kpi-sub">{riskSummary.sub}</div>
                    </div>
                  )}
                </div>

                {activePlan.cost.budget && (
                  <p className="muted small">
                    В бюджете{" "}
                    {formatExalted(activePlan.cost.budget.budget, priceSheet)}:{" "}
                    <strong className="light">
                      {pct(activePlan.cost.budget.budgetSuccess)}
                    </strong>{" "}
                    ({activePlan.cost.budget.attempts} попыток)
                  </p>
                )}

                {activePlan.limitations.length > 0 && (
                  <div className="wl-warn-list">
                    {activePlan.limitations.map((lim, i) => (
                      <div key={i} className="wl-warn-item">
                        <ShieldAlert size={13} className="wl-warn-icon" />
                        <span>{lim}</span>
                      </div>
                    ))}
                  </div>
                )}
              </section>

              {/* Contextual Well of Souls Comparator Card */}
              {plan?.revealDecision && (
                <section className="wl-hero wl-wos">
                  <div className="row wrap">
                    <Sparkles size={20} className="wl-wos-icon" />
                    <div>
                      <div className="wl-wos-eyebrow">
                        Well of Souls · Раскрытие{" "}
                        {plan.revealDecision.side === "prefix"
                          ? "префикса"
                          : "суффикса"}
                      </div>
                      <h3 className="wl-serif-h3">Сравнение 3 вариантов</h3>
                    </div>
                    {onOpenReveal && (
                      <button
                        type="button"
                        className="btn flat right"
                        onClick={onOpenReveal}
                      >
                        Изменить варианты
                      </button>
                    )}
                  </div>

                  <div
                    className={
                      "wl-wos-banner " +
                      (plan.revealDecision.recommendReroll ? "reroll" : "ok")
                    }
                  >
                    {plan.revealDecision.recommendReroll
                      ? "✦ Рекомендуется переброс (Omen of Abyssal Echoes): "
                      : "✓ Переброс не нужен: "}
                    {plan.revealDecision.rerollNote ||
                      (plan.revealDecision.recommendReroll
                        ? "ни один из 3 вариантов не закрывает цель."
                        : "есть подходящий вариант.")}
                  </div>

                  <div className="wl-wos-grid">
                    {plan.revealDecision.choices.map((ch) => {
                      const status =
                        ch.status === "met"
                          ? "best"
                          : ch.status === "blocked" || !ch.preservesProtected
                            ? "miss"
                            : "partial";
                      const tagText =
                        status === "best"
                          ? "★ Лучший выбор"
                          : status === "miss"
                            ? "✗ Не подходит"
                            : `Полезно (${ch.hits}/${ch.need})`;
                      return (
                        <div
                          key={ch.modId}
                          className={"wl-wos-card " + status}
                        >
                          <span className={"wl-wos-tag " + status}>
                            {tagText}
                          </span>
                          <div className="wl-wos-title">{ch.label}</div>
                          <p className="muted small grow">{ch.reason}</p>
                          <div className="wl-wos-meta">
                            {ch.removalCost && ch.status !== "met" && (
                              <div>
                                Снятие:{" "}
                                <strong className="light">
                                  {ch.removalCost.cost.complete
                                    ? formatExalted(
                                        ch.removalCost.cost.knownCost,
                                        priceSheet,
                                      )
                                    : "нет цены"}{" "}
                                  ({ch.removalCost.label})
                                </strong>
                              </div>
                            )}
                            {ch.blockedWeight > 0 && ch.status !== "met" && (
                              <div>Блокирует вес: {ch.blockedWeight}</div>
                            )}
                          </div>
                          {ch.status !== "blocked" && ch.preservesProtected && (
                            <button
                              type="button"
                              className={
                                status === "best"
                                  ? "btn main wl-full"
                                  : "btn flat wl-full"
                              }
                              onClick={() => {
                                setWosTried(ch.modId);
                                void runSandbox("choose", [], [ch.modId]);
                              }}
                            >
                              {wosTried === ch.modId
                                ? "✓ Примерено к предмету"
                                : "Примерить выбор"}
                            </button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                </section>
              )}

              {/* Unified Step-by-Step Vertical Timeline (Affixsmith-inspired) */}
              <section className="panel wl-timeline-card">
                <div className="wl-sec-head">
                  <div className="row wrap">
                    <h3 className="wl-serif-h3">Пошаговый маршрут</h3>
                    {activePlan.stepsPreview &&
                      activePlan.stepsPreview.length > 1 && (
                        <span className="craft-badge dim">
                          {activePlan.stepsPreview.length} шагов
                        </span>
                      )}
                  </div>
                  <small className="muted">
                    После клика в игре нажмите Alt+C
                  </small>
                </div>

                <ol className="wl-tl">
                  {/* Step 1: Current Active Step (always expanded with details, branches, sandbox) */}
                  <li className="wl-tl-item active">
                    <div className="wl-tl-rail" aria-hidden="true">
                      <span className="wl-tl-num">1</span>
                    </div>
                    <div className="wl-tl-content">
                      <div className="wl-tl-head">
                        <StepIconTile
                          active
                          name={
                            (activePlan.nextStep.actionId
                              ? consumableById.get(
                                  activePlan.nextStep.actionId,
                                )?.name
                              : undefined) ?? activePlan.nextStep.name
                          }
                        />
                        <div className="wl-tl-title-wrap">
                          <div className="wl-tl-title">
                            {activePlan.nextStep.name}
                          </div>
                          <span className="wl-tl-now-tag">Сейчас</span>
                        </div>
                        <div className="wl-tl-meta">
                          {activePlan.nextStep.stepChance >= 1 - 1e-9 ? (
                            <span className="wl-tl-chance pos">
                              верный шаг
                            </span>
                          ) : activePlan.nextStep.stepChance > 0 ? (
                            <span className="wl-tl-chance">
                              {pct(activePlan.nextStep.stepChance)}
                            </span>
                          ) : null}
                          <span className="wl-tl-cost">
                            {formatExalted(activePlan.cost.stepCost, priceSheet)}
                          </span>
                        </div>
                      </div>

                      <div className="wl-tl-body">
                        <p className="wl-tl-desc">
                          {activePlan.nextStep.expectedEffect}
                        </p>

                        {activePlan.nextStep.victims &&
                          activePlan.nextStep.victims.length > 0 && (
                            <div className="craft-victims">
                              <small className="muted">
                                Какие свойства под риском на этом шаге:
                              </small>
                              {activePlan.nextStep.victims.map((v) => {
                                const badge = victimBadge(v.verdict);
                                return (
                                  <div key={v.modId} className="craft-victim-row">
                                    <span className="grow">
                                      {v.label}{" "}
                                      <small className="muted">
                                        ({v.side === "prefix" ? "П" : "С"}
                                        {v.reqLevel !== undefined
                                          ? ` · ур. ${v.reqLevel}`
                                          : ""}
                                        )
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

                        {/* Outcomes / Branches nested directly under Step 1 */}
                        {activePlan.branches.length > 0 && (
                          <div className="wl-step-branches">
                            <div className="wl-step-branches-label">
                              Возможные исходы этого шага
                            </div>
                            <div className="wl-branch-list">
                              {activePlan.branches.map((br, i) => (
                                <div key={i} className="wl-branch-item">
                                  <div className="wl-branch-main">
                                    <div className="wl-branch-top">
                                      <span
                                        className={
                                          "wl-branch-prob " +
                                          (br.riskNote ? "neg" : "gold")
                                        }
                                      >
                                        {pct(br.probability)}
                                      </span>
                                      <strong className="wl-branch-cond">
                                        {br.condition}
                                      </strong>
                                    </div>
                                    {br.expectedEffect && (
                                      <small className="muted">
                                        {br.expectedEffect}
                                      </small>
                                    )}
                                    {br.riskNote && (
                                      <small className="neg">
                                        {br.riskNote}
                                      </small>
                                    )}
                                  </div>
                                  <div className="wl-branch-next">
                                    <span className="wl-branch-arrow">→</span>
                                    <span>{br.nextAction}</span>
                                  </div>
                                </div>
                              ))}
                            </div>
                          </div>
                        )}

                        {/* Try-it-first Sandbox Action + Stop Condition */}
                        <div className="wl-tl-actions">
                          {activePlan.nextStep.kind === "action" &&
                            activePlan.nextStep.actionId && (
                              <button
                                type="button"
                                className="btn flat wl-sm-btn"
                                disabled={sandbox.busy}
                                onClick={() =>
                                  void runSandbox(
                                    activePlan.nextStep.actionId!,
                                    activePlan.nextStep.omens,
                                    activePlan.nextStep.outcomes,
                                  )
                                }
                              >
                                <FlaskConical size={13} /> Примерить шаг
                              </button>
                            )}
                          {activePlan.stopCondition && (
                            <small className="muted">
                              {activePlan.stopCondition}
                            </small>
                          )}
                        </div>

                        {(sandbox.summary || sandbox.error) && (
                          <div className="craft-sandbox">
                            <div className="row wrap">
                              <strong>Песочница:</strong>
                              <span className={sandbox.error ? "neg" : "gold"}>
                                {sandbox.error || sandbox.summary}
                              </span>
                            </div>
                            {sandbox.item && (
                              <div className="row wrap">
                                <button
                                  type="button"
                                  className="btn main wl-sm-btn"
                                  onClick={() => {
                                    const simItem = sandbox.item!;
                                    setSandbox({ busy: false });
                                    void onDispatch(
                                      {
                                        kind: "update",
                                        patch: { item: simItem },
                                      },
                                      true,
                                    );
                                  }}
                                >
                                  Применить к черновику
                                </button>
                                <button
                                  type="button"
                                  className="btn flat wl-sm-btn"
                                  onClick={() => setSandbox({ busy: false })}
                                >
                                  Закрыть
                                </button>
                              </div>
                            )}
                          </div>
                        )}
                      </div>
                    </div>
                  </li>

                  {/* Subsequent Steps (2, 3, ...) on the exact same vertical timeline */}
                  {activePlan.stepsPreview &&
                    activePlan.stepsPreview.slice(1).map((st, idx) => (
                      <li key={idx + 2} className="wl-tl-item">
                        <div className="wl-tl-rail" aria-hidden="true">
                          <span className="wl-tl-num">{idx + 2}</span>
                        </div>
                        <div className="wl-tl-content">
                          <div className="wl-tl-head">
                            <StepIconTile name={st.step} />
                            <div className="wl-tl-title-wrap">
                              <div className="wl-tl-title">{st.step}</div>
                            </div>
                            <div className="wl-tl-meta">
                              {st.chance !== undefined &&
                                (st.chance >= 1 - 1e-9 ? (
                                  <span className="wl-tl-chance pos">
                                    верный шаг
                                  </span>
                                ) : (
                                  <span className="wl-tl-chance">
                                    {pct(st.chance)}
                                  </span>
                                ))}
                              {st.cost !== undefined && (
                                <span className="wl-tl-cost">
                                  {formatExalted(st.cost, priceSheet)}
                                </span>
                              )}
                            </div>
                          </div>
                          {st.detail && (
                            <p className="wl-tl-detail">{st.detail}</p>
                          )}
                        </div>
                      </li>
                    ))}
                </ol>
              </section>
            </>
          ) : (
            !snap.busy && (
              <section className="wl-hero wl-step-hero">
                <Corners />
                <div className="gold small">План крафта</div>
                <h3 className="wl-serif-h3">Готово к расчёту маршрута</h3>
                <p className="muted">
                  Нажмите «Рассчитать маршруты», чтобы сравнить сбалансированную,
                  экономную и стратегию с максимальным шансом.
                </p>
                <div className="row wrap">
                  <button
                    type="button"
                    className="btn main"
                    onClick={() => void onDispatch({ kind: "plan" })}
                  >
                    <Play size={15} /> Рассчитать маршруты
                  </button>
                </div>
              </section>
            )
          )}

          {/* Tactical Tips & Desecration Guide */}
          {((plan?.craftTips && plan.craftTips.length > 0) ||
            plan?.desecrationGuide) && (
            <div className="wl-notes-stack">
              {plan?.craftTips && plan.craftTips.length > 0 && (
                <div className="craft-tips">
                  <small className="gold row">
                    <Sparkles size={13} /> Тактические синергии и оптимизация
                    бюджета
                  </small>
                  {plan.craftTips.map((tip, i) => (
                    <small key={i} className="craft-tip-line">
                      • {tip}
                    </small>
                  ))}
                </div>
              )}

              {plan?.desecrationGuide && (
                <div className="craft-desecration-guide">
                  <strong>
                    Альтернатива: Десекрация ({plan.desecrationGuide.boneName})
                  </strong>
                  {plan.desecrationGuide.directionOmen && (
                    <p className="small">
                      <strong>Направление:</strong>{" "}
                      {plan.desecrationGuide.directionOmen.needed
                        ? `Нужен ${plan.desecrationGuide.directionOmen.name}`
                        : `${plan.desecrationGuide.directionOmen.name} не требуется`}{" "}
                      — {plan.desecrationGuide.directionOmen.reason}
                    </p>
                  )}
                  <p className="small muted">{plan.desecrationGuide.echoesNote}</p>
                </div>
              )}
            </div>
          )}

          {/* Secondary Collapsible Bars (Affixsmith-style bottom drawers) */}
          {paretoSteps.length > 1 && (
            <details className="panel wl-details">
              <summary>
                Что ещё можно использовать? ({paretoSteps.length} альтернатив)
              </summary>
              <div className="wl-details-body">
                <div className="craft-pareto">
                  {paretoSteps.map((p) => (
                    <div
                      key={p.id}
                      className={
                        "craft-pareto-row" +
                        (p.id === activePlan?.id ? " current" : "")
                      }
                    >
                      <div className="grow min-w-0">
                        <div className="row wrap">
                          <strong>{p.nextStep.name}</strong>
                          {p.strategyLabels.map((lbl) => (
                            <span key={lbl} className="craft-badge">
                              {lbl}
                            </span>
                          ))}
                        </div>
                        <small className="muted">
                          Шаг: {formatExalted(p.cost.stepCost, priceSheet)} ·
                          Итог:{" "}
                          {p.cost.expectedTotalCost !== null
                            ? formatExalted(
                                p.cost.expectedTotalCost,
                                priceSheet,
                              )
                            : "—"}{" "}
                          · Успех: {pct(p.attemptSuccess)} · Риск:{" "}
                          {pct(p.risk.total)}
                        </small>
                      </div>
                      {p.strategies[0] &&
                      p.strategies[0] !== session.selectedStrategy ? (
                        <button
                          type="button"
                          className="btn flat wl-sm-btn"
                          onClick={() =>
                            void onDispatch({
                              kind: "update",
                              patch: { selectedStrategy: p.strategies[0] },
                            })
                          }
                        >
                          Выбрать
                        </button>
                      ) : null}
                    </div>
                  ))}
                </div>
              </div>
            </details>
          )}

          {plan && (
            <details className="panel wl-details">
              <summary>Детали расчёта</summary>
              <div className="wl-details-body">
                <small className="muted">
                  Состояний: {plan.searchStats.exploredStates} ·{" "}
                  {plan.searchStats.elapsedMs} мс · движок v
                  {plan.searchStats.engineVersion}
                </small>
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}
