import { useState } from "react";
import { ExternalLink, Scale, Settings, X, Search } from "lucide-react";
import { parse, loosen, tradeURL, type Filter, type Parsed } from "./item";
import { age, money, quote } from "./price";
import type { Panel } from "./model";
import s from "./card.module.css";
const colors: Record<string, string> = {
  Unique: "#db874a",
  Rare: "#f6e68a",
  Magic: "#939aff",
  Currency: "#b5ac8e",
  Gem: "#58cbb6",
};
function Row({
  f,
  change,
}: {
  f: Filter;
  change: (p: Partial<Filter>) => void;
}) {
  const toggle = () => change({ enabled: !f.enabled });
  return (
    <div className={s.line} data-on={f.enabled} data-kind={f.group}>
      <button
        className={s.label}
        onClick={toggle}
        aria-pressed={f.enabled}
        disabled={!f.id}
        title={f.id || "Нет однозначного фильтра Trade"}
      >
        <small>{f.roll != null ? f.roll + "%" : f.enabled ? "◆" : "◇"}</small>
        <span>{f.label}</span>
      </button>
      <div className={s.inputs}>
        {!f.id ? (
          "—"
        ) : f.alternatives && f.alternatives.length > 1 && !f.enabled ? (
          <select
            aria-label={"Вариант " + f.label}
            value=""
            onChange={(e) => change({ id: e.target.value, enabled: true })}
          >
            <option disabled value="">
              Вариант
            </option>
            {f.alternatives.map((id) => (
              <option key={id}>{id}</option>
            ))}
          </select>
        ) : f.option !== undefined ? (
          <select
            aria-label={f.label}
            value={f.enabled ? "yes" : "no"}
            onChange={toggle}
          >
            <option value="yes">Yes</option>
            <option value="no">Any</option>
          </select>
        ) : (
          (["min", "max"] as const).map((k) => (
            <input
              key={k}
              type="number"
              step="any"
              aria-label={f.label + " " + k}
              placeholder={k}
              value={f[k] ?? ""}
              onChange={(e) =>
                change({
                  [k]:
                    e.target.value === "" ? undefined : e.target.valueAsNumber,
                  enabled: true,
                })
              }
            />
          ))
        )}
      </div>
    </div>
  );
}
function Valuation({ item, p }: { item: Parsed; p: Panel }) {
  const { book, estimate, settings } = p;
  const value =
    item.rarity === "Rare"
      ? estimate?.Value
      : item.rarity === "Unique" && !item.identified
        ? undefined
        : quote(
            book,
            item.rarity === "Unique"
              ? [item.name + " " + item.base, item.name]
              : [item.name, item.base],
            item.count,
          );
  const fmt = (n: number) => money(n, settings.currency, book);
  return (
    <section className={s.value}>
      <div>
        {item.count > 1 ? item.count + " × " : ""}
        {estimate
          ? "Прогноз StashSage"
          : item.rarity === "Unique"
            ? "Базовая цена · без учёта роллов"
            : "Estimated Value"}
      </div>
      <strong>
        {value ? "≈ " + fmt(value) : p.estimating ? "Оценка…" : "Нет оценки"}
      </strong>
      {estimate ? (
        <small>
          Диапазон модели {estimate.Low === 0 ? "0" : fmt(estimate.Low)} –{" "}
          {estimate.High ? fmt(estimate.High) : "∞"} · Аналогов {estimate.Count}
          {estimate.Median ? " · Медиана " + fmt(estimate.Median) : ""}
        </small>
      ) : (
        <small>
          {value && book
            ? "PoE2 Scout · " + age(book)
            : p.predictionError ||
              p.issue ||
              (!book ? "Загрузка цен…" : "Сравните предложения по фильтрам")}
        </small>
      )}
    </section>
  );
}
function Details({ item, p }: { item: Parsed; p: Panel }) {
  const [rows, set] = useState(item.filters);
  const [broad, mode] = useState(false);
  const [error, warn] = useState("");
  const league = p.book?.League || p.settings.league;
  function trade(external: boolean) {
    try {
      window.lens.trade(tradeURL(rows, league), external);
      warn("");
    } catch (e) {
      warn((e as Error).message);
    }
  }
  return (
    <div
      className={s.card}
      style={
        {
          zoom: p.settings.scale,
          "--scale": p.settings.scale,
        } as React.CSSProperties
      }
    >
      <header>
        <Scale size={18} />
        <span>
          Wraeclast Lens <i> / </i> {league || "PoE 2"}
        </span>
        <button aria-label="Настройки" onClick={window.lens.settings}>
          <Settings size={17} />
        </button>
        <button aria-label="Закрыть" onClick={window.lens.close}>
          <X size={18} />
        </button>
      </header>
      <article>
        <h1 style={{ color: colors[item.rarity] }}>
          {item.name}
          {item.base !== item.name && (
            <>
              <br />
              {item.base}
            </>
          )}
        </h1>
        <div className={s.rows}>
          {rows.map((f, i) => (
            <Row
              f={f}
              key={i}
              change={(patch) => {
                set(rows.map((x, j) => (i === j ? { ...x, ...patch } : x)));
                warn("");
              }}
            />
          ))}
        </div>
        <div className={s.mode}>
          {["Exact Match", "Broad (−10%)"].map((t, i) => (
            <button
              key={t}
              aria-pressed={broad === !!i}
              onClick={() => {
                mode(!!i);
                set(
                  loosen(item.filters, !!i).map((f, j) => ({
                    ...f,
                    id: rows[j].id,
                    enabled: rows[j].enabled,
                  })),
                );
              }}
            >
              {broad === !!i ? "◈ " : "◇ "}
              {t}
            </button>
          ))}
        </div>
      </article>
      <Valuation item={item} p={p} />
      {error && <div role="alert">{error}</div>}
      <footer>
        <button
          disabled={!league || !rows.some((x) => x.enabled)}
          onClick={() => trade(false)}
        >
          <Search size={16} /> Найти аналоги
        </button>
        <button
          disabled={!league || !rows.some((x) => x.enabled)}
          aria-label="Открыть в браузере"
          title="Открыть в браузере"
          onClick={() => trade(true)}
        >
          <ExternalLink size={16} />
        </button>
      </footer>
    </div>
  );
}
export function Card({ p }: { p: Panel }) {
  let item: Parsed;
  try {
    item = parse(p.text);
  } catch {
    return (
      <div className={s.value}>
        Не удалось прочитать предмет. Проверьте язык клиента.
      </div>
    );
  }
  return <Details p={p} item={item} />;
}
