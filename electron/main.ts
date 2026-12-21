import { PoeAccount } from "./account";
import { registerCraft } from "./craft";
import type { Book } from "../src/price";
import { example, validate } from "./config";
import { readFileSync, existsSync, writeFileSync, renameSync } from "node:fs";
import {
  app,
  safeStorage,
  utilityProcess,
  shell,
  BrowserWindow,
  Tray,
  nativeImage,
  Menu,
  screen,
  ipcMain,
  dialog,
} from "electron";
import path from "node:path";
import { backend } from "./backend";
import { TradeClient } from "./trade";
import { defaults, type Panel, type Bounds } from "../src/model";
const resources = app.isPackaged
  ? process.resourcesPath
  : path.join(__dirname, "..", "bin");

const settings = { ...defaults };
let book: Book | undefined,
  issue = "",
  request = 0;
async function refresh() {
  const id = ++request,
    league = settings.league;
  try {
    if (!book) {
      const cached = await go.call<Book | null>("cache", { league });
      if (id !== request) return;
      if (cached) {
        book = cached;
        if (preferences.isVisible())
          panel(preferences, { mode: "settings", text: "", settings });
      }
    }
    const result = await go.call<Book>("book", { league });
    if (id !== request) return;
    book = result;
    issue = result.Stale ? "Scout недоступен. Цены из кеша." : "";
  } catch (e) {
    if (id !== request) return;
    issue = String(e);
  }
  if (preferences.isVisible())
    panel(preferences, { mode: "settings", text: "", settings });
  if (current && overlay.isVisible()) panel(overlay, current);
}
let tray: Tray,
  preferences: BrowserWindow,
  overlay: BrowserWindow,
  go: ReturnType<typeof backend>;
