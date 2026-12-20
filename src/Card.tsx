import { useState, useEffect, useRef } from "react";
import {
  ChevronDown,
  ExternalLink,
  GripVertical,
  Settings,
  Search,
  Sigma,
} from "lucide-react";
import {
  parse,
  loosen,
  tradeURL,
  tradeQuery,
  type Filter,
  type Parsed,
} from "./item";
import {
  similar,
  wider,
  compare,
  type TradeResult,
  type Comparison,
} from "./listings";
import { Offers } from "./Offers";
import { Tiers } from "./Tiers";
import { editFilter } from "./totals";
import { age, money, quote, uniqueQuote } from "./price";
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
  dropped,
  change,
}: {
  f: Filter;
  dropped: boolean;
  change: (p: Partial<Filter>) => void;
}) {
  const toggle = () => change({ enabled: !f.enabled });
  return (
    <div
      className={s.line}
      data-on={f.enabled}
      data-kind={f.tag === "pseudo" ? "total" : f.group}
    >
      <button
        className={s.label}
        onClick={toggle}
        aria-pressed={f.enabled}
        disabled={!f.id}
        title={
          f.label.startsWith("≈ ")
            ? "Число модификаторов приблизительное. Один модификатор может занимать несколько строк."
            : (f.detail ??
              (f.sumIds
                ? "Сумма одноимённых свойств. Подходят разные варианты Trade."
                : f.id || "Нет однозначного фильтра Trade"))
        }
      >
        <small>{f.enabled ? "◆" : "◇"}</small>
        {f.tiers?.length ? <Tiers labels={f.tiers} /> : null}
        <span className={s.statText}>{f.label}</span>
        {dropped && <span className={s.roll}>Снят при расширении</span>}
        {f.roll != null && <span className={s.roll}>{f.roll}%</span>}
      </button>
      <div className={s.inputs}>
        {!f.id ? (
          "—"
        ) : !f.variant &&
          f.alternatives &&
          f.alternatives.length > 1 &&
          !f.enabled ? (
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
function Valuation({
  item,
  p,
  comparison,
  loading,
  modified,
}: {
  item: Parsed;
  p: Panel;
  comparison?: Comparison;
  loading: boolean;
  modified: boolean;
}) {
  const { book, estimate, settings } = p;
  const market = comparison?.estimate;
  const unique = item.rarity === "Unique" ? uniqueQuote(book, item) : undefined;
  const value =
    item.rarity === "Rare"
      ? estimate?.Value
      : item.rarity === "Unique"
        ? unique?.value
        : quote(book, [item.name, item.base], item.count);
  const fmt = (n: number) =>
    money(n, book ? settings.currency : "Exalted", book);
  const sample = comparison && (
    <small>
      {comparison.total != null && `Найдено ${comparison.total} · `}
      Загружено {comparison.loaded} · В расчёте {market?.count ?? 0}
      {market && market.count < 4 ? " · Мало данных" : ""}
    </small>
  );
  if (market) {
    const adjusted = fmt(market.value);
    const raw = fmt(market.raw);
    const reference = estimate
      ? "StashSage"
      : (unique?.label ?? "Базовая цена");
    const details = [
      market.low !== market.high && fmt(market.low) + " – " + fmt(market.high),
      value != null && reference + " ≈ " + fmt(value),
    ]
      .filter(Boolean)
      .join(" · ");
    return (
      <section className={s.value} aria-live="polite">
        <div>
          PoE2 Trade ·{" "}
          {market.adjusted
            ? "С поправкой на характеристики"
            : "Медиана предложений"}
        </div>
        <strong>
          ≈ {adjusted}
          {raw !== adjusted && (
            <span className={s.raw}>Медиана без поправки {raw}</span>
          )}
        </strong>
        {sample}
        {details && <small>{details}</small>}
      </section>
    );
  }
  return (
    <section className={s.value}>
      <div>
        {item.count > 1 ? item.count + " × " : ""}
        {estimate
          ? "Прогноз StashSage"
          : item.rarity === "Unique"
            ? (unique?.label ?? "Базовая цена без учёта роллов")
            : "Стоимость предмета"}
      </div>
      <strong>
        {value
          ? "≈ " + fmt(value)
          : p.estimating || loading
            ? "Оценка…"
            : modified
              ? "Фильтры изменены"
              : "Недостаточно данных"}
      </strong>
      {sample}
      {estimate ? (
        <small>
          Диапазон модели {estimate.Low === 0 ? "0" : fmt(estimate.Low)} –{" "}
          {estimate.High ? fmt(estimate.High) : "∞"} · Аналогов {estimate.Count}
          {estimate.Median ? " · Медиана " + fmt(estimate.Median) : ""}
        </small>
      ) : (
        <small>
          {loading
            ? "Ищу предложения на PoE2 Trade…"
            : value && book
              ? age(book)
              : comparison?.offers.length
                ? "Нет подходящих аналогов для расчёта"
                : modified
                  ? "Нажмите «Найти аналоги» для пересчёта"
                  : p.predictionError ||
                    p.issue ||
                    (!book
                      ? "Загрузка цен…"
                      : "Сравните предложения по фильтрам")}
        </small>
      )}
    </section>
  );
}
function Details({ item, p }: { item: Parsed; p: Panel }) {
  const auto = ["Rare", "Magic", "Unique", "Normal"].includes(item.rarity);
  const [rows, set] = useState(() =>
    auto ? similar(item.filters) : item.filters,
  );
  const [preset, mode] = useState(auto ? 0 : 1);
  const [showTotals, setShowTotals] = useState(true);
  const totalsButton = useRef<HTMLButtonElement>(null);
  const firstTotal = rows.findIndex((f) => f.tag === "pseudo");
  const combined = rows.filter((f) => f.tag === "pseudo");
  const activeTotals = combined.filter((f) => f.enabled).length;
  const [submitted, submit] = useState(
    auto ? { filters: rows, automatic: true } : null,
  );
  const dropped = submitted?.automatic
    ? rows.findIndex((f, i) => !f.enabled && submitted.filters[i].enabled)
    : -1;
  const [result, receive] = useState<TradeResult>();
  const [loading, pending] = useState(false);
  const [error, warn] = useState("");
  const league = p.book?.League || p.settings.league;
  useEffect(() => {
    if (!league || !submitted) return;
    let active = true;
    pending(true);
    const search = (filters: Filter[]) =>
      window.lens.listings(p.revision!, league, tradeQuery(filters));
    async function run({ filters, automatic }: NonNullable<typeof submitted>) {
      try {
        let data = await search(filters);
        const fallback =
          active && automatic && !data.listings.length && wider(filters);
        if (fallback) {
          set(fallback);
          data = await search(fallback);
        }
        if (active) receive(data);
      } catch (e) {
        if (active) warn((e as Error).message.replace(/^.*Error: /, ""));
      } finally {
        if (active) pending(false);
      }
    }
    void run(submitted);
    return () => {
      active = false;
    };
  }, [submitted, league, p.revision]);
  function changeRows(next: Filter[]) {
    set(next);
    submit(null);
    pending(false);
    receive(undefined);
    warn("");
  }
  const comparison = result && compare(result, item, rows, p.book);
  function row(f: Filter, i: number) {
    if (f.tag === "pseudo" && !showTotals && !f.enabled && i !== dropped)
      return null;
    return (
      <Row
        key={i}
        f={f}
        dropped={i === dropped}
        change={(patch) => {
          changeRows(editFilter(rows, i, patch));
        }}
      />
    );
  }
  function openBrowser() {
    try {
      window.lens.trade(tradeURL(rows, league, result?.id));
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
        <GripVertical size={18} aria-label="Перетащите окно за заголовок" />
        <span>
          Wraeclast Lens <i> / </i> {league || "PoE 2"}
          {dropped >= 0 && " · Поиск расширен"}
        </span>
        <button aria-label="Настройки" onClick={window.lens.settings}>
          <Settings size={17} />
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
          {firstTotal < 0 ? (
            rows.map(row)
          ) : (
            <>
              {rows.slice(0, firstTotal).map(row)}
              <button
                type="button"
                ref={totalsButton}
                className={s.totals}
                aria-expanded={showTotals}
                onClick={() => {
                  setShowTotals(!showTotals);
                  if (!showTotals)
                    requestAnimationFrame(() =>
                      totalsButton.current?.scrollIntoView({ block: "start" }),
                    );
                }}
              >
                <Sigma size={15} /> Суммарные фильтры
                <span>
                  {activeTotals} / {combined.length}
                </span>
                <ChevronDown size={15} />
              </button>
              {rows.slice(firstTotal).map((f, i) => row(f, firstTotal + i))}
            </>
          )}
        </div>
        <div className={s.mode}>
          {["Похожие (−10%)", "Exact Match", "Broad (−10%)"].map((t, i) => (
            <button
              key={t}
              aria-pressed={preset === i}
              onClick={() => {
                mode(i);
                changeRows(
                  i === 0
                    ? similar(item.filters)
                    : loosen(item.filters, i === 2).map((f, j) => ({
                        ...f,
                        id: rows[j].id,
                        enabled: submitted?.automatic
                          ? f.enabled
                          : rows[j].enabled,
                      })),
                );
              }}
            >
              {preset === i ? "◈ " : "◇ "}
              {t}
            </button>
          ))}
        </div>
      </article>
      <Valuation
        item={item}
        p={p}
        comparison={comparison}
        loading={loading}
        modified={auto && !submitted}
      />
      {comparison && (
        <Offers
          key={result?.at}
          offers={comparison.offers}
          targetCount={comparison.targetCount}
        />
      )}
      {error && <div role="alert">{error}</div>}
      <footer>
        <button
          disabled={loading || !league || !rows.some((x) => x.enabled)}
          onClick={() => {
            warn("");
            receive(undefined);
            submit({ filters: rows, automatic: false });
          }}
        >
          <Search size={16} /> {loading ? "Ищу аналоги…" : "Найти аналоги"}
        </button>
        <button
          disabled={!league || !rows.some((x) => x.enabled)}
          aria-label="Открыть в браузере"
          title="Открыть в браузере"
          onClick={openBrowser}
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
  return (
    <Details key={p.book?.League || p.settings.league} p={p} item={item} />
  );
}
