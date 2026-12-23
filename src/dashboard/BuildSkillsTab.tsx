import { useState } from "react";
import { Plus, Sparkles, Trash2 } from "lucide-react";
import type {
  CalcResult,
  SkillGroup,
  SkillSet,
} from "../build/schema.mts";
import { GEM_CATALOG } from "../build/catalog.mts";

const activeGems = GEM_CATALOG.filter((g) => !g.isSupport);
const supportGems = GEM_CATALOG.filter((g) => g.isSupport);

export function BuildSkillsTab({
  skillSet,
  calc,
  onAddGroup,
  onRemoveGroup,
  onUpdateGroup,
  onAddSupport,
  onRemoveSupport,
}: {
  skillSet: SkillSet | null;
  calc?: CalcResult;
  onAddGroup: (gemId: string) => void;
  onRemoveGroup: (groupId: string) => void;
  onUpdateGroup: (groupId: string, patch: Partial<SkillGroup>) => void;
  onAddSupport: (groupId: string, gemId: string) => void;
  onRemoveSupport: (groupId: string, supportId: string) => void;
}) {
  const [newGemId, setNewGemId] = useState(activeGems[0].id);
  const [supportPick, setSupportPick] = useState<Record<string, string>>({});

  if (!skillSet) {
    return (
      <div className="bh-panel">
        <p className="muted">
          Набор камней не выбран. Выберите существующий набор или создайте новый
          в верхней панели.
        </p>
      </div>
    );
  }

  const skillCalcMap = new Map(
    (calc?.skills ?? []).map((s) => [s.groupId, s]),
  );

  return (
    <div className="bh-panel">
      <div className="bh-row" style={{ justifyContent: "space-between" }}>
        <div className="bh-row">
          <select
            value={newGemId}
            onChange={(e) => setNewGemId(e.target.value)}
          >
            {activeGems.map((g) => (
              <option key={g.id} value={g.id}>
                {g.ruName} ({g.name})
                {g.spiritCost ? ` · ${g.spiritCost} духа` : ""}
              </option>
            ))}
          </select>
          <button
            className="btn main bh-btn-sm"
            onClick={() => onAddGroup(newGemId)}
          >
            <Plus size={14} />
            Добавить умение / ауру
          </button>
        </div>

        {calc &&
          (calc.supportAttributeDeficits.str > 0 ||
            calc.supportAttributeDeficits.dex > 0 ||
            calc.supportAttributeDeficits.int > 0) && (
            <span className="bh-badge err">
              Дефицит атрибутов поддержек:
              {calc.supportAttributeDeficits.str > 0
                ? ` Сила -${calc.supportAttributeDeficits.str}`
                : ""}
              {calc.supportAttributeDeficits.dex > 0
                ? ` Ловкость -${calc.supportAttributeDeficits.dex}`
                : ""}
              {calc.supportAttributeDeficits.int > 0
                ? ` Интеллект -${calc.supportAttributeDeficits.int}`
                : ""}
            </span>
          )}
      </div>

      {skillSet.groups.length === 0 && (
        <p className="muted small">
          В наборе пока нет умений. Добавьте камень умения или ауру выше.
        </p>
      )}

      {skillSet.groups.map((g) => {
        const sc = skillCalcMap.get(g.id);
        const disabledMap = new Map(
          (sc?.disabledSupports ?? []).map((d) => [d.id, d.reason]),
        );
        const pickedSup = supportPick[g.id] ?? supportGems[0].id;

        return (
          <div key={g.id} className="bh-skill-card">
            <div className="bh-row" style={{ justifyContent: "space-between" }}>
              <div className="bh-row">
                <input
                  type="checkbox"
                  checked={g.enabled}
                  title="Включить / отключить умение"
                  onChange={(e) =>
                    onUpdateGroup(g.id, { enabled: e.target.checked })
                  }
                />
                <strong>{g.label || g.mainGem.name}</strong>
                {sc?.isAura && (
                  <span className="bh-badge">
                    <Sparkles size={11} /> Аура · {sc.spiritCost} духа
                  </span>
                )}
                {sc && !sc.active && g.enabled && (
                  <span className="bh-badge err">
                    Неактивен: {sc.inactiveReason}
                  </span>
                )}
              </div>

              <div className="bh-row">
                {!sc?.isAura && (
                  <label className="bh-row small muted">
                    <input
                      type="checkbox"
                      checked={g.includeInFullDps}
                      onChange={(e) =>
                        onUpdateGroup(g.id, {
                          includeInFullDps: e.target.checked,
                        })
                      }
                    />
                    Full DPS
                  </label>
                )}
                <label className="small muted">Ур.</label>
                <input
                  type="number"
                  min={1}
                  max={30}
                  value={g.mainGem.level}
                  style={{ width: 52 }}
                  onChange={(e) =>
                    onUpdateGroup(g.id, {
                      mainGem: {
                        ...g.mainGem,
                        level: Math.max(
                          1,
                          Math.min(30, Number(e.target.value) || 1),
                        ),
                      },
                    })
                  }
                />
                <label className="small muted">Кач.</label>
                <input
                  type="number"
                  min={0}
                  max={30}
                  value={g.mainGem.quality}
                  style={{ width: 52 }}
                  onChange={(e) =>
                    onUpdateGroup(g.id, {
                      mainGem: {
                        ...g.mainGem,
                        quality: Math.max(
                          0,
                          Math.min(30, Number(e.target.value) || 0),
                        ),
                      },
                    })
                  }
                />
                <button
                  className="btn bh-btn-sm"
                  title="Удалить умение"
                  onClick={() => onRemoveGroup(g.id)}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            </div>

            <div className="bh-row">
              {g.supports.map((sup) => {
                const disabledReason = disabledMap.get(sup.id);
                return (
                  <span
                    key={sup.id}
                    className={
                      "bh-support-chip" + (disabledReason ? " disabled" : "")
                    }
                    title={disabledReason || sup.name}
                  >
                    {sup.name}
                    {disabledReason && " (откл.)"}
                    <button
                      className="plain"
                      style={{ color: "inherit", cursor: "pointer" }}
                      onClick={() => onRemoveSupport(g.id, sup.id)}
                    >
                      ×
                    </button>
                  </span>
                );
              })}

              <select
                value={pickedSup}
                onChange={(e) =>
                  setSupportPick((prev) => ({
                    ...prev,
                    [g.id]: e.target.value,
                  }))
                }
              >
                {supportGems.map((sg) => (
                  <option key={sg.id} value={sg.id}>
                    {sg.ruName} ({sg.name})
                  </option>
                ))}
              </select>
              <button
                className="btn bh-btn-sm"
                onClick={() => onAddSupport(g.id, pickedSup)}
              >
                <Plus size={13} />
                Поддержка
              </button>
            </div>
          </div>
        );
      })}
    </div>
  );
}
