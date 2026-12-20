import { useState } from "react";
import {
  CalendarDays,
  ArrowDownLeft,
  ArrowUpRight,
  ArrowDown,
  Scale,
  Search,
  Download,
  Plus,
} from "lucide-react";
import { examples } from "./profile";
import { CurrencyIcon } from "../Currency";
import { Heading, Slot, Corners, Modal, useStored } from "./shared";
import { type Deal, filterDeals, totals, csv } from "./ledger";
const units = ["Exalted Orb", "Chaos Orb", "Divine Orb"];
const sample = (
  [
    [0, -320, "Keldran", 12, 42],
    [5, 480, "MiraAsh", 12, 8],
    [6, 215, "ShadeVale", 11, 53],
    [3, -180, "Thornfield", 11, 24],
    [2, -64, "AshenFox", 10, 52],
    [7, 120, "RivenOak", 10, 17],
  ] as const
).map(([idx, value, player, h, m]) => {
  const { name, base } = examples[0].gear[idx];
  return {
    item: name,
    base,
    player,
    value,
    unit: units[0],
    at: new Date().setHours(h, m, 0, 0),
    id: "example" + idx,
  };
});
const metrics = [
  [ArrowDownLeft, "Продано", "pos"],
  [ArrowUpRight, "Куплено", "neg"],
  [Scale, "Баланс", "gold"],
] as const;
function localTime(at: number) {
  return new Date(at - new Date(at).getTimezoneOffset() * 60000)
    .toISOString()
    .slice(0, 16);
}
export function Trades() {
  const [deals, set, failed] = useStored<Deal[]>("ledger", []);
  const [showSample, preview] = useStored("showSampleTrades", true);
  const demo = deals.length === 0 && showSample;
  const [search, query] = useState(""),
    [side, filter] = useState(0),
    [days, period] = useState(1),
    [unit, currency] = useState(units[0]);
  const [edit, open] = useState<Deal>();
  const rows = filterDeals(demo ? sample : deals, search, side, days, unit);
  const amounts = totals(rows);
  const icon = (size: number) => <CurrencyIcon name={unit} size={size} />;
  const price = (v: number, sign = false) => (
    <span className={"price" + (Math.abs(v) >= 100000 ? " long" : "")}>
      {v > 0 && sign ? "+" : ""}
      {v.toLocaleString("ru-RU", { maximumFractionDigits: 4 })}
      {icon(sign || v < 0 ? 24 : 30)}
    </span>
  );
  function exportRows() {
    const link = document.createElement("a");
    link.href = URL.createObjectURL(
      new Blob(["\uFEFF", csv(rows)], { type: "text/csv;charset=utf-8" }),
    );
    link.download =
      "Wraeclast-Lens-" + localTime(Date.now()).slice(0, 10) + ".csv";
    link.click();
    setTimeout(() => URL.revokeObjectURL(link.href), 1000);
  }
  return (
    <>
      <Heading title="История сделок">
        {demo && (
          <button className="plain gold small" onClick={() => preview(false)}>
            Пример · Скрыть
          </button>
        )}
        <label className="btn flat">
          <CalendarDays size={17} />
          <select
            className="plain"
            aria-label="Период"
            value={days}
            onChange={(e) => period(+e.target.value)}
          >
            {[
              [1, "Сегодня"],
              [7, "7 дней"],
              [30, "30 дней"],
              [0, "Всё время"],
            ].map(([v, s]) => (
              <option key={v} value={v}>
                {s}
              </option>
            ))}
          </select>
        </label>
        <label className="btn flat">
          {icon(24)}
          <select
            className="plain"
            aria-label="Валюта сделок"
            value={unit}
            onChange={(e) => currency(e.target.value)}
          >
            {units.map((s) => (
              <option key={s}>{s}</option>
            ))}
          </select>
        </label>
        <button
          className="btn main"
          onClick={() =>
            open({
              id: "",
              item: "",
              player: "",
              base: "",
              value: 1,
              unit,
              at: Date.now(),
            })
          }
        >
          <Plus size={16} />
          Добавить
        </button>
      </Heading>
      <div className="panel metrics">
        <Corners />
        {metrics.map(([Icon, k, c], i) => (
          <div className="metric" key={k}>
            <div className="row">
              <span className={"row " + c}>
                <Icon size={19} />
              </span>
              {k}
            </div>
            <div className={c}>{price(amounts[i], i === 2)}</div>
          </div>
        ))}
      </div>
      <section className="panel history">
        <div className="row tradebar">
          <div className="seg">
            {["Все сделки", "Покупки", "Продажи"].map((n, i) => (
              <button
                key={n}
                aria-pressed={side === [0, -1, 1][i]}
                className={"plain " + (side === [0, -1, 1][i] ? "on" : "")}
                onClick={() => filter([0, -1, 1][i])}
              >
                {n}
              </button>
            ))}
          </div>
          <label className="search">
            <Search size={17} />
            <input
              aria-label="Поиск сделок"
              className="plain"
              type="search"
              placeholder="Предмет или игрок"
              value={search}
              onChange={(e) => query(e.target.value)}
            />
          </label>
          <button className="btn" disabled={!rows.length} onClick={exportRows}>
            <Download size={16} />
            Экспорт
          </button>
        </div>
        <div className="tgrid cap">
          <span>Предмет</span>
          <span>Операция</span>
          <span>Цена</span>
          <span>Игрок</span>
          <span className="right row">
            Время
            <ArrowDown size={14} />
          </span>
        </div>
        {!rows.length && (
          <p className="missing muted">Нет сделок по выбранным условиям.</p>
        )}
        {rows.map((r) => (
          <button
            key={r.id}
            className="plain tgrid"
            disabled={demo}
            onClick={() => open(r)}
          >
            <span className="row">
              <Slot base={r.base || r.item} />
              <span className="iname">
                {r.item}
                <span className="sub">{r.base}</span>
              </span>
            </span>
            <span className={"row " + (r.value > 0 ? "pos" : "neg")}>
              {r.value > 0 ? (
                <>
                  <ArrowDownLeft size={17} />
                  Продажа
                </>
              ) : (
                <>
                  <ArrowUpRight size={17} />
                  Покупка
                </>
              )}
            </span>
            {price(r.value, true)}
            <span>{r.player}</span>
            <span className="right time">
              {localTime(r.at).slice(-5)}
              <span className="sub">
                {new Date(r.at).toLocaleDateString("ru-RU", {
                  day: "numeric",
                  month: "short",
                })}
              </span>
            </span>
          </button>
        ))}
        <div className="pagination row small muted">
          Сделок · {rows.length}
          <span className="right">{unit}</span>
        </div>
      </section>
      {failed && <p role="alert">Не удалось сохранить журнал на диске.</p>}
      {edit && (
        <Modal
          title={edit.id ? "Изменить сделку" : "Новая сделка"}
          close={() => open(undefined)}
        >
          <form
            className="deal"
            onSubmit={(e) => {
              e.preventDefault();
              const form = new FormData(e.currentTarget);
              const get = (k: string) => String(form.get(k)).trim();
              const entry = {
                item: get("item"),
                base: get("base"),
                player: get("player"),
                at: new Date(get("at")).getTime(),
                unit: get("unit"),
                value: Number(get("amount")) * Number(get("direction")),
                id: edit.id || crypto.randomUUID(),
              };
              if (
                !entry.item ||
                !entry.player ||
                !Number.isFinite(entry.at) ||
                !Number.isFinite(entry.value) ||
                !entry.value
              )
                return;
              set([entry, ...deals.filter((d) => d.id !== entry.id)]);
              preview(false);
              currency(entry.unit);
              filter(0);
              period(0);
              query("");
              open(undefined);
            }}
          >
            <label>
              Предмет
              <input
                name="item"
                required
                pattern=".*\S.*"
                maxLength={70}
                defaultValue={edit.item}
              />
            </label>
            <label>
              База предмета
              <input name="base" maxLength={70} defaultValue={edit.base} />
            </label>
            <label>
              Игрок
              <input
                name="player"
                required
                pattern=".*\S.*"
                maxLength={60}
                defaultValue={edit.player}
              />
            </label>
            <label>
              Время
              <input
                name="at"
                required
                type="datetime-local"
                max={localTime(Date.now())}
                defaultValue={localTime(edit.at)}
              />
            </label>
            <label>
              Операция
              <select name="direction" defaultValue={Math.sign(edit.value)}>
                <option value={1}>Продажа</option>
                <option value={-1}>Покупка</option>
              </select>
            </label>
            <label>
              Валюта
              <select name="unit" defaultValue={edit.unit}>
                {units.map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label>
              Сумма
              <input
                name="amount"
                type="number"
                min="0.0001"
                step="0.0001"
                max="1000000000"
                required
                defaultValue={Math.abs(edit.value)}
              />
            </label>
            <button className="btn main">Сохранить</button>
            {edit.id && (
              <button
                className="btn"
                type="button"
                onClick={() => {
                  if (confirm("Удалить сделку?")) {
                    set(deals.filter((d) => d.id !== edit.id));
                    open(undefined);
                  }
                }}
              >
                Удалить
              </button>
            )}
          </form>
        </Modal>
      )}
    </>
  );
}
