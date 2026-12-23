import { useState, type ReactNode } from "react";
import {
  Coins,
  Keyboard,
  ScanLine,
  Monitor,
  Cog,
  Eye,
  UserRound,
  Pencil,
  Info,
  Check,
  KeyRound,
  RotateCcw,
} from "lucide-react";
import {
  defaults,
  type Panel,
  type Settings as Config,
  type TradeStatus,
} from "./model";
import { age, money } from "./price";
import { CurrencyIcon, Price } from "./Currency";
import { Heading, PanelTitle } from "./dashboard/shared";
import s from "./settings.module.css";
const tabs = [
  ["Основные", Cog],
  ["Оверлей", Monitor],
  ["Оценка", Coins],
] as const;
function Hotkey({
  label,
  description,
  value,
  onChange,
}: {
  label: string;
  description: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const [active, focus] = useState(false);
  return (
    <label className="row setting">
      <span>
        {label}
        <span className="sub">{description}</span>
      </span>
      <span className="hotkey right">
        <Pencil size={15} />
        <input
          readOnly
          aria-label={label}
          value={active ? "Нажмите клавиши" : value.replaceAll("+", " + ")}
          onFocus={() => focus(true)}
          onBlur={() => focus(false)}
          onKeyDown={(e) => {
            if (e.key === "Tab" || e.key === "Escape") return;
            e.preventDefault();
            const k = e.code.replace(/^(Key|Digit)/, "");
            if (!/^([A-Z0-9]|F([1-9]|10|11))$/.test(k)) return;
            onChange(
              [
                e.ctrlKey ? "Ctrl" : "",
                e.altKey ? "Alt" : "",
                e.shiftKey ? "Shift" : "",
                k,
              ]
                .filter(Boolean)
                .join("+"),
            );
            e.currentTarget.blur();
          }}
        />
      </span>
    </label>
  );
}
export function Settings({
  p,
  linked,
  accountButton,
  tab,
  select,
}: {
  tab: number;
  select: (i: number) => void;
  p: Panel;
  linked: boolean;
  accountButton: ReactNode;
}) {
  const [draft, set] = useState<Config>(p.settings);
  const [status, note] = useState(""),
    [busy, wait] = useState(false),
    [key, change] = useState(""),
    [remove, clear] = useState(false);
  function patch(v: Partial<Config>) {
    set({ ...draft, ...v });
    note("");
  }
  const { book } = p;
  async function save() {
    wait(true);
    try {
      await window.lens.save(draft, key.trim(), remove);
      note("Сохранено");
      change("");
      clear(false);
    } catch (e) {
      note((e as Error).message.replace(/^.*Error: /, ""));
    } finally {
      wait(false);
    }
  }
  const toggle = (
    k: "seer" | "expedition" | "ritual" | "warSpoils" | "startup" | "advancedCopy",
    label: string,
  ) => (
    <label className={s.check}>
      <input
        type="checkbox"
        checked={draft[k]}
        onChange={(e) => patch({ [k]: e.target.checked })}
      />
      {label}
    </label>
  );
  return (
    <section className={s.page}>
      <Heading title="Настройки" />
      <nav className="row tabs">
        {tabs.map(([t, Icon], i) => (
          <button
            className={"plain row tab " + (tab === i ? "on" : "")}
            key={i}
            aria-pressed={tab === i}
            onClick={() => select(i)}
          >
            <Icon size={16} /> {t}
          </button>
        ))}
      </nav>
      <div className={tab ? s.body : undefined}>
        {tab === 0 && (
          <>
            <section className="panel">
              <PanelTitle icon={UserRound} title="Аккаунт Path of Exile" />
              <div className="row setting">
                <div className="account">
                  <UserRound size={24} />
                </div>
                <div>
                  {linked ? "Аккаунт привязан" : "Аккаунт не привязан"}
                  <div className="sub">
                    {linked
                      ? "Персонажи доступны на главном экране."
                      : "Привяжите аккаунт, чтобы загрузить персонажей и их экипировку."}
                  </div>
                </div>
                <div className="right">{accountButton}</div>
              </div>
            </section>
            <section className="panel keys">
              <PanelTitle icon={Keyboard} title="Горячие клавиши">
                <button
                  className="plain row gold"
                  onClick={() =>
                    patch({
                      item: defaults.item,
                      scan: defaults.scan,
                      craft: defaults.craft,
                      advancedCopy: defaults.advancedCopy,
                    })
                  }
                >
                  <RotateCcw size={15} />
                  По умолчанию
                </button>
              </PanelTitle>
              <Hotkey
                label="Оценка предмета"
                description="Показывает цену предмета под курсором."
                value={draft.item}
                onChange={(item) => patch({ item })}
              />
              <Hotkey
                label="Сканирование окна"
                description="Распознаёт награды на экране игры."
                value={draft.scan}
                onChange={(scan) => patch({ scan })}
              />
              <Hotkey
                label="Стеш и инвентарь"
                description="Оценивает открытую вкладку стеша и инвентарь с итоговой суммой."
                value={draft.inventory}
                onChange={(inventory) => patch({ inventory })}
              />
              <Hotkey
                label="Обновление крафта"
                description="Копирует вещь под курсором в активную сессию Item Craft Helper."
                value={draft.craft}
                onChange={(craft) => patch({ craft })}
              />
              <label className="row setting">
                <span>
                  Копирование тиров модификаторов
                  <span className="sub">
                    Для расширенного описания предмета используется Ctrl + Alt +
                    C.
                  </span>
                </span>
                <input
                  className="switch right"
                  type="checkbox"
                  role="switch"
                  checked={draft.advancedCopy}
                  onChange={(e) => patch({ advancedCopy: e.target.checked })}
                />
              </label>
            </section>
            <p className="row muted small info">
              <Info size={16} />
              Чтобы изменить сочетание, нажмите на поле справа и введите новые
              клавиши.
            </p>
          </>
        )}
        {tab === 1 && (
          <>
            <h2>
              <ScanLine /> Распознавание наград
            </h2>
            <section className={s.options}>
              {toggle("ritual", "Ритуал")}
              {toggle("warSpoils", "War Spoils")}
              {toggle("seer", "Торговцы и Nameless Seer")}
              {toggle("expedition", "Экспедиция")}
            </section>
            <p>
              Сканирование обрабатывает один снимок окна локально. Для
              обновления нажмите сочетание ещё раз.
            </p>
            <h2>
              <Monitor /> Отображение
            </h2>
            <section className={s.two}>
              <label>
                Масштаб · {Math.round(draft.scale * 100)}%
                <input
                  type="range"
                  min=".65"
                  max="1.5"
                  step=".05"
                  value={draft.scale}
                  onChange={(e) => patch({ scale: +e.target.value })}
                />
              </label>
              <label>
                Непрозрачность · {Math.round(draft.opacity * 100)}%
                <input
                  type="range"
                  min=".35"
                  max="1"
                  step=".01"
                  value={draft.opacity}
                  onChange={(e) => patch({ opacity: +e.target.value })}
                />
              </label>
              <p>Оверлей закрывается по Esc или клику за его пределами.</p>
              <label>
                <span>
                  Минимальная цена награды <CurrencyIcon name="Exalted Orb" />
                </span>
                <input
                  type="number"
                  min="0"
                  step="any"
                  value={draft.floor}
                  onChange={(e) => patch({ floor: +e.target.value })}
                />
              </label>
            </section>
            <h2>
              <Cog /> Приложение
            </h2>
            {toggle("startup", "Запускать при входе в Windows")}
            <p>
              Окно настроек сворачивается в трей. Щёлкните по значку линзы,
              чтобы открыть его снова.
            </p>
            <button
              onClick={() => {
                set(defaults);
                note("Для сброса нажмите «Сохранить»");
              }}
            >
              <RotateCcw size={15} /> Вернуть стандартные настройки
            </button>
          </>
        )}
        {tab === 2 && (
          <>
            <h2>
              <Coins /> Лига и валюта
            </h2>
            <section className={s.two}>
              <label>
                Лига
                <select
                  value={draft.league}
                  onChange={(e) => patch({ league: e.target.value })}
                >
                  <option value="">Текущая лига · Авто</option>
                  {[...new Set([...(book?.Leagues ?? []), draft.league])]
                    .filter(Boolean)
                    .map((l) => (
                      <option key={l}>{l}</option>
                    ))}
                </select>
              </label>
              <label>
                Валюта
                <select
                  value={draft.currency}
                  onChange={(e) => patch({ currency: e.target.value })}
                >
                  {["Auto", "Exalted", "Chaos", "Divine"].map((l) => (
                    <option key={l} value={l}>
                      {l === "Auto" ? "Автоматически" : l + " Orb"}
                    </option>
                  ))}
                </select>
              </label>
              <label>
                Объявления PoE2 Trade
                <select
                  value={draft.tradeStatus}
                  onChange={(e) =>
                    patch({ tradeStatus: e.target.value as TradeStatus })
                  }
                >
                  <option value="available">Выкуп и игроки в сети</option>
                  <option value="securable">Только мгновенный выкуп</option>
                  <option value="online">Только игроки в сети</option>
                </select>
              </label>
            </section>
            <p>{book ? age(book) : p.issue || "Обновление цен…"}</p>{" "}
            <h2>
              <Coins /> Курс обмена
            </h2>
            <section className={s.two}>
              <label>
                <Price price={{ amount: 1, currency: "divine" }} />
                <strong>
                  <Price price={money(book?.Rates.divine, "Exalted", book)} />
                </strong>
              </label>
              <label>
                <Price price={{ amount: 1, currency: "chaos" }} />
                <strong>
                  <Price price={money(book?.Rates.chaos, "Exalted", book)} />
                </strong>
              </label>
            </section>
            <p>
              PoE2 Scout обновляет курсы и базовые цены каждые 15 минут. При
              проверке экипировки оверлей отправляет в PoE2 Trade лигу и фильтры
              вещи. Оценка по объявлениям доступна без ключа.
            </p>
            <h2>
              <KeyRound /> StashSage · {p.hasKey ? "подключён" : "по желанию"}
            </h2>
            <label>
              Персональный ключ API
              <input
                type="password"
                autoComplete="off"
                disabled={remove}
                value={key}
                placeholder={
                  p.hasKey
                    ? "Оставьте пустым, чтобы сохранить ключ"
                    : "Ключ не задан"
                }
                onChange={(e) => change(e.target.value)}
              />
            </label>
            {p.hasKey && (
              <label className={s.check}>
                <input
                  type="checkbox"
                  checked={remove}
                  onChange={(e) => clear(e.target.checked)}
                />
                Удалить сохранённый ключ
              </label>
            )}
            <p>
              При подключении в StashSage будет отправляться текст проверяемой
              редкой вещи и название лиги. Ключ шифруется средствами Windows.
            </p>
          </>
        )}
      </div>
      <div className={s.status} role="status">
        {status ||
          p.issue ||
          "This product is not affiliated with or endorsed by Grinding Gear Games."}
      </div>
      <footer>
        <button className="btn" onClick={() => window.lens.demo()}>
          <Eye size={16} /> Пример оценки
        </button>
        <div className="grow" />
        <button
          className="btn flat"
          disabled={busy}
          onClick={() => {
            set(p.settings);
            change("");
            clear(false);
            note("");
          }}
        >
          Отмена
        </button>
        <button className="btn main" disabled={busy} onClick={save}>
          <Check size={17} /> Сохранить
        </button>
      </footer>
    </section>
  );
}
