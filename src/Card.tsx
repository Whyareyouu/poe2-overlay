import { useState, useEffect, useRef, type ReactNode } from "react";
import {
  ChevronDown,
  ChevronUp,
  ExternalLink,
  GripVertical,
  Hammer,
  Settings,
  Search,
  Sigma,
  X,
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
  loosenActive,
  wider,
  compare,
  reliability,
  type TradeResult,
  type Comparison,
} from "./listings";
import { Offers } from "./Offers";
import { Price } from "./Currency";
import { Tiers } from "./Tiers";
import { editFilter } from "./totals";
import { age, itemQuote, money, unidentifiedUniques, uniqueQuote } from "./price";
import { askFromFilters, coversAsk, siftTradeResult, type SearchAsk } from "./sift";
import {
  applyHabits,
  habitKey,
  learnHabits,
  loadHabits,
  saveHabits,
} from "./habits";
import { nonGearGuides } from "./craft/nongear.mts";
import type { Panel } from "./model";
import s from "./card.module.css";
const colors: Record<string, string> = {
  Unique: "#db874a",
  Rare: "#f6e68a",
  Magic: "#939aff",
  Currency: "#b5ac8e",
  Gem: "#58cbb6",
};
function Properties({
  options,
  children,
}: {
  options: ReactNode;
  children: ReactNode;
}) {
  const list = useRef<HTMLDivElement>(null);
  const [direction, setDirection] = useState<"down" | "up" | null>(null);
  useEffect(() => {
    const el = list.current!;
    function update() {
      const end = el.scrollHeight - el.clientHeight;
      setDirection(end <= 1 ? null : el.scrollTop >= end - 1 ? "up" : "down");
    }
    const observer = new ResizeObserver(update);
    observer.observe(el);
    el.addEventListener("scroll", update);
    return () => {
      observer.disconnect();
      el.removeEventListener("scroll", update);
    };
  }, [children]);
  return (
    <>
      <div className={s.options}>
        {options}
        {direction && (
          <button
            className={s.more}
            onClick={() => {
              const el = list.current!;
              if (direction === "up") el.scrollTop = 0;
              else el.scrollTop += Math.max(24, el.clientHeight - 24);
            }}
          >
            {direction === "up" ? (
              <>
                В начало <ChevronUp size={15} />
              </>
            ) : (
              <>
                Ещё свойства <ChevronDown size={15} />
              </>
            )}
          </button>
        )}
      </div>
      <div
        ref={list}
        className={s.rows}
        role="region"
        aria-label="Свойства предмета"
      >
        {children}
      </div>
    </>
  );
}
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
  if (f.option !== undefined)
    return (
      <button
        title={
          f.id === "category" ? "Сравнить разные базы одного класса" : f.label
        }
        aria-pressed={f.enabled}
        onClick={toggle}
      >
        <small aria-hidden="true">{f.enabled ? "◆" : "◇"}</small>
        {f.id === "name" ? "Имя" : f.id === "type" ? "База" : f.label}
        {dropped && <span className={s.roll}>Снят при расширении</span>}
      </button>
    );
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
        ) : f.template && !f.template.includes("#") ? null : (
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
function Estimate({
  amount,
  range,
  rating,
  children,
}: {
  amount: ReactNode;
  range: ReactNode;
  rating?: ReturnType<typeof reliability>;
  children: ReactNode;
}) {
  return (
    <section className={s.value} aria-live="polite">
      <details>
        <summary>
          <span className={s.caption}>
            Примерная стоимость <ChevronDown size={14} />
          </span>
          <strong>≈ {amount}</strong>
          <span className={s.metrics}>
            <span>
              Диапазон <b>{range}</b>
            </span>
            {rating && (
              <span>
                Надёжность{" "}
                <b className={s[rating]}>
                  {
                    { high: "Высокая", medium: "Средняя", low: "Низкая" }[
                      rating
                    ]
                  }
                </b>
              </span>
            )}
          </span>
        </summary>
        <div className={s.calculation}>{children}</div>
      </details>
    </section>
  );
}
function Valuation({
  item,
  p,
  comparison,
  loading,
  modified,
  widened,
}: {
  item: Parsed;
  p: Panel;
  comparison?: Comparison;
  loading: boolean;
  modified: boolean;
  widened: boolean;
}) {
  const { book, estimate, settings } = p;
  const market = comparison?.estimate;
  const unique = item.rarity === "Unique" ? uniqueQuote(book, item) : undefined;
  const value =
    item.rarity === "Rare"
      ? estimate?.Value
      : item.rarity === "Unique"
        ? unique?.value
        : itemQuote(book, item);
  const fmt = (n: number) =>
    money(n, book ? settings.currency : "Exalted", book);
  const price = (n: number) => <Price price={fmt(n)} />;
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
    return (
      <Estimate
        amount={<Price price={adjusted} />}
        range={
          market.low === market.high ? (
            price(market.low)
          ) : (
            <>
              {price(market.low)} – {price(market.high)}
            </>
          )
        }
        rating={reliability(market, widened)}
      >
        <div>
          PoE2 Trade ·{" "}
          {market.adjusted
            ? "С поправкой на характеристики"
            : "Медиана предложений"}
          {settings.tradeStatus === "securable" && " · Мгновенный выкуп"}
          {(raw?.amount !== adjusted?.amount ||
            raw?.currency !== adjusted?.currency) && (
            <small>
              Медиана без поправки <Price price={raw} />
            </small>
          )}
        </div>
        {sample}
        {(market.outliers > 0 || market.stale > 0) && (
          <small>
            {[
              market.outliers > 0 && `Отброшено аномалий: ${market.outliers}`,
              market.stale > 0 && `Старше 7 д: ${market.stale}`,
            ]
              .filter(Boolean)
              .join(" · ")}
          </small>
        )}
        {value != null && (
          <small>
            {reference} ≈ {price(value)}
          </small>
        )}
        <small>
          Надёжность зависит от числа аналогов и разброса цен.
          {widened && " Поиск расширен."}
        </small>
      </Estimate>
    );
  }
  if (estimate && value) {
    return (
      <Estimate
        amount={price(value)}
        range={
          <>
            {estimate.Low === 0 ? "0" : price(estimate.Low)} –{" "}
            {estimate.High ? price(estimate.High) : "∞"}
          </>
        }
      >
        Прогноз StashSage · Аналогов {estimate.Count}
        {estimate.Median ? <> · Медиана {price(estimate.Median)}</> : null}
        {sample}
      </Estimate>
    );
  }
  return (
    <section className={s.value}>
      <div>
        {item.count > 1 ? item.count + " × " : ""}
        {item.rarity === "Unique"
          ? (unique?.label ?? "Базовая цена без учёта роллов")
          : "Стоимость предмета"}
      </div>
      <strong>
        {value ? (
          <>≈ {price(value)}</>
        ) : p.estimating || loading ? (
          "Оценка…"
        ) : modified ? (
          "Фильтры изменены"
        ) : (
          "Недостаточно данных"
        )}
      </strong>
      {sample}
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
    </section>
  );
}
function Details({ item, p }: { item: Parsed; p: Panel }) {
  const auto =
    ["Rare", "Magic", "Unique", "Normal"].includes(item.rarity) ||
    (item.rarity === "Gem" &&
      !item.base.startsWith("Uncut ") &&
      item.filters.some((f) => f.id === "gem_level"));
  const itemClass =
    item.filters.find((f) => f.id === "category")?.option || item.base;
  const [broad, setBroad] = useState(false);
  const baseAutoRows = useRef<Filter[]>(
    auto ? similar(item.filters, false) : item.filters,
  );
  const initialHabits = useRef(loadHabits());
  const habitRecorded = useRef(false);
  const [rows, set] = useState(() =>
    auto
      ? applyHabits(itemClass, baseAutoRows.current, initialHabits.current)
      : item.filters,
  );
  const [custom, setCustom] = useState(false);
  const [autoBroadened, setAutoBroadened] = useState(false);
  const [showTotals, setShowTotals] = useState(true);
  const firstTotal = rows.findIndex((f) => f.tag === "pseudo");
  const combined = rows.filter((f) => f.tag === "pseudo");
  const activeTotals = combined.filter((f) => f.enabled).length;
  const [submitted, submit] = useState(
    auto ? { filters: rows, automatic: true } : null,
  );
  const dropped = submitted?.automatic
    ? rows.findIndex((f, i) => !f.enabled && submitted.filters[i].enabled)
    : -1;
  const [fetched, setFetched] = useState<{
    result: TradeResult;
    ask: SearchAsk;
  }>();
  const [loading, pending] = useState(false);
  const [error, warn] = useState("");
  const league = p.book?.League || p.settings.league;
  const tradeStatus = p.settings.tradeStatus;
  const craftTips = nonGearGuides(item);
  const unidUniques =
    item.rarity === "Unique" && !item.identified
      ? unidentifiedUniques(p.book, item.base)
      : undefined;

  function recordHabits(nextRows: Filter[]) {
    if (!auto) return;
    const switches = nextRows.flatMap((f, i) => {
      if (f.group !== "stat" && f.group !== "equipment_filters") return [];
      const base = baseAutoRows.current[i]?.enabled ?? false;
      return [{ key: habitKey(itemClass, f), base, now: f.enabled }];
    });
    const updated = learnHabits(
      initialHabits.current,
      switches,
      habitRecorded.current,
    );
    habitRecorded.current = true;
    saveHabits(updated);
  }

  useEffect(() => {
    if (!league || !submitted) return;
    let active = true;
    pending(true);
    const search = (filters: Filter[]) =>
      window.lens.listings(
        p.revision!,
        league,
        tradeQuery(filters, tradeStatus),
      );
    const store = (data: TradeResult, usedFilters: Filter[]) =>
      setFetched({ result: data, ask: askFromFilters(league, usedFilters) });
    async function run({ filters, automatic }: NonNullable<typeof submitted>) {
      try {
        const data = await search(filters);
        if (!active) return;
        if (!automatic) return store(data, filters);
        // A non-empty Trade page can still fail local sum checks. Currency
        // rates arriving late must never trigger another Trade request.
        const first = compare(data, item, filters);
        if (first.offers.some((o) => o.matched === first.targetCount))
          return store(data, filters);
        let baseFilters = filters;
        let baseData = data;
        let baseCmp = first;
        let loosened = false;
        // When exact thresholds return zero results, widen numeric bounds by
        // 10% first so all defining stats stay intact before dropping a mod.
        if (!first.offers.length) {
          const soft = loosenActive(filters, item.filters);
          if (soft) {
            const softData = await search(soft);
            if (!active) return;
            const softCmp = compare(softData, item, soft);
            if (softCmp.offers.some((o) => o.matched === softCmp.targetCount)) {
              setBroad(true);
              setAutoBroadened(true);
              set(soft);
              setCustom(true);
              return store(softData, soft);
            }
            baseFilters = soft;
            baseData = softData;
            baseCmp = softCmp;
            loosened = true;
          }
        }
        const fallback = wider(baseFilters);
        if (!fallback) {
          if (loosened) {
            setBroad(true);
            setAutoBroadened(true);
            set(baseFilters);
            setCustom(true);
          }
          return store(baseData, baseFilters);
        }
        if (baseCmp.offers.length) store(baseData, baseFilters);
        let expanded: TradeResult;
        try {
          expanded = await search(fallback);
        } catch (e) {
          if (baseCmp.offers.length) return;
          throw e;
        }
        if (!active) return;
        if (baseCmp.offers.length) {
          const next = compare(expanded, item, fallback);
          if (!next.offers.some((o) => o.matched === next.targetCount)) return;
        }
        if (loosened) {
          setBroad(true);
          setAutoBroadened(true);
        }
        set(fallback);
        setCustom(true);
        store(expanded, fallback);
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
  }, [submitted, league, p.revision, tradeStatus]);

  const currentAsk = league ? askFromFilters(league, rows) : null;
  const localSiftActive = !!(
    fetched &&
    currentAsk &&
    coversAsk(fetched.ask, currentAsk)
  );
  const result = localSiftActive
    ? siftTradeResult(fetched!.result, fetched!.ask, currentAsk!)
    : undefined;

  function changeRows(next: Filter[]) {
    set(next);
    recordHabits(next);
    setAutoBroadened(false);
    submit(null);
    pending(false);
    warn("");
  }
  const comparison =
    result && compare(result, item, rows, p.book, submitted?.automatic);
  function row(f: Filter, i: number) {
    if (f.tag === "pseudo" && !showTotals && !f.enabled && i !== dropped)
      return null;
    return (
      <Row
        key={i}
        f={f}
        dropped={i === dropped}
        change={(patch) => {
          setCustom(true);
          changeRows(editFilter(rows, i, patch));
        }}
      />
    );
  }
  const options = rows.map((f, i) =>
    f.option !== undefined ? row(f, i) : null,
  );
  const properties = rows.map((f, i) =>
    f.option === undefined ? row(f, i) : null,
  );
  function openBrowser() {
    try {
      window.lens.trade(tradeURL(rows, league, result?.id, tradeStatus));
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
          {custom &&
            (dropped >= 0
              ? " · Поиск расширен"
              : autoBroadened
                ? " · Допуск −10%"
                : localSiftActive && !submitted
                  ? " · Фильтр локально"
                  : " · Свой выбор")}
        </span>
        {["Normal", "Magic", "Rare"].includes(item.rarity) && (
          <button
            aria-label="Открыть в Item Craft Helper"
            title="Открыть эту вещь в Item Craft Helper"
            onClick={() => window.lens.sendToCraft(p.text)}
          >
            <Hammer size={16} />
          </button>
        )}
        <button aria-label="Настройки" onClick={() => window.lens.settings()}>
          <Settings size={17} />
        </button>
        <button
          aria-label="Закрыть"
          title="Закрыть (Esc)"
          onClick={() => window.lens.close()}
        >
          <X size={17} />
        </button>
      </header>
      <article>
        <h1 style={{ color: colors[item.rarity] }}>
          {item.name}
          {item.base !== item.name && <span> · {item.base}</span>}
        </h1>
        <Properties options={options}>
          {firstTotal < 0 ? (
            properties
          ) : (
            <>
              {properties.slice(0, firstTotal)}
              <button
                type="button"
                className={s.totals}
                aria-expanded={showTotals}
                onClick={() => setShowTotals(!showTotals)}
              >
                <Sigma size={15} /> Суммарные фильтры
                <span>
                  {activeTotals} / {combined.length}
                </span>
                <ChevronDown size={15} />
              </button>
              {properties.slice(firstTotal)}
            </>
          )}
        </Properties>
      </article>
      {unidUniques && (
        <section className={s.unidBox} aria-label="Возможные уникальные предметы">
          <div className={s.unidHead}>
            <strong>Неопознанный уник · {item.base}</strong>
            <span>
              {unidUniques.candidates.length === 1 ? (
                <Price
                  price={money(unidUniques.max, p.settings.currency, p.book)}
                />
              ) : (
                <>
                  <Price
                    price={money(unidUniques.min, p.settings.currency, p.book)}
                  />{" "}
                  –{" "}
                  <Price
                    price={money(unidUniques.max, p.settings.currency, p.book)}
                  />
                </>
              )}
            </span>
          </div>
          <ul className={s.unidList}>
            {unidUniques.candidates.map((u) => (
              <li key={u.name}>
                <span>{u.name}</span>
                <Price price={money(u.price, p.settings.currency, p.book)} />
              </li>
            ))}
          </ul>
        </section>
      )}
      {craftTips.length > 0 && (
        <details className={s.craftTips}>
          <summary>Подсказки по улучшению ({craftTips.length})</summary>
          <ul>
            {craftTips.map((tip) => (
              <li key={tip.id} className={tip.blocked ? s.tipBlocked : undefined}>
                <strong>{tip.title}</strong>
                {tip.risk === "high" && <span className={s.tipRisk}>риск</span>}
                {tip.blocked && <span className={s.tipDone}> · {tip.blocked}</span>}
                <div>{tip.summary}</div>
              </li>
            ))}
          </ul>
        </details>
      )}
      <Valuation
        item={item}
        p={p}
        comparison={comparison}
        loading={loading}
        modified={auto && !submitted && !localSiftActive}
        widened={dropped >= 0}
      />
      {comparison && (
        <Offers
          key={result?.at}
          offers={comparison.offers}
          commonLines={comparison.commonLines}
          targetCount={comparison.targetCount}
          closest={submitted?.automatic}
        />
      )}
      {error && <div role="alert">{error}</div>}
      <footer>
        {item.filters.some((f) => f.min != null || f.max != null) && (
          <div className={s.modes} role="radiogroup" aria-label="Допуск поиска">
            {[false, true].map((next) => (
              <label
                key={String(next)}
                title={
                  next
                    ? "Расширить границы на 10%"
                    : "Исходные значения предмета"
                }
              >
                <input
                  type="radio"
                  name="tolerance"
                  value={next ? "broad" : "exact"}
                  checked={broad === next}
                  onChange={() => {
                    setBroad(next);
                    changeRows(
                      loosen(item.filters, next).map((f, i) => ({
                        ...f,
                        id: rows[i].id,
                        enabled: rows[i].enabled,
                      })),
                    );
                  }}
                />
                {next ? "Broad (−10%)" : "Quick Price"}
              </label>
            ))}
          </div>
        )}
        <button
          disabled={loading || !league || !rows.some((x) => x.enabled)}
          onClick={() => {
            warn("");
            setFetched(undefined);
            submit({ filters: rows, automatic: false });
          }}
        >
          <Search size={16} />{" "}
          {loading
            ? "Ищу аналоги…"
            : localSiftActive && !submitted
              ? "Обновить на Trade"
              : "Найти аналоги"}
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
