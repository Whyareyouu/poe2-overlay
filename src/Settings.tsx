import { useState } from "react";
import {
  Coins,
  Keyboard,
  ScanLine,
  Monitor,
  Cog,
  Eye,
  Check,
  KeyRound,
  RotateCcw,
} from "lucide-react";
import { defaults, type Panel, type Settings as Config } from "./model";
import { age, money } from "./price";
import s from "./settings.module.css";
const tabs = [
  ["Основные", Cog],
  ["Оверлей", Monitor],
  ["Оценка", Coins],
] as const;
function Hotkey({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (v: string) => void;
}) {
  const [active, focus] = useState(false);
  return (
    <label className={s.key}>
      {label}
      <input
        readOnly
        value={active ? "Нажмите клавиши" : value}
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
    </label>
  );
}
export function Settings({ p }: { p: Panel }) {
  const [draft, set] = useState<Config>(p.settings);
  const [tab, select] = useState(0),
    [status, note] = useState(""),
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
    k: "seer" | "expedition" | "ritual" | "startup",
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
    <main className={s.page}>
      <header>
        <img src="./lens.png" width={48} height={48} />
        <div>
          <h1>Wraeclast Lens</h1>
          <small>PATH OF EXILE 2 · EN</small>
        </div>
        <span className={s.market} data-ok={book && !book.Stale && !p.issue}>
          {book ? book.League : "PoE2 Scout"}
          <small>
            {book ? age(book) : p.issue ? "Нет связи" : "Обновление цен…"}
          </small>
        </span>
      </header>
      <nav>
        {tabs.map(([t, Icon], i) => (
          <button key={i} aria-pressed={tab === i} onClick={() => select(i)}>
            <Icon size={16} /> {t}
          </button>
        ))}
      </nav>
      <div className={s.body}>
        {tab === 0 && (
          <>
            <h2>
              <Coins /> Рынок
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
                      {l === "Auto" ? "Авто · ex → c → div" : l + " Orb"}
                    </option>
                  ))}
                </select>
              </label>
            </section>
            <h2>
              <Keyboard /> Горячие клавиши
            </h2>
            <section className={s.two}>
              <Hotkey
                label="Оценка предмета"
                value={draft.item}
                onChange={(item) => patch({ item })}
              />
              <Hotkey
                label="Сканирование окна"
                value={draft.scan}
                onChange={(scan) => patch({ scan })}
              />
            </section>
            <p>
              Нажмите на поле для переназначения. Esc скрывает подсказку.
              Сочетания работают в окне игры.
            </p>
            <h2>
              <ScanLine /> Распознавание наград
            </h2>
            <section className={s.options}>
              {toggle("ritual", "Ритуал")}
              {toggle("seer", "Nameless Seer")}
              {toggle("expedition", "Экспедиция")}
            </section>
            <p>
              Проверка предмета копирует его текст через Ctrl+C. Сканирование
              обрабатывает один снимок окна локально. Для обновления нажмите
              сочетание ещё раз.
            </p>
          </>
        )}
        {tab === 1 && (
          <>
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
              <label>
                Скрыть через, сек. (0 — вручную)
                <input
                  type="number"
                  min="0"
                  max="600"
                  value={draft.seconds}
                  onChange={(e) => patch({ seconds: +e.target.value })}
                />
              </label>
              <label>
                Минимальная цена награды, ex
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
              <Coins /> Курс обмена
            </h2>
            <section className={s.two}>
              <label>
                1 Divine Orb
                <strong>{money(book?.Rates.divine, "Exalted", book)}</strong>
              </label>
              <label>
                1 Chaos Orb
                <strong>{money(book?.Rates.chaos, "Exalted", book)}</strong>
              </label>
            </section>
            <p>
              PoE2 Scout · обновление раз в 15 минут. Для уникальных предметов
              показана базовая цена. Стоимость конкретных роллов проверяйте
              через поиск аналогов.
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
              Без ключа доступен поиск на Trade.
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
        <button onClick={window.lens.demo}>
          <Eye size={16} /> Пример оценки
        </button>
        <button className={s.primary} disabled={busy} onClick={save}>
          <Check size={17} /> Сохранить
        </button>
      </footer>
    </main>
  );
}
