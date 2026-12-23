import { useMemo, useState } from "react";
import {
  ArrowDown,
  ArrowUp,
  Copy,
  Download,
  FlaskConical,
  GitBranch,
  Play,
  Plus,
  ShieldAlert,
  Trash2,
} from "lucide-react";
import type { CraftSessionSnapshot } from "../model";
import { formatExalted } from "../craft/pricing.mts";
import type {
  SimBranch,
  SimCondition,
  SimScriptResult,
  SimScriptStep,
} from "../craft/simulator.mts";
import type { ConsumableEntry } from "./CraftSettingsDrawer";
import { CurrencyIcon } from "../Currency";

function pct(v: number) {
  if (v > 0 && v < 0.001) return (v * 100).toFixed(3) + "%";
  return (v * 100).toFixed(v < 0.1 && v > 0 ? 1 : 0) + "%";
}

function fmtNum(v: number) {
  if (v === 0) return "0";
  if (v < 0.01) return v.toFixed(3);
  if (v < 10) return v.toFixed(2).replace(/\.?0+$/, "");
  return v.toFixed(1).replace(/\.0$/, "");
}

function newStepId() {
  return "st-" + Math.random().toString(36).slice(2, 9);
}

function defaultActionStep(defaultOrbId: string): SimScriptStep {
  return {
    id: newStepId(),
    kind: "action",
    actionId: defaultOrbId,
    omens: [],
    condition: { kind: "goal_met" },
    thenBranch: { kind: "stop_success" },
    elseBranch: { kind: "next" },
    onUnavailable: { kind: "stop_fail" },
  };
}

function defaultBranchStep(): SimScriptStep {
  return {
    id: newStepId(),
    kind: "branch",
    omens: [],
    condition: { kind: "goal_met" },
    thenBranch: { kind: "stop_success" },
    elseBranch: { kind: "restart" },
    onUnavailable: { kind: "stop_fail" },
  };
}

function branchValue(b: SimBranch): string {
  return b.kind === "goto" ? `goto:${b.stepIndex}` : b.kind;
}

function parseBranch(v: string): SimBranch {
  if (v.startsWith("goto:")) {
    const idx = Number(v.slice(5));
    return { kind: "goto", stepIndex: Number.isFinite(idx) ? idx : 0 };
  }
  switch (v) {
    case "next":
    case "repeat":
    case "stop_success":
    case "stop_fail":
    case "restart":
      return { kind: v };
    default:
      return { kind: "next" };
  }
}

