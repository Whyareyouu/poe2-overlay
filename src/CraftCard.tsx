import { useEffect, useRef, useState } from "react";
import {
  Check,
  ChevronDown,
  ChevronUp,
  ExternalLink,
  GripVertical,
  PinOff,
  Plus,
  RotateCcw,
  ShieldAlert,
  X,
} from "lucide-react";
import type { CraftSessionSnapshot, Panel } from "./model";
import { formatExalted, lookupPrice } from "./craft/pricing.mts";
import { strategyMeta, type StrategyId } from "./craft/strategies.mts";
import type { ExpenseLine } from "./craft/session.mts";
import { CurrencyIcon } from "./Currency";
import s from "./craftCard.module.css";

function pct(v: number) {
  if (v > 0 && v < 0.001) return (v * 100).toFixed(3) + "%";
  return (v * 100).toFixed(v < 0.1 && v > 0 ? 1 : 0) + "%";
}

const QUICK_CURRENCIES = [
  ["Metadata/Items/Currency/CurrencyAddModToRare", "Exalted Orb"],
  ["Metadata/Items/Currency/CurrencyAddModToRare2", "Greater Exalted Orb"],
  ["Metadata/Items/Currency/CurrencyAddModToRare3", "Perfect Exalted Orb"],
  ["Metadata/Items/Currency/CurrencyRerollRare", "Chaos Orb"],
  ["Metadata/Items/Currency/CurrencyRemoveMod", "Orb of Annulment"],
  ["Metadata/Items/Currency/CurrencyUpgradeMagicToRare", "Regal Orb"],
  ["Metadata/Items/Currency/CurrencyUpgradeToRare", "Orb of Alchemy"],
  ["Metadata/Items/Currency/CurrencyModValues", "Divine Orb"],
  ["Metadata/Items/Currency/CurrencyFractureRare", "Fracturing Orb"],
  ["Metadata/Items/Currency/OmenOnChaosLowestLevelMod", "Omen of Whittling"],
  ["Metadata/Items/Currency/OmenOnExaltAddPrefixes", "Omen of Sinistral Exaltation"],
  ["Metadata/Items/Currency/OmenOnExaltAddSuffixes", "Omen of Dextral Exaltation"],
  ["Metadata/Items/Currency/OmenOnAnnulRemoveAbyssMod", "Omen of Light"],
] as const;

