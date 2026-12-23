import { useEffect, useState, useRef } from "react";
import {
  Link2,
  UserRound,
  ScrollText,
  Map,
  Hammer,
  Waypoints,
  Settings as Cog,
  LockKeyhole,
  Crown,
  ChevronDown,
  ArrowLeft,
  RefreshCw,
  FileUp,
  PanelLeftClose,
  PanelLeftOpen,
} from "lucide-react";
import type { Panel } from "../model";
import { age } from "../price";
import { Settings } from "../Settings";
import { Character } from "./Character";
import { Trades } from "./Trades";
import { Campaign } from "./Campaign";
import { Craft } from "./Craft";
import { Corners, Heading, Modal, useStored } from "./shared";
import { examples, parseHero, type Account, type Hero } from "./profile";
import "./dashboard.css";

const pages = {
  character: ["Персонаж", UserRound],
  trades: ["История сделок", ScrollText],
  campaign: ["Гайды по актам", Map],
  craft: ["Item Craft Helper", Hammer],
  build: ["Build Helper", Waypoints],
  settings: ["Настройки", Cog],
} as const;
type Page = keyof typeof pages;
export function Dashboard({ p }: { p: Panel }) {
  const [page, go] = useState<Page>(
    p.openCraft ? "craft" : p.openSettings ? "settings" : "character",
  );
  const [settingsTab, tab] = useState(0);
  const [account, setAccount] = useState<Account>({
    linked: false,
    configured: false,
    names: [],
  });
  const [local, setLocal, failed] = useStored<Hero[]>("localHeroes", []);
  const [choice, choose] = useStored<string>("selectedHero", "");
  const [collapsed, setCollapsed] = useStored<boolean>("sidebarCollapsed", false);
  const [dialog, open] = useState<"select" | "link">();
  const [busy, wait] = useState(false);
  const [error, warn] = useState("");
  const main = useRef<HTMLElement>(null);
  const personal = account.hero ? [account.hero, ...local] : local;
  const options = personal.length ? personal : examples;
  const hero = options.find((v) => v.name === choice) ?? options[0];
  const demo = !personal.length;
  const close = () => {
    open(undefined);
    warn("");
  };
  const navigate = (next: Page) => {
    go(next);
    if (next === "settings") tab(0);
    close();
  };
  useEffect(() => {
    if (p.openCraft) navigate("craft");
    else if (p.openSettings) navigate("settings");
  }, [p]);
  useEffect(() => {
    main.current?.scrollTo(0, 0);
  }, [page]);
  async function connect(
    action: Parameters<typeof window.lens.account>[0],
    name?: string,
  ) {
    wait(true);
    warn("");
    try {
      const result = await window.lens.account(action, name);
      setAccount(result);
      if (
        result.hero &&
        !(action === "list" && local.some((v) => v.name === choice))
      )
        choose(result.hero.name);
      if (action !== "list") close();
      if (action === "get") go("character");
    } catch (e) {
      if (action === "list")
        setAccount((prev) => ({ ...prev, configured: true }));
      warn((e as Error).message.replace(/^.*Error: /, ""));
    } finally {
      wait(false);
    }
  }
  useEffect(() => {
    void connect("list", choice);
  }, []);
  async function load(file: File) {
    try {
      if (file.size > 5000000) throw Error("Файл больше 5 МБ.");
      const data = JSON.parse(await file.text());
      const heroes = (
        Array.isArray(data?.characters) ? data.characters : [data]
      ).map(parseHero) as Hero[];
      if (!heroes.length) throw Error("Файл не содержит персонажей.");
      setLocal((prev) => [
        ...heroes,
        ...prev.filter((v) => !heroes.some((h) => v.name === h.name)),
      ]);
      choose(heroes[0].name);
      close();
      go("character");
    } catch (e) {
      warn(
        e instanceof SyntaxError
          ? "Некорректный файл JSON."
          : (e as Error).message,
      );
    }
  }
  function nav(key: Page) {
    const [text, Icon] = pages[key],
      locked = key === "build";
    return (
      <button
        aria-current={page === key ? "page" : undefined}
        title={text}
        aria-label={text}
        data-page={key}
        className={
          "nav plain" + (page === key ? " active" : "") + (locked ? " dim" : "")
        }
        onClick={() => navigate(key)}
      >
        <Icon size={18} />
        <span className="nav-text">{text}</span>
        {locked && page !== key && (
          <LockKeyhole className="right nav-lock" size={13} />
        )}
      </button>
    );
  }
  const { book } = p;
  const [title, Icon] = pages[page];
  const linked = account.linked;
  const accountButton = (
    <button className="btn main" disabled={busy} onClick={() => open("link")}>
      <Link2 size={18} />
      {busy
        ? "Загрузка…"
        : linked
          ? "Управление аккаунтом"
          : "Привязать аккаунт"}
    </button>
  );
  return (
    <div className={"dashboard" + (collapsed ? " collapsed" : "")}>
      <header>
        <img className="logo" src="./lens.png" alt="" />
        <div className="brand">Wraeclast Lens</div>
        <div className="crumb">
          <span>/</span>
          <span>{title}</span>
        </div>
        <div
          className="right row small status"
          title={p.issue || (book ? age(book) : "Обновление цен…")}
        >
          <i
            className={"dot" + (!book || book.Stale || p.issue ? " stale" : "")}
          />
          {p.issue || book?.Stale
            ? "Цены устарели"
            : book
              ? "Цены обновлены"
              : "Загрузка цен…"}
        </div>
        <div className="div" />
        <button
          className="league plain"
          title="Настройки лиги и валюты"
          onClick={() => {
            navigate("settings");
            tab(2);
          }}
        >
          <Crown size={15} className="gold" />
          <span>{book?.League || p.settings.league || "Лига · Авто"}</span>
          <ChevronDown size={14} />
        </button>
      </header>
      <aside aria-label="Разделы">
        <button
          className="nav plain sidebar-toggle"
          title={collapsed ? "Развернуть меню" : "Свернуть меню"}
          aria-label={collapsed ? "Развернуть меню" : "Свернуть меню"}
          aria-expanded={!collapsed}
          onClick={() => setCollapsed(!collapsed)}
        >
          {collapsed ? <PanelLeftOpen size={18} /> : <PanelLeftClose size={18} />}
          <span className="nav-text">Свернуть</span>
        </button>
        <div className="navline top" />
        <div className="label">Обзор</div>
        {nav("character")}
        {nav("trades")}
        {nav("campaign")}
        <div className="navline" />
        <div className="label">Помощники</div>
        {nav("craft")}
        {nav("build")}
        <div className="grow" />
        <div className="navline bottom" />
        {nav("settings")}
      </aside>
      <main ref={main}>
        {failed && (
          <p role="alert">Не удалось сохранить персонажей на диске.</p>
        )}
        {error && !dialog && (
          <button className="btn" onClick={() => open("link")}>
            {error}
          </button>
        )}
        {page === "character" && (
          <Character
            key={hero.name}
            hero={hero}
            demo={demo}
            select={() => open("select")}
          />
        )}
        {page === "trades" && <Trades />}
        {page === "campaign" && (
          <Campaign key={hero.name} owner={demo ? "guest" : hero.name} />
        )}
        {page === "craft" && <Craft />}
        {page === "build" && (
          <>
            <Heading title="Помощники" />
            <section className="empty panel">
              <Corners />
              <div className="medallion">
                <Icon size={46} />
              </div>
              <div className="label">В разработке</div>
              <h1>{title}</h1>
              <p>Здесь появится помощник по сборке персонажа.</p>
              <button className="btn" onClick={() => navigate("character")}>
                <ArrowLeft size={17} />К персонажу
              </button>
            </section>
          </>
        )}
        <div hidden={page !== "settings"}>
          <Settings
            tab={settingsTab}
            select={tab}
            p={p}
            linked={linked}
            accountButton={accountButton}
          />
        </div>
      </main>
      {dialog && (
        <Modal
          title={
            dialog === "select" ? "Сменить персонажа" : "Аккаунт Path of Exile"
          }
          close={close}
        >
          {dialog === "select" && (
            <>
              {demo && (
                <p>
                  Показаны примеры. Импортируйте своего персонажа или привяжите
                  аккаунт.
                </p>
              )}
              {account.names.map((name) => (
                <button
                  key={name}
                  disabled={busy}
                  className="btn"
                  onClick={() => connect("get", name)}
                >
                  {name} · PoE 2 <RefreshCw size={15} />
                </button>
              ))}
              {(demo ? examples : local).map((v, i) => (
                <div key={i} className="row">
                  <button
                    className="btn grow"
                    onClick={() => {
                      choose(v.name);
                      close();
                    }}
                  >
                    {v.name} · {v.ascendancy || v.class} · {v.level}
                  </button>
                  {!demo && (
                    <button
                      className="btn"
                      onClick={() => {
                        if (confirm("Удалить локальную копию " + v.name + "?"))
                          setLocal(local.filter((x) => x !== v));
                      }}
                    >
                      Удалить
                    </button>
                  )}
                </div>
              ))}
              {!linked && accountButton}
            </>
          )}
          {dialog === "link" && (
            <>
              {linked ? (
                <>
                  <p>
                    Аккаунт подключён. Персонажей PoE 2 в списке —{" "}
                    {account.names.length}.
                  </p>
                  <button
                    disabled={busy}
                    className="btn"
                    onClick={() => connect("disconnect")}
                  >
                    Отвязать аккаунт
                  </button>
                </>
              ) : account.configured ? (
                <p>
                  Войдите на сайте Path of Exile в браузере и разрешите чтение
                  персонажей.
                </p>
              ) : (
                <p>
                  Для входа через сайт нужен зарегистрированный клиент GGG.
                  Запустите приложение с переменными POE_CLIENT_ID и
                  POE_CONTACT. Адрес возврата — http://127.0.0.1:8080/callback.
                  Пока доступен импорт JSON.
                </p>
              )}
              {account.configured && (
                <button
                  disabled={busy}
                  className="btn main"
                  onClick={() => connect("connect")}
                >
                  {busy
                    ? "Ожидание входа…"
                    : linked
                      ? "Войти заново"
                      : "Войти через Path of Exile"}
                </button>
              )}
            </>
          )}
          <label className="row">
            <FileUp size={18} />
            Импорт персонажа
            <input
              type="file"
              accept=".json,application/json"
              onChange={(e) => {
                const f = e.target.files?.[0];
                if (f) void load(f);
                e.target.value = "";
              }}
            />
          </label>
          <p className="sub">
            JSON из API PoE 2 с полями name, class, level и equipment. Файл
            читается на этом компьютере.
          </p>
          {error && <p role="alert">{error}</p>}
        </Modal>
      )}
    </div>
  );
}