export function CraftSimulatorTab({
  snap,
  consumables,
  goalLabels,
}: {
  snap: CraftSessionSnapshot;
  consumables: ConsumableEntry[];
  goalLabels: string[];
}) {
  const { session, comparison, priceSheet } = snap;
  const activePlan =
    comparison?.byStrategy[session.selectedStrategy] ??
    comparison?.recommended[0];

  const { actionConsumables, omenConsumables, byId, byName } = useMemo(() => {
    const actions: ConsumableEntry[] = [];
    const omens: ConsumableEntry[] = [];
    const idMap = new Map<string, ConsumableEntry>();
    const nameMap = new Map<string, ConsumableEntry>();
    for (const c of consumables) {
      idMap.set(c.id, c);
      nameMap.set(c.name.toLowerCase(), c);
      if (c.kind === "omen" || /^Omen of /i.test(c.name)) {
        omens.push(c);
      } else {
        actions.push(c);
      }
    }
    return {
      actionConsumables: actions,
      omenConsumables: omens,
      byId: idMap,
      byName: nameMap,
    };
  }, [consumables]);

  const fallbackOrbId = useMemo(() => {
    return (
      byName.get("chaos orb")?.id ??
      byName.get("exalted orb")?.id ??
      actionConsumables[0]?.id ??
      ""
    );
  }, [byName, actionConsumables]);

  const [steps, setSteps] = useState<SimScriptStep[]>(() => [
    defaultActionStep(fallbackOrbId),
  ]);
  const [runs, setRuns] = useState<number>(500);
  const [maxActions, setMaxActions] = useState<number>(80);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<SimScriptResult | null>(null);

  function updateStep(idx: number, patch: Partial<SimScriptStep>) {
    setSteps((prev) => prev.map((s, i) => (i === idx ? { ...s, ...patch } : s)));
  }

  function updateCondition(idx: number, patch: Partial<SimCondition>) {
    setSteps((prev) =>
      prev.map((s, i) =>
        i === idx ? { ...s, condition: { ...s.condition, ...patch } } : s,
      ),
    );
  }

  function moveStep(idx: number, dir: -1 | 1) {
    const to = idx + dir;
    if (to < 0 || to >= steps.length) return;
    setSteps((prev) => {
      const next = [...prev];
      const [moved] = next.splice(idx, 1);
      next.splice(to, 0, moved);
      return next;
    });
  }

  function duplicateStep(idx: number) {
    setSteps((prev) => {
      const src = prev[idx];
      if (!src) return prev;
      const copy: SimScriptStep = {
        ...src,
        id: newStepId(),
        omens: [...src.omens],
        condition: { ...src.condition },
      };
      const next = [...prev];
      next.splice(idx + 1, 0, copy);
      return next;
    });
  }

  function removeStep(idx: number) {
    setSteps((prev) => prev.filter((_, i) => i !== idx));
  }

  function loadFromPlan() {
    if (!activePlan) return;
    const built: SimScriptStep[] = [];
    const preview = activePlan.stepsPreview ?? [];
    if (preview.length > 0) {
      for (let i = 0; i < preview.length; i++) {
        const entry = preview[i];
        const parts = entry.step.split(" + ").map((x) => x.trim());
        const main = byName.get(parts[0].toLowerCase());
        const omens = parts
          .slice(1)
          .map((p) => byName.get(p.toLowerCase())?.id)
          .filter((id): id is string => Boolean(id));
        const isLast = i === preview.length - 1;
        built.push({
          id: newStepId(),
          kind: "action",
          actionId:
            (i === 0 ? activePlan.nextStep.actionId : undefined) ??
            main?.id ??
            fallbackOrbId,
          omens:
            i === 0 && activePlan.nextStep.omens.length > 0
              ? [...activePlan.nextStep.omens]
              : omens,
          condition: isLast ? { kind: "goal_met" } : { kind: "always" },
          thenBranch: isLast ? { kind: "stop_success" } : { kind: "next" },
          elseBranch: isLast ? { kind: "stop_fail" } : { kind: "next" },
          onUnavailable: { kind: "stop_fail" },
        });
      }
    } else if (activePlan.nextStep.actionId) {
      built.push({
        id: newStepId(),
        kind: "action",
        actionId: activePlan.nextStep.actionId,
        omens: [...activePlan.nextStep.omens],
        condition: { kind: "goal_met" },
        thenBranch: { kind: "stop_success" },
        elseBranch: { kind: "repeat" },
        onUnavailable: { kind: "stop_fail" },
      });
    }
    if (built.length > 0) {
      setSteps(built);
      setResult(null);
      setError("");
    }
  }

  async function runSim(customRuns?: number) {
    if (steps.length === 0) {
      setError("Добавьте хотя бы один шаг.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const res = await window.lens.craft({
        kind: "simulate-script",
        item: session.item,
        goal: session.goal,
        steps,
        priceSheet,
        runs: customRuns ?? runs,
        maxActionsPerRun: maxActions,
        seed: (Date.now() ^ Math.floor(Math.random() * 1e9)) & 0x7fffffff,
        includeLegacy: session.limits.includeLegacyConsumables,
      });
      if (res.kind === "simulate-script") {
        setResult(res);
      }
    } catch (e) {
      setError(String(e).replace(/^.*Error:\s*/, ""));
    } finally {
      setBusy(false);
    }
  }

  const statsByStepId = useMemo(() => {
    const m = new Map<string, SimScriptResult["stepStats"][number]>();
    if (result) {
      for (const st of result.stepStats) m.set(st.stepId, st);
    }
    return m;
  }, [result]);

  return (
    <div className="wl-sim-col">
      {/* Top Control Panel */}
      <section className="panel wl-sim-bar">
        <div className="wl-sec-head">
          <div>
            <h3 className="wl-serif-h3">Симулятор крафта</h3>
            <small className="muted">
              Соберите последовательность сфер, оменов и условий — прогон
              покажет вероятности, цену и статистику по каждому шагу.
            </small>
          </div>
          <div className="row wrap">
            {activePlan && (
              <button
                type="button"
                className="btn flat wl-sm-btn"
                onClick={loadFromPlan}
              >
                <Download size={13} /> Взять из плана
              </button>
            )}
            <button
              type="button"
              className="btn flat wl-sm-btn"
              onClick={() =>
                setSteps((prev) => [...prev, defaultActionStep(fallbackOrbId)])
              }
            >
              <Plus size={13} /> Шаг
            </button>
            <button
              type="button"
              className="btn flat wl-sm-btn"
              onClick={() =>
                setSteps((prev) => [...prev, defaultBranchStep()])
              }
            >
              <GitBranch size={13} /> Условие
            </button>
          </div>
        </div>

        <div className="wl-sim-controls">
          <div className="wl-sim-ctrl-group">
            <span className="muted small">Прогонов:</span>
            {[200, 500, 1000, 3000].map((n) => (
              <button
                key={n}
                type="button"
                className={"wl-strat-pill" + (runs === n ? " active" : "")}
                onClick={() => setRuns(n)}
              >
                {n}
              </button>
            ))}
          </div>
          <label className="row small wl-sim-limit">
            <span>Лимит кликов:</span>
            <input
              type="number"
              min={5}
              max={500}
              value={maxActions}
              onChange={(e) =>
                setMaxActions(
                  Math.max(5, Math.min(500, e.target.valueAsNumber || 80)),
                )
              }
            />
          </label>
          <div className="row wrap right">
            <button
              type="button"
              className="btn flat wl-sm-btn"
              disabled={busy || steps.length === 0}
              onClick={() => void runSim(1)}
              title="Прогнать 1 случайную попытку с подробным пошаговым логом"
            >
              <FlaskConical size={13} /> 1 прогон
            </button>
            <button
              type="button"
              className="btn main wl-sm-btn"
              disabled={busy || steps.length === 0}
              onClick={() => void runSim()}
            >
              <Play size={13} />{" "}
              {busy ? "Симуляция…" : `Запустить (${runs})`}
            </button>
          </div>
        </div>

        {error && (
          <div className="wl-warn-list">
            <div className="wl-warn-item">
              <ShieldAlert size={13} className="wl-warn-icon" />
              <span>{error}</span>
            </div>
          </div>
        )}
      </section>

      {/* Step Builder with Inline Per-Step Statistics */}
      <div className="wl-sim-steps">
        {steps.map((st, idx) => {
          const stat = statsByStepId.get(st.id);
          const actInfo = st.actionId ? byId.get(st.actionId) : undefined;
          return (
            <section key={st.id} className="panel wl-sim-step">
              <div className="wl-sim-step-head">
                <span className="wl-tl-num">{idx + 1}</span>
                {st.kind === "action" ? (
                  <div className="wl-sim-action-pick">
                    {actInfo && <CurrencyIcon name={actInfo.name} size={20} />}
                    <select
                      aria-label={`Валюта для шага ${idx + 1}`}
                      value={st.actionId ?? ""}
                      onChange={(e) =>
                        updateStep(idx, { actionId: e.target.value })
                      }
                    >
                      <option value="">— Выберите сферу / эссенцию —</option>
                      {actionConsumables.map((c) => (
                        <option key={c.id} value={c.id}>
                          {c.name}
                        </option>
                      ))}
                    </select>
                  </div>
                ) : (
                  <span className="craft-badge">
                    <GitBranch size={12} /> Проверка условия (без трат)
                  </span>
                )}

                <div className="wl-sim-step-tools">
                  <button
                    type="button"
                    className="plain muted"
                    title="Выше"
                    disabled={idx === 0}
                    onClick={() => moveStep(idx, -1)}
                  >
                    <ArrowUp size={14} />
                  </button>
                  <button
                    type="button"
                    className="plain muted"
                    title="Ниже"
                    disabled={idx === steps.length - 1}
                    onClick={() => moveStep(idx, 1)}
                  >
                    <ArrowDown size={14} />
                  </button>
                  <button
                    type="button"
                    className="plain muted"
                    title="Дублировать шаг"
                    onClick={() => duplicateStep(idx)}
                  >
                    <Copy size={13} />
                  </button>
                  <button
                    type="button"
                    className="plain muted wl-proj-del"
                    title="Удалить шаг"
                    onClick={() => removeStep(idx)}
                  >
                    <Trash2 size={14} />
                  </button>
                </div>
              </div>

              {/* Omens Row for Action Steps */}
              {st.kind === "action" && (
                <div className="wl-sim-omens">
                  {st.omens.map((oid) => {
                    const oName = byId.get(oid)?.name ?? oid;
                    return (
                      <span key={oid} className="wl-sim-omen-chip">
                        <CurrencyIcon name={oName} size={14} />
                        <span>{oName}</span>
                        <button
                          type="button"
                          className="plain"
                          aria-label={`Убрать ${oName}`}
                          onClick={() =>
                            updateStep(idx, {
                              omens: st.omens.filter((x) => x !== oid),
                            })
                          }
                        >
                          ×
                        </button>
                      </span>
                    );
                  })}
                  <select
                    aria-label={`Добавить омен к шагу ${idx + 1}`}
                    className="wl-sim-omen-add"
                    value=""
                    onChange={(e) => {
                      const oid = e.target.value;
                      if (oid && !st.omens.includes(oid)) {
                        updateStep(idx, { omens: [...st.omens, oid] });
                      }
                    }}
                  >
                    <option value="">+ Добавить омен…</option>
                    {omenConsumables.map((o) => (
                      <option key={o.id} value={o.id}>
                        {o.name}
                      </option>
                    ))}
                  </select>
                </div>
              )}

              {/* Condition & Branching Controls */}
              <div className="wl-sim-logic">
                <div className="wl-sim-cond-row">
                  <span className="wl-sim-kw">Если</span>
                  {st.condition.kind !== "always" && (
                    <button
                      type="button"
                      className={
                        "wl-strat-pill wl-sim-not" +
                        (st.condition.negate ? " active" : "")
                      }
                      title="Инвертировать условие (НЕ)"
                      onClick={() =>
                        updateCondition(idx, { negate: !st.condition.negate })
                      }
                    >
                      НЕ
                    </button>
                  )}
                  <select
                    aria-label={`Условие шага ${idx + 1}`}
                    value={st.condition.kind}
                    onChange={(e) => {
                      const kind = e.target.value as SimCondition["kind"];
                      updateCondition(idx, {
                        kind,
                        negate: kind === "always" ? false : st.condition.negate,
                        groupIndex: kind === "goal_group_met" ? 0 : undefined,
                        value:
                          kind === "goal_hits_at_least" ||
                          kind === "affix_count_at_least" ||
                          kind === "prefix_count_at_least" ||
                          kind === "suffix_count_at_least"
                            ? 1
                            : undefined,
                        rarity: kind === "rarity_is" ? "Rare" : undefined,
                      });
                    }}
                  >
                    <option value="always">Всегда (без проверки)</option>
                    <option value="goal_met">Вся цель достигнута</option>
                    {goalLabels.length > 0 && (
                      <option value="goal_group_met">
                        Поймано конкретное условие цели
                      </option>
                    )}
                    <option value="goal_hits_at_least">
                      Выполнено ≥ N обязательных условий
                    </option>
                    <option value="rarity_is">Редкость предмета = …</option>
                    <option value="open_prefix">Есть свободный префикс</option>
                    <option value="open_suffix">Есть свободный суффикс</option>
                    <option value="affix_count_at_least">
                      Всего свойств ≥ N
                    </option>
                    <option value="prefix_count_at_least">
                      Префиксов ≥ N
                    </option>
                    <option value="suffix_count_at_least">
                      Суффиксов ≥ N
                    </option>
                    <option value="has_fractured">
                      Предмет закреплён (Fractured)
                    </option>
                    <option value="has_desecrated">Есть Desecrated мод</option>
                    <option value="corrupted">Предмет Corrupted</option>
                  </select>

                  {st.condition.kind === "goal_group_met" && (
                    <select
                      value={st.condition.groupIndex ?? 0}
                      onChange={(e) =>
                        updateCondition(idx, {
                          groupIndex: Number(e.target.value) || 0,
                        })
                      }
                    >
                      {goalLabels.map((lbl, gi) => (
                        <option key={gi} value={gi}>
                          #{gi + 1}: {lbl}
                        </option>
                      ))}
                    </select>
                  )}

                  {(st.condition.kind === "goal_hits_at_least" ||
                    st.condition.kind === "affix_count_at_least" ||
                    st.condition.kind === "prefix_count_at_least" ||
                    st.condition.kind === "suffix_count_at_least") && (
                    <input
                      type="number"
                      min={1}
                      max={6}
                      className="wl-sim-num-in"
                      value={st.condition.value ?? 1}
                      onChange={(e) =>
                        updateCondition(idx, {
                          value: Math.max(
                            1,
                            Math.min(6, e.target.valueAsNumber || 1),
                          ),
                        })
                      }
                    />
                  )}

                  {st.condition.kind === "rarity_is" && (
                    <select
                      className="wl-sim-rarity-in"
                      value={st.condition.rarity ?? "Rare"}
                      onChange={(e) =>
                        updateCondition(idx, {
                          rarity: e.target.value as "Normal" | "Magic" | "Rare",
                        })
                      }
                    >
                      <option value="Normal">Normal</option>
                      <option value="Magic">Magic</option>
                      <option value="Rare">Rare</option>
                    </select>
                  )}
                </div>

                <div className="wl-sim-branches-grid">
                  <label className="wl-sim-br-field">
                    <span className="pos">То →</span>
                    <select
                      value={branchValue(st.thenBranch)}
                      onChange={(e) =>
                        updateStep(idx, {
                          thenBranch: parseBranch(e.target.value),
                        })
                      }
                    >
                      <option value="next">Следующий шаг</option>
                      <option value="repeat">Повторить этот шаг</option>
                      <option value="stop_success">Стоп (успех)</option>
                      <option value="stop_fail">Стоп (тупик)</option>
                      <option value="restart">Новая база (рестарт)</option>
                      {steps.map((_, j) => (
                        <option key={j} value={`goto:${j}`}>
                          Перейти к шагу {j + 1}
                        </option>
                      ))}
                    </select>
                  </label>

                  {st.condition.kind !== "always" && (
                    <label className="wl-sim-br-field">
                      <span className="neg">Иначе →</span>
                      <select
                        value={branchValue(st.elseBranch)}
                        onChange={(e) =>
                          updateStep(idx, {
                            elseBranch: parseBranch(e.target.value),
                          })
                        }
                      >
                        <option value="repeat">Повторить этот шаг</option>
                        <option value="next">Следующий шаг</option>
                        <option value="restart">Новая база (рестарт)</option>
                        <option value="stop_fail">Стоп (тупик)</option>
                        <option value="stop_success">Стоп (успех)</option>
                        {steps.map((_, j) => (
                          <option key={j} value={`goto:${j}`}>
                            Перейти к шагу {j + 1}
                          </option>
                        ))}
                      </select>
                    </label>
                  )}

                  {st.kind === "action" && (
                    <label className="wl-sim-br-field">
                      <span className="muted">Если недоступно →</span>
                      <select
                        value={branchValue(st.onUnavailable)}
                        onChange={(e) =>
                          updateStep(idx, {
                            onUnavailable: parseBranch(e.target.value),
                          })
                        }
                      >
                        <option value="stop_fail">Стоп (тупик)</option>
                        <option value="next">Пропустить (след. шаг)</option>
                        <option value="restart">Новая база (рестарт)</option>
                      </select>
                    </label>
                  )}
                </div>
              </div>

              {/* Per-Step Statistics Strip */}
              {stat && (
                <div className="wl-sim-step-stats">
                  <div className="wl-sim-stat-bar-wrap">
                    <div
                      className="wl-sim-stat-bar"
                      style={{
                        width: `${Math.min(100, Math.round(stat.costShare * 100))}%`,
                      }}
                    />
                  </div>
                  <div className="wl-sim-stat-pills">
                    <span
                      className="wl-sim-stat-pill"
                      title={`Достигнут в ${stat.reachedRuns} из ${result?.runs ?? 0} прогонов`}
                    >
                      Дошли: <strong>{pct(stat.reachedRate)}</strong>
                    </span>
                    <span
                      className="wl-sim-stat-pill"
                      title={`Всего кликов: ${stat.executions}. В среднем при достижении шага: ${fmtNum(stat.avgExecutionsWhenReached)}`}
                    >
                      Кликов/прогон:{" "}
                      <strong>{fmtNum(stat.avgExecutionsPerRun)}</strong>
                      {stat.reachedRuns > 0 && stat.reachedRate < 0.999 && (
                        <small className="muted">
                          {" "}
                          (при входе: {fmtNum(stat.avgExecutionsWhenReached)})
                        </small>
                      )}
                    </span>
                    {st.condition.kind !== "always" && stat.appliedCount > 0 && (
                      <span
                        className="wl-sim-stat-pill"
                        title={`Условие сработало ${stat.conditionTrueCount} из ${stat.appliedCount} раз`}
                      >
                        «То»:{" "}
                        <strong className="gold">
                          {pct(stat.conditionTrueRate)}
                        </strong>
                      </span>
                    )}
                    {stat.avgCostPerRun > 0 && (
                      <span className="wl-sim-stat-pill">
                        Ср. цена:{" "}
                        <strong className="gold">
                          {formatExalted(stat.avgCostPerRun, priceSheet)}
                        </strong>{" "}
                        <small className="muted">
                          ({pct(stat.costShare)})
                        </small>
                      </span>
                    )}
                    {stat.goalMetAtStepRuns > 0 && (
                      <span className="wl-sim-stat-pill pos">
                        ✓ Успех:{" "}
                        <strong>
                          {pct(stat.goalMetAtStepRuns / (result?.runs || 1))}
                        </strong>
                      </span>
                    )}
                    {stat.failedAtStepRuns > 0 && (
                      <span className="wl-sim-stat-pill neg">
                        ✗ Тупик:{" "}
                        <strong>
                          {pct(stat.failedAtStepRuns / (result?.runs || 1))}
                        </strong>
                      </span>
                    )}
                    {stat.restartsAtStep > 0 && (
                      <span className="wl-sim-stat-pill gold">
                        ↻ Рестартов:{" "}
                        <strong>
                          {fmtNum(stat.restartsAtStep / (result?.runs || 1))}
                        </strong>
                      </span>
                    )}
                    {stat.unavailableCount > 0 && (
                      <span className="wl-sim-stat-pill neg">
                        Неприменимо: <strong>{stat.unavailableCount}</strong>
                      </span>
                    )}
                  </div>
                </div>
              )}
            </section>
          );
        })}
      </div>

      {/* Overall Simulation Results */}
      {result && (
        <>
          <section className="wl-hero wl-summary-hero">
            <div className="wl-sec-head">
              <h3 className="wl-serif-h3">
                Итоги симуляции ({result.runs} прогонов)
              </h3>
              <small className="muted">{result.elapsedMs} мс</small>
            </div>

            <div className="wl-sim-kpis">
              <div className="wl-hero-kpi">
                <div className="wl-kpi-title">Успех</div>
                <div
                  className={
                    "wl-hero-kpi-val " + (result.successRate > 0 ? "pos" : "neg")
                  }
                >
                  {pct(result.successRate)}
                </div>
                <div className="wl-kpi-sub">
                  с 1-й базы: {pct(result.firstBaseSuccessRate)} · тупик:{" "}
                  {pct(result.failRate)}
                </div>
              </div>
              <div className="wl-hero-kpi">
                <div className="wl-kpi-title">Цена за 1 успех</div>
                <div className="wl-hero-kpi-val gold">
                  {result.expectedCostPerSuccess !== null
                    ? formatExalted(result.expectedCostPerSuccess, priceSheet)
                    : "—"}
                </div>
                <div className="wl-kpi-sub">
                  ср. прогон: {formatExalted(result.avgCost, priceSheet)}
                </div>
              </div>
              <div className="wl-hero-kpi">
                <div className="wl-kpi-title">Медиана / P90</div>
                <div className="wl-hero-kpi-val">
                  {formatExalted(result.p50Cost, priceSheet)}
                </div>
                <div className="wl-kpi-sub">
                  P90: {formatExalted(result.p90Cost, priceSheet)}
                </div>
              </div>
              <div className="wl-hero-kpi">
                <div className="wl-kpi-title">Кликов / рестартов</div>
                <div className="wl-hero-kpi-val">
                  {fmtNum(result.avgActions)}
                </div>
                <div className="wl-kpi-sub">
                  рестартов: {fmtNum(result.avgRestarts)}
                  {result.limitRuns > 0
                    ? ` · лимит: ${pct(result.limitRate)}`
                    : ""}
                </div>
              </div>
            </div>

            {result.missingPriceItems.length > 0 && (
              <div className="wl-warn-list">
                <div className="wl-warn-item">
                  <ShieldAlert size={13} className="wl-warn-icon" />
                  <span>
                    Нет цен для: {result.missingPriceItems.join(", ")} (в расчёте
                    учтены как 0).
                  </span>
                </div>
              </div>
            )}
          </section>

          {/* Per-Step Statistics Comparison Table */}
          {result.stepStats.length > 0 && (
            <section className="panel wl-sim-table-card">
              <h3 className="wl-serif-h3">Статистика по каждому шагу</h3>
              <div className="wl-sim-table-wrap">
                <table className="wl-sim-table">
                  <thead>
                    <tr>
                      <th>Шаг</th>
                      <th>Дошли</th>
                      <th>Кликов</th>
                      <th>«То» %</th>
                      <th>Тупик / Рестарт</th>
                      <th>Ср. цена</th>
                      <th>Доля цены</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.stepStats.map((st) => {
                      const def = steps[st.stepIndex];
                      const title =
                        def?.kind === "action"
                          ? (def.actionId
                              ? byId.get(def.actionId)?.name ?? def.actionId
                              : "—") +
                            (def.omens.length
                              ? ` + ${def.omens.length} ом.`
                              : "")
                          : "Проверка условия";
                      return (
                        <tr key={st.stepId}>
                          <td>
                            <strong>#{st.stepIndex + 1}</strong> {title}
                          </td>
                          <td className="mono">{pct(st.reachedRate)}</td>
                          <td className="mono">
                            {fmtNum(st.avgExecutionsPerRun)}
                          </td>
                          <td className="mono gold">
                            {def?.condition.kind === "always"
                              ? "—"
                              : pct(st.conditionTrueRate)}
                          </td>
                          <td className="mono">
                            {st.failedAtStepRuns > 0 ? (
                              <span className="neg">
                                ✗ {pct(st.failedAtStepRuns / result.runs)}
                              </span>
                            ) : st.restartsAtStep > 0 ? (
                              <span className="gold">
                                ↻ {fmtNum(st.restartsAtStep / result.runs)}
                              </span>
                            ) : (
                              "—"
                            )}
                          </td>
                          <td className="mono gold">
                            {formatExalted(st.avgCostPerRun, priceSheet)}
                          </td>
                          <td className="mono">{pct(st.costShare)}</td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Consumables Usage Table */}
          {result.consumableUsage.length > 0 && (
            <section className="panel wl-sim-table-card">
              <h3 className="wl-serif-h3">Средний расход валюты и баз</h3>
              <div className="wl-sim-table-wrap">
                <table className="wl-sim-table">
                  <thead>
                    <tr>
                      <th>Расходник</th>
                      <th>На 1 прогон</th>
                      <th>На 1 успех</th>
                      <th>Цена шт.</th>
                      <th>Ср. затраты</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.consumableUsage.map((c) => (
                      <tr key={c.id}>
                        <td>
                          <span className="row small">
                            <CurrencyIcon name={c.name} size={16} />
                            <span>{c.name}</span>
                          </span>
                        </td>
                        <td className="mono">{fmtNum(c.avgPerRun)}</td>
                        <td className="mono">
                          {c.avgPerSuccess !== null
                            ? fmtNum(c.avgPerSuccess)
                            : "—"}
                        </td>
                        <td className="mono muted">
                          {c.unitPrice !== null
                            ? formatExalted(c.unitPrice, priceSheet)
                            : "?"}
                        </td>
                        <td className="mono gold">
                          {formatExalted(c.avgCostPerRun, priceSheet)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}

          {/* Sample Trace Log */}
          {result.sampleTrace.length > 0 && (
            <details className="panel wl-details" open={result.runs === 1}>
              <summary>
                Пример прогона ({result.sampleTrace.length} шагов ·{" "}
                {result.sampleOutcome === "success"
                  ? "Успех"
                  : result.sampleOutcome === "fail"
                    ? "Тупик"
                    : "Лимит кликов"}
                )
              </summary>
              <div className="wl-details-body">
                <ol className="wl-sim-trace">
                  {result.sampleTrace.map((t) => (
                    <li key={t.index} className="wl-sim-trace-row">
                      <span className="mono muted">#{t.index}</span>
                      <div className="grow min-w-0">
                        <div className="row wrap">
                          <strong>
                            Шаг {t.stepIndex + 1}
                            {t.actionName ? ` · ${t.actionName}` : ""}
                          </strong>
                          {t.conditionPassed !== null && (
                            <span
                              className={
                                "craft-badge " +
                                (t.conditionPassed ? "pos" : "dim")
                              }
                            >
                              {t.conditionPassed ? "✓ То" : "✗ Иначе"}
                            </span>
                          )}
                          <span className="muted small">
                            → {t.branchTaken}
                          </span>
                        </div>
                        <small className="muted">{t.summary}</small>
                      </div>
                      <span className="mono gold">
                        {formatExalted(t.cumulativeCost, priceSheet)}
                      </span>
                    </li>
                  ))}
                </ol>
              </div>
            </details>
          )}
        </>
      )}
    </div>
  );
}
