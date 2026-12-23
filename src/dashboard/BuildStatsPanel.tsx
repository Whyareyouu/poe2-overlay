import { useState } from "react";
import {
  Activity,
  AlertTriangle,
  Flame,
  Shield,
  Sparkles,
  Swords,
} from "lucide-react";
import type {
  CalcResult,
  CharacterStats,
  SkillCalcResult,
  StatDelta,
} from "../build/schema.mts";

function fmt(n: number): string {
  return Math.round(n).toLocaleString("ru-RU");
}

function DeltaBadge({ delta }: { delta?: StatDelta }) {
  if (!delta || delta.diff === 0) return null;
  const pos = delta.diff > 0;
  const sign = pos ? "+" : "";
  const pct =
    delta.percent != null ? ` (${sign}${delta.percent.toFixed(1)}%)` : "";
  return (
    <span
      className={"bh-delta " + (pos ? "pos" : "neg")}
      title={`Было: ${fmt(delta.before)} → Стало: ${fmt(delta.after)}`}
    >
      {delta.approximate ? "~" : ""}
      {sign}
      {delta.diff.toLocaleString("ru-RU")}
      {pct}
    </span>
  );
}

function StatRow({
  label,
  value,
  suffix = "",
  delta,
  approxReason,
}: {
  label: string;
  value: string | number;
  suffix?: string;
  delta?: StatDelta;
  approxReason?: string;
}) {
  return (
    <div className="bh-stat-row">
      <span className="bh-stat-label">{label}</span>
      <span className="bh-stat-val">
        {approxReason && (
          <span className="bh-approx" title={approxReason}>
            ~
          </span>
        )}
        <strong>
          {typeof value === "number" ? value.toLocaleString("ru-RU") : value}
          {suffix}
        </strong>
        <DeltaBadge delta={delta} />
      </span>
    </div>
  );
}