export function CraftCard({ p }: { p: Panel }) {
  const [snap, setSnap] = useState<CraftSessionSnapshot>();
  const [draftExpenses, setDraftExpenses] = useState<ExpenseLine[]>([]);
  const [addCur, setAddCur] = useState("");
  const [acceptBase, setAcceptBase] = useState(false);
  const [busyConfirm, setBusyConfirm] = useState(false);
  const [localError, setLocalError] = useState("");
  const cardRef = useRef<HTMLElement>(null);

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
      setAddCur("");
    }
  }, [proposal?.operationId]);

  // Auto-size pinned overlay window height to fit card content cleanly.
  useEffect(() => {
    const el = cardRef.current;
    if (!el || !window.lens.resizeCraftOverlay) return;
    const ro = new ResizeObserver(() => {
      const h = el.scrollHeight + 16;
      if (h > 40) window.lens.resizeCraftOverlay(h);
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, [snap?.session.collapsed, !!proposal, snap?.plan?.status]);

  // Keyboard shortcuts when a proposal is visible (Enter to confirm, Escape to discard).
  useEffect(() => {
    if (!proposal) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        void window.lens.craftSession({ kind: "discard-proposal" });
      } else if (
        e.key === "Enter" &&
        !busyConfirm &&
        (!proposal.baseMismatch || acceptBase) &&
        (e.target as HTMLElement)?.tagName !== "SELECT"
      ) {
        e.preventDefault();
        void confirmProposal();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [proposal, busyConfirm, acceptBase, draftExpenses]);

  if (!snap) return null;

  const { session, comparison, plan, expenses, priceSheet } = snap;
  const activePlan =
    comparison?.byStrategy[session.selectedStrategy] ??
    comparison?.recommended[0];
  const step = activePlan?.nextStep;
  const collapsed = session.collapsed && !proposal;
  const requiredGroups = session.goal.filter((g) => g.priority === "required");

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

  function addQuickCurrency(raw: string) {
    const clean = raw.trim();
    if (!clean) return;
    const found = QUICK_CURRENCIES.find(
      ([id, name]) => id === clean || name.toLowerCase() === clean.toLowerCase(),
    );
    const itemId = found ? found[0] : clean;
    const name = found ? found[1] : clean;
    const quote = lookupPrice(priceSheet, itemId, name);
    setDraftExpenses((prev) => {
      const idx = prev.findIndex((x) => x.itemId === itemId);
      if (idx >= 0) {
        return prev.map((x, i) =>
          i === idx ? { ...x, quantity: x.quantity + 1 } : x,
        );
      }
      return [
        ...prev,
        {
          itemId,
          name,
          quantity: 1,
          unitPrice: quote.price,
          priceKnown: quote.price !== null,
        },
      ];
    });
    setAddCur("");
  }

  const riskyVictims =
    step?.victims?.filter((v) =>
      ["brick", "lose_protected", "lose_condition"].includes(v.verdict),
    ) ?? [];

  return (
    <section
      ref={cardRef}
      className={s.card}
      style={{ ["--scale" as string]: p.settings.scale }}
      aria-label="Закреплённая карточка крафта"
    >
      <header className={s.head}>
        <GripVertical size={14} className={s.grip} />
        <span className={s.title}>
          Craft · {strategyMeta[session.selectedStrategy].short}
          {session.title ? ` · ${session.title}` : ""}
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
          {/* Quick strategy switcher pills inside overlay */}
          {comparison && comparison.recommended.length > 0 && !proposal && (
            <div className={s.stratBar} role="tablist" aria-label="Стратегия">
              {(["balanced", "economical", "max_chance", "safe"] as StrategyId[]).map(
                (id) => {
                  const avail = !!comparison.byStrategy[id];
                  const active = session.selectedStrategy === id;
                  return (
                    <button
                      key={id}
                      role="tab"
                      aria-selected={active}
                      disabled={!avail}
                      className={s.stratPill + (active ? " " + s.stratOn : "")}
                      onClick={() =>
                        void window.lens.craftSession({
                          kind: "update",
                          patch: { selectedStrategy: id },
                        })
                      }
                    >
                      {strategyMeta[id].short}
                    </button>
                  );
                },
              )}
            </div>
          )}

          {/* Compact goal progress tracker */}
          {requiredGroups.length > 0 && !proposal && (
            <div className={s.goalStrip}>
              <span>
                Цель: {requiredGroups.length}{" "}
                {requiredGroups.length === 1 ? "группа" : "групп"} ·{" "}
                {session.item.rarity} ({session.item.affixes.length} афф.)
              </span>
              {plan?.status === "met" && (
                <span className={s.goalMet}>✓ Готово</span>
              )}
            </div>
          )}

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
                      <span className={s.expName}>
                        <CurrencyIcon name={line.name} /> {line.name}
                      </span>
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
                  Новых расходов не предложено. Можно добавить потраченную валюту:
                </small>
              )}
              <div className={s.addCurRow}>
                <select
                  aria-label="Добавить потраченный расходник"
                  value={addCur}
                  onChange={(e) => setAddCur(e.target.value)}
                >
                  <option value="">+ Добавить валюту / омен…</option>
                  {QUICK_CURRENCIES.map(([id, name]) => (
                    <option key={id} value={id}>
                      {name}
                    </option>
                  ))}
                </select>
                <button
                  type="button"
                  className={s.miniBtn}
                  disabled={!addCur}
                  onClick={() => addQuickCurrency(addCur)}
                >
                  <Plus size={12} />
                </button>
              </div>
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
                  <Check size={14} /> Подтвердить (Enter)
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
                <div className={s.stepName}>
                  <CurrencyIcon name={step.name} /> {step.name}
                </div>
                <p className={s.effect}>{step.expectedEffect}</p>
                {riskyVictims.length > 0 && (
                  <div className={s.victimWarn}>
                    <ShieldAlert size={13} /> Под риском:{" "}
                    {riskyVictims
                      .slice(0, 3)
                      .map((v) => `${v.label} (${pct(v.chance)})`)
                      .join(", ")}
                  </div>
                )}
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
                    <small>Шаг / до цели</small>
                    <strong>
                      {formatExalted(activePlan.cost.stepCost, priceSheet)} /{" "}
                      {activePlan.cost.expectedTotalCost !== null
                        ? formatExalted(
                            activePlan.cost.expectedTotalCost,
                            priceSheet,
                          )
                        : formatExalted(activePlan.cost.attemptCost, priceSheet)}
                    </strong>
                  </div>
                </div>
                {activePlan.cost.budget && (
                  <small className={s.muted}>
                    В бюджете (
                    {formatExalted(activePlan.cost.budget.budget, priceSheet)}):{" "}
                    {pct(activePlan.cost.budget.budgetSuccess)}
                  </small>
                )}
                {activePlan.source === "interval_weights" && (
                  <small className={s.muted}>
                    Интервальная оценка (неполные веса PoE2DB)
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
              <strong>
                {formatExalted(expenses.historicalKnown, priceSheet)}
              </strong>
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
