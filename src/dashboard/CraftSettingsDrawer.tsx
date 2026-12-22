import { useEffect, useMemo, useState } from "react";
import { X } from "lucide-react";
import type { CraftSessionSnapshot } from "../model";

export type ConsumableEntry = { id: string; name: string; kind: string };

const COMMON_EXCLUSIONS = [
  ["Metadata/Items/Currency/CurrencyRerollRare", "Chaos Orb"],
  ["Metadata/Items/Currency/CurrencyFractureRare", "Fracturing Orb"],
  ["Metadata/Items/Currency/CurrencyRemoveMod", "Annulment"],
  ["Metadata/Items/Currency/OmenOnChaosLowestLevelMod", "Omen of Whittling"],
  ["Metadata/Items/Currency/CurrencyUpgradeToRare", "Orb of Alchemy"],
  ["Metadata/Items/Currency/CurrencyModValues", "Divine Orb"],
] as const;

export function CraftSettingsDrawer({
  snap,
  consumables,
  onDispatch,
  onClose,
}: {
  snap: CraftSessionSnapshot;
  consumables: ConsumableEntry[];
  onDispatch: (
    act: Parameters<typeof window.lens.craftSession>[0],
    replan?: boolean,
  ) => Promise<void>;
  onClose: () => void;
}) {
  const { session, priceSheet } = snap;
  const [basePriceDraft, setBasePriceDraft] = useState(
    session.basePrice !== undefined ? String(session.basePrice) : "",
  );
  const [missSalvageDraft, setMissSalvageDraft] = useState(
    session.missSalvage !== undefined ? String(session.missSalvage) : "",
  );
  const [budgetDraft, setBudgetDraft] = useState(
    session.limits.budget !== undefined ? String(session.limits.budget) : "",
  );
  const [showOtherExclude, setShowOtherExclude] = useState(false);
  const [excludePick, setExcludePick] = useState("");
  const [showCapForm, setShowCapForm] = useState(false);
  const [capName, setCapName] = useState("");
  const [capQty, setCapQty] = useState("");
  const [manualName, setManualName] = useState("");
  const [manualPrice, setManualPrice] = useState("");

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
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);

  const consumableByName = useMemo(
    () => new Map(consumables.map((c) => [c.name.toLowerCase(), c])),
    [consumables],
  );
  const consumableById = useMemo(
    () => new Map(consumables.map((c) => [c.id, c])),
    [consumables],
  );

  function toggleExclusion(id: string) {
    const exists = session.limits.excludedConsumables.includes(id);
    const next = exists
      ? session.limits.excludedConsumables.filter((x) => x !== id)
      : [...session.limits.excludedConsumables, id];
    void onDispatch(
      {
        kind: "update",
        patch: { limits: { ...session.limits, excludedConsumables: next } },
      },
      true,
    );
  }

  const customExclusions = session.limits.excludedConsumables.filter(
    (id) => !COMMON_EXCLUSIONS.some(([cid]) => cid === id),
  );
  const capEntries = Object.entries(session.limits.consumableCaps ?? {});
  const manualEntries = Object.entries(session.manualPrices ?? {});

  return (
    <div className="wl-drawer-layer" role="dialog" aria-label="Цены и правила">
      <div className="wl-drawer-backdrop" onClick={onClose} />
      <aside className="wl-drawer wl-scroll">
        <div className="wl-drawer-head">
          <div>
            <h3 className="wl-serif-h3">Цены и правила</h3>
            <p className="muted small">
              Лига: {priceSheet.league || "локально без Trade"}
            </p>
          </div>
          <button
            type="button"
            className="btn flat wl-icon-btn"
            aria-label="Закрыть"
            onClick={onClose}
          >
            <X size={16} />
          </button>
        </div>

        {/* Group 1: Economy */}
        <div className="wl-drawer-section">
          <div className="wl-drawer-label">1. Экономика крафта</div>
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
                void onDispatch(
                  {
                    kind: "update",
                    patch: {
                      basePrice:
                        val !== undefined && Number.isFinite(val) && val >= 0
                          ? val
                          : undefined,
                    },
                  },
                  true,
                );
              }}
            />
          </label>
          <div className="wl-drawer-grid2">
            <label>
              Бюджет (Ex, опц.)
              <input
                type="number"
                min={1}
                step="any"
                placeholder="Без лимита"
                value={budgetDraft}
                onChange={(e) => setBudgetDraft(e.target.value)}
                onBlur={() => {
                  const val = budgetDraft.trim()
                    ? Number(budgetDraft)
                    : undefined;
                  void onDispatch(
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
            <label>
              Выручка с промаха
              <input
                type="number"
                min={0}
                step="any"
                placeholder="0 Ex"
                value={missSalvageDraft}
                onChange={(e) => setMissSalvageDraft(e.target.value)}
                onBlur={() => {
                  const val = missSalvageDraft.trim()
                    ? Number(missSalvageDraft)
                    : undefined;
                  void onDispatch(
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
          </div>
        </div>

        {/* Group 2: Exclusions & Stash Caps */}
        <div className="wl-drawer-section">
          <div className="wl-drawer-label">2. Исключения и лимиты</div>
          <small className="muted">
            Нажмите, чтобы исключить валюту из расчёта:
          </small>
          <div className="wl-chip-wrap">
            {COMMON_EXCLUSIONS.map(([id, label]) => {
              const excluded =
                session.limits.excludedConsumables.includes(id);
              return (
                <button
                  key={id}
                  type="button"
                  className={"wl-excl-pill" + (excluded ? " excluded" : "")}
                  aria-pressed={excluded}
                  onClick={() => toggleExclusion(id)}
                >
                  {label}
                </button>
              );
            })}
            {customExclusions.map((id) => (
              <button
                key={id}
                type="button"
                className="wl-excl-pill excluded"
                aria-pressed={true}
                onClick={() => toggleExclusion(id)}
              >
                {consumableById.get(id)?.name ?? id} ✕
              </button>
            ))}
            <button
              type="button"
              className="wl-excl-pill add"
              onClick={() => setShowOtherExclude((v) => !v)}
            >
              + Другой…
            </button>
          </div>

          {showOtherExclude && (
            <div className="row small">
              <input
                list="craft-consumables-list"
                placeholder="Омен / сфера / сущность…"
                value={excludePick}
                onChange={(e) => setExcludePick(e.target.value)}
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
                  if (!session.limits.excludedConsumables.includes(id)) {
                    toggleExclusion(id);
                  }
                  setExcludePick("");
                  setShowOtherExclude(false);
                }}
              >
                OK
              </button>
            </div>
          )}

          <div className="wl-subblock">
            <small className="muted">Запас валюты:</small>
            <div className="wl-chip-wrap">
              {capEntries.map(([id, qty]) => (
                <button
                  key={id}
                  type="button"
                  className="wl-cap-pill"
                  onClick={() => {
                    const next = { ...session.limits.consumableCaps };
                    delete next[id];
                    void onDispatch(
                      {
                        kind: "update",
                        patch: {
                          limits: { ...session.limits, consumableCaps: next },
                        },
                      },
                      true,
                    );
                  }}
                >
                  {consumableById.get(id)?.name ?? id} ≤ {qty} ✕
                </button>
              ))}
              <button
                type="button"
                className="wl-cap-pill ghost"
                onClick={() => setShowCapForm((v) => !v)}
              >
                + Задать лимит
              </button>
            </div>
            {showCapForm && (
              <div className="row small" style={{ marginTop: 8 }}>
                <input
                  list="craft-consumables-list"
                  placeholder="Расходник"
                  value={capName}
                  onChange={(e) => setCapName(e.target.value)}
                />
                <input
                  type="number"
                  min={0}
                  max={999}
                  placeholder="Шт."
                  style={{ width: 72 }}
                  value={capQty}
                  onChange={(e) => setCapQty(e.target.value)}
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
                    void onDispatch(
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
                    setShowCapForm(false);
                  }}
                >
                  OK
                </button>
              </div>
            )}
          </div>
        </div>

        {/* Group 3: Calculation Rules & Manual Prices */}
        <div className="wl-drawer-section">
          <div className="wl-drawer-label">3. Правила и цены</div>
          <label className="wl-check">
            <input
              type="checkbox"
              checked={session.limits.allowRestart}
              onChange={(e) =>
                void onDispatch(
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
            <span>
              Разрешить перезапуск на новой базе (выкл. для уникальной
              заготовки)
            </span>
          </label>
          <label className="wl-check">
            <input
              type="checkbox"
              checked={session.limits.allowIntervalWeights ?? true}
              onChange={(e) =>
                void onDispatch(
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
            <span>Интервальная оценка весов</span>
          </label>
          <label className="wl-check muted">
            <input
              type="checkbox"
              checked={!!session.limits.includeLegacyConsumables}
              onChange={(e) =>
                void onDispatch(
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
            <span>Включить устаревшие омены (Standard)</span>
          </label>

          <div className="row small" style={{ marginTop: 6 }}>
            <input
              list="craft-consumables-list"
              placeholder="Своя цена (напр. Chaos Orb)"
              value={manualName}
              onChange={(e) => setManualName(e.target.value)}
            />
            <input
              type="number"
              min={0}
              step="any"
              placeholder="Ex"
              style={{ width: 70 }}
              value={manualPrice}
              onChange={(e) => setManualPrice(e.target.value)}
            />
            <button
              type="button"
              className="btn"
              disabled={!manualName.trim() || !manualPrice.trim()}
              onClick={() => {
                const v = Number(manualPrice);
                if (!Number.isFinite(v) || v < 0) return;
                void onDispatch(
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
              OK
            </button>
          </div>
          {manualEntries.length > 0 && (
            <div className="wl-chip-wrap">
              {manualEntries.map(([name, val]) => (
                <button
                  key={name}
                  type="button"
                  className="wl-cap-pill"
                  onClick={() => {
                    const next = { ...session.manualPrices };
                    delete next[name];
                    void onDispatch(
                      { kind: "update", patch: { manualPrices: next } },
                      true,
                    );
                  }}
                >
                  {name}: {val} Ex ✕
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="wl-drawer-foot">
          <button type="button" className="btn main" onClick={onClose}>
            Готово
          </button>
        </div>
      </aside>
    </div>
  );
}
