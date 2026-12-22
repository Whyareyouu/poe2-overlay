import { useMemo, useState } from "react";
import { Plus, Undo2 } from "lucide-react";
import type { CraftSessionSnapshot } from "../model";
import type { ExpenseLine } from "../craft/session.mts";
import { formatExalted, lookupPrice } from "../craft/pricing.mts";
import { CurrencyIcon } from "../Currency";
import { Corners } from "./shared";
import type { ConsumableEntry } from "./CraftSettingsDrawer";

function formatStepTime(ts: number) {
  try {
    return new Date(ts).toLocaleTimeString([], {
      hour: "2-digit",
      minute: "2-digit",
    });
  } catch {
    return "";
  }
}

export function CraftHistoryTab({
  snap,
  consumables,
  onDispatch,
}: {
  snap: CraftSessionSnapshot;
  consumables: ConsumableEntry[];
  onDispatch: (
    act: Parameters<typeof window.lens.craftSession>[0],
    replan?: boolean,
  ) => Promise<void>;
}) {
  const { session, expenses, priceSheet } = snap;
  const [editingStep, setEditingStep] = useState<string | null>(null);
  const [editLines, setEditLines] = useState<ExpenseLine[]>([]);
  const [editAddName, setEditAddName] = useState("");

  const consumableByName = useMemo(
    () => new Map(consumables.map((c) => [c.name.toLowerCase(), c])),
    [consumables],
  );

  function addEditRow(rawName: string) {
    const clean = rawName.trim();
    if (!clean) return;
    const found = consumableByName.get(clean.toLowerCase());
    const id = found?.id ?? clean;
    const name = found?.name ?? clean;
    const quote = lookupPrice(priceSheet, id, name);
    setEditLines((prev) => [
      ...prev,
      {
        itemId: id,
        name,
        quantity: 1,
        unitPrice: quote.price,
        priceKnown: quote.price !== null,
      },
    ]);
    setEditAddName("");
  }

  return (
    <div className="wl-history">
      {/* Top Ornate KPI Strip */}
      <section className="wl-hero wl-kpi-strip">
        <Corners />
        <div className="wl-kpi-cell">
          <div className="wl-kpi-title">Зафиксировано расходов</div>
          <div className="wl-kpi-val">
            <span>{formatExalted(expenses.historicalKnown, priceSheet)}</span>
            <CurrencyIcon name="Exalted Orb" />
          </div>
          <div className="wl-kpi-sub">По курсу на момент каждого шага</div>
        </div>
        <div className="wl-kpi-cell">
          <div className="wl-kpi-title">Выполнено шагов</div>
          <div className="wl-kpi-val gold">{expenses.stepsCount}</div>
          <div className="wl-kpi-sub pos">
            Шагов: {expenses.stepsCount}
          </div>
        </div>
        <div className="wl-kpi-cell">
          <div className="wl-kpi-title">По текущему курсу лиги</div>
          <div className="wl-kpi-val pos">
            {formatExalted(expenses.currentKnown, priceSheet)}
          </div>
          <div className="wl-kpi-sub">
            Лига {priceSheet.league || "локально"}
          </div>
        </div>
      </section>

      {/* Toolbar + Ledger Table */}
      <section className="panel wl-ledger-panel">
        <div className="wl-ledger-toolbar">
          <div className="wl-spent-chips">
            <span className="muted">Потрачено:</span>
            {expenses.quantities.length > 0 ? (
              expenses.quantities.map((q) => (
                <span key={q.itemId} className="wl-spent-chip">
                  {q.name} ×{q.quantity}
                </span>
              ))
            ) : (
              <span className="muted">пока нет записей</span>
            )}
          </div>
          {session.steps.length > 0 && (
            <div className="row small">
              <button
                type="button"
                className="btn"
                title="Откатить последний подтверждённый шаг и вернуть предыдущее состояние предмета"
                onClick={() => void onDispatch({ kind: "undo-step" })}
              >
                <Undo2 size={14} /> Отменить последний шаг
              </button>
              <button
                type="button"
                className="btn flat neg"
                onClick={() =>
                  void onDispatch({
                    kind: "reset",
                    keepGoal: true,
                    keepHistory: false,
                  })
                }
              >
                Очистить
              </button>
            </div>
          )}
        </div>

        {expenses.historicalMissing.length > 0 && (
          <div className="wl-ledger-warn">
            Без цены на момент подтверждения:{" "}
            {expenses.historicalMissing.join(", ")}
          </div>
        )}

        {session.steps.length === 0 ? (
          <div className="wl-ledger-empty muted">
            После ручного применения расходника обновите предмет (Alt+C или
            через «Импорт предмета») и подтвердите затраты.
          </div>
        ) : (
          <>
            <div className="wl-ledger-head">
              <span>Шаг</span>
              <span>Действие и результат</span>
              <span>Расходники</span>
              <span>Стоимость</span>
              <span className="wl-right">Действие</span>
            </div>

            <div className="wl-ledger-rows">
              {[...session.steps].reverse().map((st) => {
                const isEd = editingStep === st.operationId;
                const stepTotal = st.confirmed.reduce(
                  (sum, e) => sum + (e.unitPrice ?? 0) * e.quantity,
                  0,
                );
                const anyUnknown = st.confirmed.some((e) => !e.priceKnown);
                const affixDelta =
                  st.after.affixes.length - st.before.affixes.length;
                const resultNote =
                  st.before.rarity !== st.after.rarity
                    ? `${st.before.rarity} → ${st.after.rarity}`
                    : affixDelta > 0
                      ? `+${affixDelta} афф. (${st.after.affixes.length})`
                      : affixDelta < 0
                        ? `${affixDelta} афф. (${st.after.affixes.length})`
                        : `${st.after.rarity} · ${st.after.affixes.length} афф.`;
                return (
                  <div key={st.operationId} className="wl-ledger-row-wrap">
                    <div className="wl-ledger-row">
                      <div className="wl-ledger-seq">
                        <strong className="gold">#{st.seq}</strong>
                        <small className="muted">
                          {formatStepTime(st.createdAt)}
                        </small>
                      </div>
                      <div>
                        <div className="wl-ledger-action">{st.actionLabel}</div>
                        <div className="pos small">{resultNote}</div>
                      </div>
                      <div className="wl-ledger-items">
                        {st.confirmed.length > 0
                          ? st.confirmed
                              .map((e) => `${e.name} ×${e.quantity}`)
                              .join(", ")
                          : "Без расходов"}
                        {st.forecast && (
                          <div className="muted tiny">
                            прогноз шага:{" "}
                            {Math.round(st.forecast.stepChance * 100)}%
                          </div>
                        )}
                      </div>
                      <div className="gold wl-ledger-cost">
                        {formatExalted(stepTotal, priceSheet)}
                        {anyUnknown ? "+" : ""}
                      </div>
                      <div className="wl-right">
                        <button
                          type="button"
                          className="plain gold"
                          onClick={() => {
                            if (isEd) {
                              setEditingStep(null);
                            } else {
                              setEditingStep(st.operationId);
                              setEditLines(st.confirmed.map((e) => ({ ...e })));
                              setEditAddName("");
                            }
                          }}
                        >
                          {isEd ? "Закрыть" : "Изменить"}
                        </button>
                      </div>
                    </div>

                    {isEd && (
                      <div className="wl-ledger-editor">
                        <div className="wl-ledger-edit-items">
                          {editLines.map((line, idx) => (
                            <div
                              key={line.itemId + idx}
                              className="wl-stepper-item"
                            >
                              <span>{line.name}</span>
                              <button
                                type="button"
                                className="btn flat wl-step-btn"
                                onClick={() =>
                                  setEditLines((prev) =>
                                    prev.map((x, j) =>
                                      j === idx
                                        ? {
                                            ...x,
                                            quantity: Math.max(
                                              0,
                                              x.quantity - 1,
                                            ),
                                          }
                                        : x,
                                    ),
                                  )
                                }
                              >
                                −
                              </button>
                              <strong className="wl-step-qty">
                                {line.quantity}
                              </strong>
                              <button
                                type="button"
                                className="btn flat wl-step-btn"
                                onClick={() =>
                                  setEditLines((prev) =>
                                    prev.map((x, j) =>
                                      j === idx
                                        ? { ...x, quantity: x.quantity + 1 }
                                        : x,
                                    ),
                                  )
                                }
                              >
                                +
                              </button>
                            </div>
                          ))}
                          <div className="row small">
                            <input
                              list="craft-consumables-list"
                              placeholder="+ Расходник…"
                              style={{ width: 170, height: 30 }}
                              value={editAddName}
                              onChange={(e) => setEditAddName(e.target.value)}
                            />
                            <button
                              type="button"
                              className="btn flat wl-step-btn"
                              disabled={!editAddName.trim()}
                              onClick={() => addEditRow(editAddName)}
                            >
                              <Plus size={14} />
                            </button>
                          </div>
                        </div>
                        <button
                          type="button"
                          className="btn main"
                          onClick={() => {
                            const cleaned = editLines.filter(
                              (l) => l.quantity > 0,
                            );
                            void onDispatch({
                              kind: "edit-step",
                              operationId: st.operationId,
                              confirmed: cleaned,
                            });
                            setEditingStep(null);
                          }}
                        >
                          Сохранить
                        </button>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </section>
    </div>
  );
}
