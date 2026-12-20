import { portrait } from "./classes";
import { useState } from "react";
import {
  UsersRound,
  ChevronDown,
  Heart,
  Droplet,
  Shield,
  Flame,
  Snowflake,
  Zap,
  Orbit,
  Activity,
  Shirt,
  ArrowUpRight,
  ChevronRight,
} from "lucide-react";
import type { Gear, Hero } from "./profile";
import { Corners, Heading, PanelTitle, Slot, Modal } from "./shared";
const resources = [
  [Heart, "Здоровье", "life", "#eb8479"],
  [Droplet, "Мана", "mana", "#79b6ec"],
  [Shield, "Энергощит", "energyShield", "#8cd3d2"],
] as const;
const resistances = [
  [Flame, "Огонь", "fire", "#ed906e"],
  [Snowflake, "Холод", "cold", "#83bee9"],
  [Zap, "Молния", "lightning", "#edcb79"],
  [Orbit, "Хаос", "chaos", "#c89ae0"],
] as const;
function Bar({ value, color }: { value: number; color?: string }) {
  return (
    <div className="track">
      <div
        className="fill"
        style={{
          width: Math.max(0, Math.min(100, value || 0)) + "%",
          backgroundColor: color,
        }}
      />
    </div>
  );
}
export function Character({
  hero,
  demo,
  select,
}: {
  hero: Hero;
  demo: boolean;
  select: () => void;
}) {
  const [all, expand] = useState(false);
  const [item, show] = useState<Gear>();
  const { stats: s, gear } = hero;
  const art = portrait(hero);
  const number = (value?: number) => value?.toLocaleString("ru-RU") ?? "—";
  return (
    <>
      <Heading title="Персонаж">
        {demo && <span className="muted small">Пример</span>}
        <button className="btn" onClick={select}>
          <UsersRound size={17} />
          Сменить персонажа
          <ChevronDown size={15} />
        </button>
      </Heading>
      <section className="hero">
        <Corners />
        {art && <img className="class-art" src={art.background} alt="" />}
        <div className="identity">
          <div className="medal">
            <span className="portrait">
              {art ? (
                <img
                  alt={art.name}
                  src={art.avatar}
                  style={
                    art.focus
                      ? { transform: "scale(5)", transformOrigin: art.focus }
                      : undefined
                  }
                />
              ) : (
                <img src="./lens.png" alt="" />
              )}
            </span>
            <strong aria-label={"Уровень " + hero.level}>{hero.level}</strong>
          </div>
          <div className="bio">
            <div className="name-row">
              <h1 title={hero.name}>{hero.name}</h1>
              <span>{art?.name ?? hero.class}</span>
            </div>
            <div className="hdetails">{hero.league}</div>
          </div>
        </div>
        <div className="xp">
          {s.xp != null && hero.level < 100 ? (
            <>
              <div className="barlabels">
                Опыт до {hero.level + 1} уровня
                <span className="gold right">{number(s.xp)} %</span>
              </div>
              <Bar value={s.xp} />
            </>
          ) : (
            <>Опыт · {number(hero.experience)}</>
          )}
        </div>
      </section>
      <div className="twocol">
        <section className="panel">
          <PanelTitle icon={Activity} title="Характеристики" />
          <div className="row stats">
            {resources.map(([Icon, k, v, c]) => (
              <div key={k} className="stat">
                <Icon size={23} color={c} />
                <div>
                  <span>{k}</span>
                  <strong>{number(s[v])}</strong>
                </div>
              </div>
            ))}
          </div>
          <div className="section">
            <div className="label">
              Сопротивления<span className="right sub">Макс. 75 %</span>
            </div>
            {resistances.map(([Icon, k, v, c]) => (
              <div key={k} className="res">
                <Icon size={18} color={c} />
                {k}
                <div className="grow" />
                <Bar value={(s[v] / 75) * 100} color={c} />
                <b style={{ color: c }}>
                  {s[v] != null ? number(s[v]) + " %" : "—"}
                </b>
              </div>
            ))}
          </div>
          <div className="section row attributes">
            {[
              ["Сила", "str", "#ed9185"],
              ["Ловкость", "dex", "#8bd4ab"],
              ["Интеллект", "int", "#90b8eb"],
            ].map(([k, v, c]) => (
              <div key={k} className="row small muted">
                {k}
                <b style={{ color: c }}>{number(s[v])}</b>
              </div>
            ))}
          </div>
          {!Object.keys(s).length && (
            <p className="sub missing">
              В данных персонажа нет итоговых характеристик.
            </p>
          )}
        </section>
        <section className="panel">
          <PanelTitle icon={Shirt} title="Экипировка">
            {gear.length > 5 && (
              <button
                className="plain row gold"
                onClick={() => expand(!all)}
                aria-expanded={all}
              >
                {all ? "Свернуть" : "Все слоты"}
                <ArrowUpRight size={16} />
              </button>
            )}
          </PanelTitle>
          {!gear.length && (
            <p className="missing muted">Нет данных об экипировке.</p>
          )}
          {gear.slice(0, all ? undefined : 5).map((g, i) => (
            <button key={i} className="item plain" onClick={() => show(g)}>
              <Slot {...g} />
              <span className="iname">
                {g.name}
                <span className="sub">{g.base}</span>
              </span>
              <span className="right">{g.slot}</span>
              <ChevronRight size={16} />
            </button>
          ))}
        </section>
      </div>
      {item && (
        <Modal title={item.name} close={() => show(undefined)}>
          <div className="row">
            <Slot {...item} />
            {item.base} · {item.slot}
          </div>
          {item.mods.map((mod, i) => (
            <p key={i} className="gold">
              {mod}
            </p>
          ))}
        </Modal>
      )}
    </>
  );
}