let revision = 0;
let quitting = false;
const waiting = new Map<BrowserWindow, Panel>();
const ready = new Set<BrowserWindow>();
function panel(w: BrowserWindow, p: Panel) {
  if (!ready.has(w)) {
    waiting.set(w, p);
    return;
  }
  w.webContents.send("panel", { ...p, book, issue, hasKey: !!apiKey });
}
function windowFor(hud: boolean) {
  const area = screen.getPrimaryDisplay().workAreaSize;
  const w = new BrowserWindow({
    width: hud ? 720 : Math.min(1280, area.width),
    height: hud ? 740 : Math.min(856, area.height),
    ...(!hud && {
      minWidth: Math.min(800, area.width),
      minHeight: Math.min(580, area.height),
      titleBarStyle: "hidden" as const,
      titleBarOverlay: { height: 55, color: "#191918", symbolColor: "#d5c6aa" },
    }),
    useContentSize: true,
    icon: path.join(__dirname, "../dist/lens.png"),
    show: false,
    autoHideMenuBar: true,
    backgroundColor: hud ? "#00000000" : "#161614",
    transparent: hud,
    frame: !hud,
    resizable: !hud,
    skipTaskbar: hud,
    alwaysOnTop: hud,
    webPreferences: {
      preload: path.join(__dirname, "preload.cjs"),
      nodeIntegration: false,
      contextIsolation: true,
      sandbox: true,
    },
  });
  w.webContents.setWindowOpenHandler(() => ({ action: "deny" }));
  w.webContents.on("will-navigate", (e) => e.preventDefault());
  w.on("close", (e) => {
    if (!quitting) {
      e.preventDefault();
      if (!hud) w.hide();
    }
  });
  void w.loadFile(path.join(__dirname, "../dist/index.html"));
  return w;
}
let current: Panel | undefined;
let dragging = false;
let itemPosition: Electron.Rectangle | undefined;
function cancelPending() {
  revision++;
  trade.cancel();
  waiting.delete(overlay);
  if (worker) {
    worker.kill();
    worker = undefined;
  }
}
function hide() {
  cancelPending();
  current = undefined;
  overlay.hide();
  void go.call("watch", { visible: false }).catch(console.error);
}
function showDashboard(openSettings = false) {
  panel(preferences, { mode: "settings", text: "", settings, openSettings });
  if (preferences.isMinimized()) preferences.restore();
  preferences.show();
}
function show(p: Panel, b?: Bounds) {
  dragging = false;
  const game = b
    ? screen.screenToDipRect(null, {
        x: b.X,
        y: b.Y,
        width: b.Width,
        height: b.Height,
      })
    : screen.getPrimaryDisplay().workArea;
  const full = p.mode === "scan";
  const savedArea =
    p.mode === "item" && itemPosition
      ? screen.getDisplayMatching(itemPosition).workArea
      : undefined;
  const width = Math.min(
    game.width,
    savedArea?.width ?? game.width,
    Math.round(635 * settings.scale),
  );
  const height = Math.min(
    game.height,
    savedArea?.height ?? game.height,
    Math.round((p.mode === "message" ? 150 : 1160) * settings.scale),
  );
  const right = b && b.MouseX < b.X + b.Width / 2;
  let x = game.x + (right ? game.width - width : 0);
  let y = game.y + Math.floor((game.height - height) / 2);
  if (savedArea && itemPosition) {
    // Keep the title bar reachable after a monitor or scale change.
    const area = savedArea;
    x = Math.max(area.x, Math.min(itemPosition.x, area.x + area.width - width));
    y = Math.max(
      area.y,
      Math.min(itemPosition.y, area.y + area.height - height),
    );
  }
  overlay.setBounds(full ? game : { x, y, width, height });
  overlay.setIgnoreMouseEvents(full || p.mode === "message");
  overlay.setOpacity(settings.opacity);
  if (!current) void go.call("watch", { visible: true }).catch(console.error);
  current = p;
  panel(overlay, p);
  overlay.setAlwaysOnTop(true, "screen-saver");
  overlay.showInactive();
  overlay.moveTop();
}
function message(text: string, b?: Bounds) {
  show({ mode: "message", text, settings }, b);
}
function warn(text: string) {
  if (!quitting) dialog.showErrorBox("Wraeclast Lens", text);
}
let worker: Electron.UtilityProcess | undefined;
function runScan(image: string, b: Bounds) {
  const id = revision;
  const task = (worker = utilityProcess.fork(
    path.join(__dirname, "scanner.cjs"),
  ));
  show({ mode: "message", text: "Распознавание наград…", settings }, b);
  const timeout = setTimeout(() => {
    answered = true;
    if (revision === id)
      message("Распознавание заняло слишком много времени", b);
    task.kill();
  }, 30000);
  let answered = false;
  task.once("exit", () => {
    clearTimeout(timeout);
    if (worker === task) worker = undefined;
    if (!answered && id === revision)
      message("Не удалось запустить распознавание", b);
  });
  task.once("message", (result) => {
    answered = true;
    task.kill();
    if (result.id !== revision) return;
    if (result.error || !result.hits?.length) {
      message(
        result.error ||
          "Награды не найдены. Уберите подсказку и повторите сканирование.",
        b,
      );
      return;
    }
    show({ mode: "scan", text: result.title, hits: result.hits, settings }, b);
  });
  task.postMessage({
    id,
    dir: path.join(__dirname, "../data"),
    settings,
    image,
  });
}
let apiKey = "";
function evaluate(text: string, b: Bounds) {
  const token = revision;
  const estimating = !!(apiKey && book && text.includes("Rarity: Rare"));
  const p: Panel = {
    mode: "item",
    text,
    settings,
    estimating,
    revision: token,
  };
  show(p, b);
  if (estimating)
    go.call<import("../src/price").Estimate>("predict", {
      key: apiKey,
      text,
      league: book!.League,
    })
      .then((estimate) => {
        if (token === revision)
          panel(overlay, (current = { ...p, estimating: false, estimate }));
      })
      .catch((e) => {
        if (token === revision)
          panel(
            overlay,
            (current = { ...p, estimating: false, predictionError: e.message }),
          );
      });
}
const trade = new TradeClient();
function launch() {
  const filename = path.join(app.getPath("userData"), "config.json");
  let cipher = "";
  if (existsSync(filename)) {
    try {
      const saved = JSON.parse(readFileSync(filename, "utf8"));
      Object.assign(settings, validate({ ...defaults, ...saved.settings }));
      cipher = saved.cipher ?? "";
      if (cipher)
        apiKey = safeStorage.decryptString(Buffer.from(cipher, "base64"));
    } catch {
      issue = "Проверьте настройки и ключ StashSage";
    }
  }
  ipcMain.handle("save", async (e, data, key: string, remove: boolean) => {
    if (
      e.sender !== preferences.webContents ||
      typeof key !== "string" ||
      key.length > 1024
    )
      throw Error("Неверный запрос");
    const next = validate(data);
    if (key && !safeStorage.isEncryptionAvailable())
      throw Error("Шифрование Windows недоступно");
    const encrypted = remove
      ? ""
      : key
        ? safeStorage.encryptString(key).toString("base64")
        : cipher;
    await go.call("bind", next);
    try {
      if (next.startup !== settings.startup) {
        if (!app.isPackaged && next.startup)
          throw Error("Автозапуск доступен после установки");
        app.setLoginItemSettings({
          openAtLogin: next.startup,
          args: ["--tray"],
        });
      }
      writeFileSync(
        filename + ".tmp",
        JSON.stringify({ settings: next, cipher: encrypted }),
      );
      renameSync(filename + ".tmp", filename);
    } catch (err) {
      await go.call("bind", settings);
      if (app.isPackaged && next.startup !== settings.startup)
        app.setLoginItemSettings({
          openAtLogin: settings.startup,
          args: ["--tray"],
        });
      throw err;
    }
    if (next.league !== settings.league) {
      book = undefined;
      issue = "";
    }
    Object.assign(settings, next);
    cipher = encrypted;
    apiKey = remove ? "" : key || apiKey;
    panel(preferences, { mode: "settings", text: "", settings });
    void refresh();
  });
  ipcMain.on("demo", (e) => {
    if (e.sender !== preferences.webContents) return;
    cancelPending();
    const area = screen.getDisplayMatching(preferences.getBounds()).workArea;
    const rect = screen.dipToScreenRect(preferences, area);
    evaluate(example, {
      X: rect.x,
      Y: rect.y,
      Width: rect.width,
      Height: rect.height,
      MouseX: rect.x,
      MouseY: rect.y,
    });
  });
  ipcMain.handle("listings", async (event, token, league, query) => {
    if (
      event.sender !== overlay.webContents ||
      current?.mode !== "item" ||
      token !== revision ||
      league !== (book?.League || settings.league)
    )
      throw Error("Карточка устарела");
    return trade.search(league, query);
  });
  ipcMain.on("trade", (event, url: string) => {
    if (
      event.sender !== overlay.webContents ||
      typeof url !== "string" ||
      !url.startsWith("https://www.pathofexile.com/trade2/search/poe2/")
    )
      return;
    void shell.openExternal(url).catch(console.error);
  });
  ipcMain.on("ready", (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w || ![preferences, overlay].includes(w)) return;
    ready.add(w);
    const p = waiting.get(w);
    if (p) panel(w, p);
    waiting.delete(w);
  });
  ipcMain.on("close", (e) => {
    if (e.sender === preferences.webContents) preferences.hide();
    else hide();
  });
  const account = new PoeAccount();
  ipcMain.handle("account", (e, action, name) => {
    if (e.sender !== preferences.webContents) throw Error("Неверное окно");
    return account.run(action, name);
  });
  ipcMain.on("settings", () => showDashboard(true));
  preferences = windowFor(false);
  registerCraft(preferences);
  overlay = windowFor(true);
  // Only a manual move emits will-move. Ignore the initial mouse press
  // if Windows has already started dragging when the Go event arrives.
  overlay.on("will-move", () => {
    dragging = current?.mode === "item";
  });
  overlay.on("moved", () => {
    if (dragging && current?.mode === "item")
      itemPosition = overlay.getBounds();
    dragging = false;
  });
  const icon = nativeImage.createFromPath(
    path.join(__dirname, "../dist/lens.png"),
  );
  tray = new Tray(icon.resize({ width: 24, height: 24 }));
  tray.setToolTip("Wraeclast Lens");
  tray.setContextMenu(
    Menu.buildFromTemplate([
      { label: "Открыть Wraeclast Lens", click: () => showDashboard() },
      { label: "Настройки", click: () => showDashboard(true) },
      { label: "Выход", click: () => app.quit() },
    ]),
  );
  tray.on("click", () => showDashboard());
  go = backend(
    path.join(resources, "lens.exe"),
    app.getPath("userData"),
    ({ kind, data, error }) => {
      if (kind === "hide") return hide();
      if (kind === "click") {
        if (!current || !data || dragging) return;
        const point = screen.screenToDipPoint({
          x: data.bounds.MouseX,
          y: data.bounds.MouseY,
        });
        const rect = overlay.getContentBounds();
        overlay.webContents.send(
          "overlay-click",
          point.x - rect.x,
          point.y - rect.y,
        );
        return;
      }
      if (kind === "item" && !current) return;
      cancelPending();
      if (kind === "warning") {
        console.warn(error);
        message(error);
        return;
      }
      if (kind === "item" || kind === "checking")
        console.info(settings.item, kind, error || "OK");
      if (error || !data) {
        message(error, data ? data.bounds : undefined);
        return;
      }
      if (kind === "checking") {
        show(
          { mode: "message", text: "Читаю описание предмета…", settings },
          data.bounds,
        );
        return;
      }
      if (kind === "item") evaluate(data.text, data.bounds);
      if (kind === "scan") runScan(data.image, data.bounds);
    },
    warn,
  );
  void refresh();
  setInterval(refresh, 15 * 60 * 1000);
  void go.call("bind", settings).catch((e) => {
    showDashboard(true);
    warn(e.message);
  });
  if (!process.argv.includes("--tray")) showDashboard();
}
if (!app.requestSingleInstanceLock()) app.quit();
else {
  app.on("second-instance", () => {
    if (preferences) showDashboard();
  });
  app.on("before-quit", () => {
    quitting = true;
    worker?.kill();
    go?.stop();
  });
  app.on("window-all-closed", () => {});
  app.whenReady().then(launch);
}