export function BuildStatsPanel({
  calc,
  selectedSkillGroupId,
  onSelectSkill,
  onToggleFullDps,
}: {
  calc?: CalcResult;
  selectedSkillGroupId: string | null;
  onSelectSkill: (groupId: string) => void;
  onToggleFullDps: (groupId: string, include: boolean) => void;
}) {
  const [minionTab, setMinionTab] = useState(0);

  if (!calc || calc.blocked || !calc.stats) {
    return (
      <div className="bh-panel">
        <h3>
          <Activity size={16} />
          Расчёт характеристик
        </h3>
        <p className="muted small">
          Итоговые характеристики и урон появятся после устранения блокирующих
          проблем. Точка сравнения с последним корректным расчётом сохранена.
        </p>
      </div>
    );
  }

  const s = calc.stats;
  const d = calc.diff?.stats ?? {};
  const approxByStat = new Map<keyof CharacterStats, string>();
  for (const a of calc.approximations) {
    for (const k of a.affectedStats) approxByStat.set(k, a.reason);
  }

  const damagingSkills = calc.skills.filter((sk) => !sk.isAura);
  const selectedSkill: SkillCalcResult | undefined =
    calc.skills.find((sk) => sk.groupId === selectedSkillGroupId) ??
    damagingSkills[0];

  return (
    <div style={{ display: "flex", flexDirection: "column", gap: 12 }}>
      {/* Full DPS & All Skills */}
      <div className="bh-panel">
        <h3>
          <Swords size={16} />
          Урон умений и Full DPS
        </h3>
        {calc.fullDps && (
          <div className="bh-fulldps-box">
            <div className="bh-stat-label">Full DPS (выбранные умения)</div>
            <div className="bh-fulldps-num">
              {calc.fullDps.approximate && (
                <span
                  className="bh-approx"
                  title={calc.fullDps.approximateReason}
                >
                  ~
                </span>
              )}
              <span>{fmt(calc.fullDps.totalDps)}</span>
              <DeltaBadge delta={calc.diff?.fullDps} />
            </div>
            <div className="small muted">
              Прямой: {fmt(calc.fullDps.directDps)}
              {calc.fullDps.igniteDps > 0 &&
                ` · Поджог (макс.): ${fmt(calc.fullDps.igniteDps)}`}
              {calc.fullDps.bleedDps > 0 &&
                ` · Кровотечение (макс.): ${fmt(calc.fullDps.bleedDps)}`}
              {calc.fullDps.poisonDps > 0 &&
                ` · Яд: ${fmt(calc.fullDps.poisonDps)}`}
            </div>
            {calc.fullDps.timeConflictWarning && (
              <div className="bh-banner" style={{ padding: "6px 8px" }}>
                <span>
                  <AlertTriangle size={14} style={{ verticalAlign: "middle" }} />{" "}
                  {calc.fullDps.timeConflictWarning}
                </span>
              </div>
            )}
          </div>
        )}

        <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
          {damagingSkills.length === 0 && (
            <div className="muted small">Нет наносящих урон умений.</div>
          )}
          {damagingSkills.map((sk) => {
            const skDelta = calc.diff?.skills[sk.groupId];
            return (
              <div
                key={sk.groupId}
                className={
                  "bh-skill-row" +
                  (selectedSkill?.groupId === sk.groupId ? " selected" : "") +
                  (!sk.active ? " inactive" : "")
                }
                onClick={() => onSelectSkill(sk.groupId)}
              >
                <input
                  type="checkbox"
                  checked={sk.includeInFullDps}
                  disabled={!sk.active || !sk.enabled}
                  title="Включить в Full DPS"
                  onClick={(e) => e.stopPropagation()}
                  onChange={(e) =>
                    onToggleFullDps(sk.groupId, e.target.checked)
                  }
                />
                <div style={{ flex: 1, minWidth: 0 }}>
                  <div style={{ fontWeight: 600, fontSize: 13 }}>
                    {sk.name}
                    {!sk.active && (
                      <span className="bh-badge err" style={{ marginLeft: 6 }}>
                        Неактивен
                      </span>
                    )}
                  </div>
                  {!sk.active && sk.inactiveReason && (
                    <div className="small" style={{ color: "#f5b3b3" }}>
                      {sk.inactiveReason}
                    </div>
                  )}
                </div>
                <div style={{ textAlign: "right" }}>
                  <div style={{ fontWeight: 700, fontSize: 13 }}>
                    {sk.approximate && (
                      <span className="bh-approx" title={sk.approximateReason}>
                        ~
                      </span>
                    )}
                    {fmt(sk.totalDps)} DPS
                  </div>
                  <DeltaBadge delta={skDelta} />
                </div>
              </div>
            );
          })}
        </div>
      </div>

      {/* Selected Skill Details */}
      {selectedSkill && (
        <div className="bh-panel">
          <h3>
            <Sparkles size={16} />
            Подробности: {selectedSkill.name}
          </h3>
          {selectedSkill.minionActions && selectedSkill.minionActions.length > 0 && (
            <div className="bh-tabs">
              {selectedSkill.minionActions.map((act, idx) => (
                <button
                  key={act.name}
                  className={"bh-tab" + (minionTab === idx ? " active" : "")}
                  onClick={() => setMinionTab(idx)}
                >
                  {act.name}
                </button>
              ))}
            </div>
          )}
          <div className="bh-stat-grid">
            <StatRow label="Итоговый DPS" value={fmt(selectedSkill.totalDps)} />
            <StatRow label="Средний удар" value={fmt(selectedSkill.averageHit)} />
            <StatRow
              label="Применений в сек."
              value={selectedSkill.usesPerSecond}
            />
            <StatRow
              label="Время применения"
              value={selectedSkill.castTime}
              suffix=" с"
            />
            <StatRow
              label="Шанс крит. удара"
              value={selectedSkill.critChance}
              suffix="%"
            />
            <StatRow
              label="Бонус крит. урона"
              value={`+${selectedSkill.critBonus}`}
              suffix="%"
            />
            <StatRow
              label="Шанс попадания"
              value={selectedSkill.hitChance}
              suffix="%"
            />
            <StatRow label="Затраты маны" value={selectedSkill.manaCost} />
            {selectedSkill.projectiles > 0 && (
              <StatRow label="Снаряды" value={selectedSkill.projectiles} />
            )}
            {selectedSkill.aoeRadius > 0 && (
              <StatRow
                label="Радиус области"
                value={selectedSkill.aoeRadius}
                suffix=" м"
              />
            )}
            {selectedSkill.damage.physical.max > 0 && (
              <StatRow
                label="Физический урон"
                value={`${fmt(selectedSkill.damage.physical.min)}–${fmt(selectedSkill.damage.physical.max)}`}
              />
            )}
            {selectedSkill.damage.fire.max > 0 && (
              <StatRow
                label="Урон огнём"
                value={`${fmt(selectedSkill.damage.fire.min)}–${fmt(selectedSkill.damage.fire.max)}`}
              />
            )}
            {selectedSkill.damage.cold.max > 0 && (
              <StatRow
                label="Урон холодом"
                value={`${fmt(selectedSkill.damage.cold.min)}–${fmt(selectedSkill.damage.cold.max)}`}
              />
            )}
            {selectedSkill.damage.lightning.max > 0 && (
              <StatRow
                label="Урон молнией"
                value={`${fmt(selectedSkill.damage.lightning.min)}–${fmt(selectedSkill.damage.lightning.max)}`}
              />
            )}
            {selectedSkill.damage.chaos.max > 0 && (
              <StatRow
                label="Урон хаосом"
                value={`${fmt(selectedSkill.damage.chaos.min)}–${fmt(selectedSkill.damage.chaos.max)}`}
              />
            )}
            {selectedSkill.minionActions?.[minionTab] && (
              <>
                <StatRow
                  label="Приспешники (кол-во)"
                  value={selectedSkill.minionActions[minionTab].count}
                />
                <StatRow
                  label="DPS действия приспешников"
                  value={fmt(selectedSkill.minionActions[minionTab].dps)}
                />
                <StatRow
                  label="Атак/сек приспешника"
                  value={selectedSkill.minionActions[minionTab].attacksPerSecond}
                />
              </>
            )}
          </div>
        </div>
      )}

      {/* Full Character Sheet */}
      <div className="bh-panel">
        <h3>
          <Shield size={16} />
          Характеристики персонажа
        </h3>
        <div className="bh-stat-grid">
          <StatRow label="Здоровье" value={s.life} delta={d.life} />
          <StatRow
            label="Регенерация здоровья"
            value={s.lifeRegen}
            suffix="/с"
            delta={d.lifeRegen}
          />
          <StatRow label="Мана" value={s.mana} delta={d.mana} />
          <StatRow
            label="Регенерация маны"
            value={s.manaRegen}
            suffix="/с"
            delta={d.manaRegen}
          />
          <StatRow
            label="Энергетический щит"
            value={s.energyShield}
            delta={d.energyShield}
          />
          <StatRow
            label="Перезарядка ЭЩ"
            value={s.esRechargeRate}
            suffix="/с"
          />
          <StatRow
            label="Дух (доступно / всего)"
            value={`${s.spiritAvailable} / ${s.spiritTotal}`}
            delta={d.spiritTotal}
          />
          <StatRow
            label="Сила"
            value={s.str}
            delta={d.str}
            approxReason={approxByStat.get("str")}
          />
          <StatRow
            label="Ловкость"
            value={s.dex}
            delta={d.dex}
            approxReason={approxByStat.get("dex")}
          />
          <StatRow
            label="Интеллект"
            value={s.int}
            delta={d.int}
            approxReason={approxByStat.get("int")}
          />
          <StatRow
            label="Броня (сниж. физ.)"
            value={`${fmt(s.armour)} (${s.physDamageReduction}%)`}
            delta={d.armour}
          />
          <StatRow
            label="Уклонение (шанс)"
            value={`${fmt(s.evasion)} (${s.evadeChance}%)`}
            delta={d.evasion}
          />
          <StatRow
            label="Шанс блока"
            value={s.blockChance}
            suffix="%"
            delta={d.blockChance}
          />
          <StatRow label="Порог оглушения" value={s.stunThreshold} />
          <StatRow label="Порог состояний" value={s.ailmentThreshold} />
        </div>

        <h4>
          <Flame size={14} />
          Сопротивления
        </h4>
        <div className="bh-stat-grid">
          <StatRow
            label="Огонь"
            value={`${s.fireRes}% (${s.fireResUncapped}%) / макс. ${s.fireResMax}%`}
            delta={d.fireRes}
            approxReason={approxByStat.get("fireRes")}
          />
          <StatRow
            label="Холод"
            value={`${s.coldRes}% (${s.coldResUncapped}%) / макс. ${s.coldResMax}%`}
            delta={d.coldRes}
            approxReason={approxByStat.get("coldRes")}
          />
          <StatRow
            label="Молния"
            value={`${s.lightningRes}% (${s.lightningResUncapped}%) / макс. ${s.lightningResMax}%`}
            delta={d.lightningRes}
            approxReason={approxByStat.get("lightningRes")}
          />
          <StatRow
            label="Хаос"
            value={`${s.chaosRes}% (${s.chaosResUncapped}%) / макс. ${s.chaosResMax}%`}
            delta={d.chaosRes}
          />
        </div>

        <h4>Прочее</h4>
        <div className="bh-stat-grid">
          <StatRow
            label="Скорость передвижения"
            value={`+${s.movementSpeed}`}
            suffix="%"
            delta={d.movementSpeed}
          />
          <StatRow label="Меткость" value={s.accuracy} delta={d.accuracy} />
          <StatRow
            label="Шанс крит. удара (глоб.)"
            value={`+${s.globalCritChance}`}
            suffix="%"
          />
          <StatRow
            label="Бонус крит. урона"
            value={`+${s.globalCritBonus}`}
            suffix="%"
          />
          <StatRow
            label="Скорость атаки / чар"
            value={`+${s.attackSpeedMod}% / +${s.castSpeedMod}%`}
          />
          <StatRow
            label="Редкость предметов"
            value={`+${s.itemRarity}`}
            suffix="%"
          />
          <StatRow
            label="Очки пассивных навыков"
            value={`${s.passivePointsUsed} / ${s.passivePointsTotal}`}
          />
        </div>
      </div>
    </div>
  );
}
