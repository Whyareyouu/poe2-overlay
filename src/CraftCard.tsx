import { useEffect, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  GripVertical,
  PinOff,
  RotateCcw,
  ShieldAlert,
  X,
} from "lucide-react";
import type { CraftSessionSnapshot, Panel } from "./model";
import { formatExalted } from "./craft/pricing.mts";
import { strategyMeta } from "./craft/strategies.mts";
import type { ExpenseLine } from "./craft/session.mts";
import s from "./craftCard.module.css";

function pct(v: number) {
  return (v * 100).toFixed(v < 0.1 && v > 0 ? 1 : 0) + "%";
}

export function CraftCard({ p }: { p: Panel }) {
  const [snap, setSnap] = useState<CraftSessionSnapshot>();
  const [draftExpenses, setDraftExpenses] = useState<ExpenseLine[]>([]);
  const [acceptBase, setAcceptBase] = useState(false);
  const [busyConfirm, setBusyConfirm] = useState(false);
  const [localError, setLocalError] = useState("");

  useEffect(() => {
    let active = true;
    void window.lens.craftSession({ kind: "get" }).then((s0) => {
      if (active) setSnap(s0);
    });
    const off = window.lens.onCraftSession((next) => {
      if (active) setSnap(next);
    });
    return () => {
      active = false;
      off();
    };
  }, []);

  const proposal = snap?.session.pendingProposal;
  useEffect(() => {
    if (proposal) {
      setDraftExpenses(proposal.proposed.map((e) => ({ ...e })));
      setAcceptBase(false);
      setLocalError("");
    }
  }, [proposal?.operationId]);

  if (!snap) return null;

  const { session, comparison, plan, expenses, priceSheet } = snap;
  const activePlan =
    comparison?.byStrategy[session.selectedStrategy] ??
    comparison?.recommended[0];
  const step = activePlan?.nextStep;
  const collapsed = session.collapsed && !proposal;

  async function confirmProposal() {
    if (!proposal) return;
    setBusyConfirm(true);
    setLocalError("");
    try {
      await window.lens.craftSession({
        kind: "confirm-proposal",
        operationId: proposal.operationId,
        expectedVersion: proposal.baseVersion,
        confirmed: draftExpenses,
        acceptBaseMismatch: acceptBase,
      });
    } catch (e) {
      setLocalError(String(e).replace(/^.*Error: /, ""));
    } finally {
      setBusyConfirm(false);
    }
  }

  function updateQty(index: number, qty: number) {
    setDraftExpenses((prev) =>
      prev.map((line, i) =>
        i === index ? { ...line, quantity: Math.max(0, Math.floor(qty || 0)) } : line,
      ),
    );
  }

  return (
    <section
      className={s.card}
      style={{ ["--scale" as string]: p.settings.scale }}
      aria-label="Закреплённая карточка крафта"
    >
      <header className={s.head}>
        <GripVertical size={14} className={s.grip} />
        <span className={s.title}>
          Item Craft Helper · {strategyMeta[session.selectedStrategy].short}
        </span>
        <button
          title="Открыть полный план"
          aria-label="Полный план"
          onClick={() => window.lens.openCraftDashboard()}
        >
          <ExternalLink size={14} />
        </button>
        <button
          title={collapsed ? "Развернуть" : "Свернуть"}
          aria-label={collapsed ? "Развернуть" : "Свернуть"}
          onClick={() =>
            void window.lens.craftSession({
              kind: "collapse",
              collapsed: !session.collapsed,
            })
          }
        >
          {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
        </button>
        <button
          title="Открепить карточку"
          aria-label="Открепить"
          onClick={() =>
            void window.lens.craftSession({ kind: "pin", pinned: false })
          }
        >
          <PinOff size={14} />
        </button>
      </header>

      {collapsed ? (
        <div className={s.compact}>
          <strong>{step ? step.name : "Задайте цель"}</strong>
          {activePlan && (
            <span className={s.meta}>
              Шанс {pct(activePlan.attemptSuccess)} · Риск{" "}
              {pct(activePlan.risk.total)}
            </span>
          )}
        </div>
      ) : (
        <div className={s.body}>
          {snap.checking && (
            <div className={s.notice}>Читаю описание предмета…</div>
          )}
          {snap.importError && (
            <div className={s.warn} role="alert">
              <ShieldAlert size={14} /> {snap.importError}
            </div>
          )}
          {snap.error && (
            <div className={s.warn} role="alert">
              {snap.error}
              <button
                className={s.miniBtn}
                onClick={() => void window.lens.craftSession({ kind: "plan" })}
              >
                <RotateCcw size={12} /> Повторить
              </button>
            </div>
          )}

          {proposal && (
            <div className={s.proposal} data-testid="craft-proposal">
              <div className={s.propTitle}>Обновление предмета</div>
              <p className={s.diff}>{proposal.diff.summary}</p>
              {proposal.baseMismatch && (
                <label className={s.checkRow}>
                  <input
                    type="checkbox"
                    checked={acceptBase}
                    onChange={(e) => setAcceptBase(e.target.checked)}
                  />
                  Импортирована другая база — заменить активную вещь
                </label>
              )}
              {draftExpenses.length > 0 ? (
                <div className={s.expList}>
                  {draftExpenses.map((line, idx) => (
                    <label key={line.itemId + idx} className={s.expRow}>
                      <span>{line.name}</span>
                      <input
                        type="number"
                        min={0}
                        max={999}
                        aria-label={`Количество: ${line.name}`}
                        value={line.quantity}
                        onChange={(e) =>
                          updateQty(idx, e.target.valueAsNumber)
                        }
                      />
                    </label>
                  ))}
                </div>
              ) : (
                <small className={s.muted}>
                  Новых расходов не предложено. Подтвердите обновление состояния.
                </small>
              )}
              {localError && (
                <p className={s.warn} role="alert">
                  {localError}
                </p>
              )}
              <div className={s.actions}>
                <button
                  className={s.primary}
                  disabled={
                    busyConfirm || (proposal.baseMismatch && !acceptBase)
                  }
                  onClick={() => void confirmProposal()}
                >
                  <Check size={14} /> Подтвердить
                </button>
                <button
                  className={s.secondary}
                  disabled={busyConfirm}
                  onClick={() =>
                    void window.lens.craftSession({ kind: "discard-proposal" })
                  }
                >
                  <X size={14} /> Отмена
                </button>
              </div>
            </div>
          )}

          <div className={s.section}>
            <div className={s.label}>Следующий шаг</div>
            {snap.busy ? (
              <p className={s.muted}>
                Пересчёт плана…
                {snap.progress && snap.progress.total > 0
                  ? ` (${snap.progress.done}/${snap.progress.total})`
                  : ""}
              </p>
            ) : plan?.status === "met" ? (
              <div className={s.met}>
                <strong>Цель достигнута — остановитесь</strong>
                <small>Дополнительные расходы не нужны.</small>
              </div>
            ) : plan?.status === "blocked" ? (
              <div className={s.warn}>
                <strong>Цель недостижима из текущего состояния</strong>
                <p>{plan.reason}</p>
                <button
                  className={s.miniBtn}
                  onClick={() =>
                    void window.lens.craftSession({
                      kind: "reset",
                      keepGoal: true,
                      keepHistory: true,
                    })
                  }
                >
                  Начать заново (сохранить цель и историю)
                </button>
              </div>
            ) : activePlan && step ? (
              <>
                <div className={s.stepName}>{step.name}</div>
                <p className={s.effect}>{step.expectedEffect}</p>
                <div className={s.metrics}>
                  <div>
                    <small>Шанс попытки</small>
                    <strong>{pct(activePlan.attemptSuccess)}</strong>
                  </div>
                  <div>
                    <small>Риск</small>
                    <strong className={activePlan.risk.total > 0 ? s.riskHi : ""}>
                      {pct(activePlan.risk.total)}
                    </strong>
                  </div>
                  <div>
                    <small>Шаг / попытка</small>
                    <strong>
                      {formatExalted(activePlan.cost.stepCost, priceSheet)} /{" "}
                      {formatExalted(activePlan.cost.attemptCost, priceSheet)}
                    </strong>
                  </div>
                </div>
                {activePlan.cost.budget && (
                  <small className={s.muted}>
                    В бюджете ({formatExalted(activePlan.cost.budget.budget, priceSheet)}
                    ): {pct(activePlan.cost.budget.budgetSuccess)}
                  </small>
                )}
                {!activePlan.cost.complete && (
                  <small className={s.muted}>
                    Нет цены: {activePlan.cost.missingItems.join(", ")}
                  </small>
                )}
              </>
            ) : (
              <p className={s.muted}>
                Откройте полный план, чтобы задать цель и рассчитать маршрут.
              </p>
            )}
          </div>

          <footer className={s.foot}>
            <span>
              Шагов: {expenses.stepsCount} · Потрачено:{" "}
              <strong>{formatExalted(expenses.historicalKnown, priceSheet)}</strong>
            </span>
            <span className={s.hotkey}>
              Обновить: {p.settings.craft.replaceAll("+", " + ")}
            </span>
          </footer>
        </div>
      )}
    </section>
  );
}
