import { PoeAccount } from "./account";
import { registerBuild } from "./build";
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
let craftController: ReturnType<typeof registerCraft> | undefined;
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
        craftController?.syncMarket();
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
  craftController?.syncMarket();
}
let tray: Tray,
  preferences: BrowserWindow,
  overlay: BrowserWindow,
  craftOverlay: BrowserWindow,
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

// Pinned Craft Overlay state (independent of temporary Alt+E / Alt+R overlay).
let craftPinned = false;
let craftCollapsed = false;
let craftDragging = false;
let craftPosition: Electron.Rectangle | undefined;
let craftDesiredHeight = 540;
let craftHiddenForScan = false;
let craftHiddenForFocus = false;
let gameFocused = false;
let lastGameBounds: Bounds | undefined;

function syncWatch() {
  const craftVisible = !!(
    craftOverlay &&
    !craftOverlay.isDestroyed() &&
    craftOverlay.isVisible()
  );
  void go
    ?.call("watch", { visible: !!current, craftVisible })
    .catch(console.error);
}

function layoutCraftOverlay() {
  if (!craftOverlay || craftOverlay.isDestroyed()) return;
  const area = craftPosition
    ? screen.getDisplayMatching(craftPosition).workArea
    : lastGameBounds
      ? screen.screenToDipRect(null, {
          x: lastGameBounds.X,
          y: lastGameBounds.Y,
          width: lastGameBounds.Width,
          height: lastGameBounds.Height,
        })
      : screen.getPrimaryDisplay().workArea;
  const width = Math.min(
    area.width,
    Math.round((craftCollapsed ? 350 : 410) * settings.scale),
  );
  const height = Math.min(
    area.height,
    Math.round(
      (craftCollapsed ? 58 : Math.max(220, Math.min(620, craftDesiredHeight))) *
        settings.scale,
    ),
  );
  let x = area.x + area.width - width - 16;
  let y = area.y + 48;
  if (craftPosition) {
    x = Math.max(area.x, Math.min(craftPosition.x, area.x + area.width - width));
    y = Math.max(
      area.y,
      Math.min(craftPosition.y, area.y + area.height - height),
    );
  }
  craftOverlay.setBounds({ x, y, width, height });
  craftOverlay.setOpacity(settings.opacity);
}

function showCraftOverlay() {
  if (!craftPinned || craftHiddenForScan || craftHiddenForFocus) return;
  if (!craftOverlay || craftOverlay.isDestroyed()) return;
  layoutCraftOverlay();
  panel(craftOverlay, { mode: "craft", text: "", settings });
  craftOverlay.setAlwaysOnTop(true, "screen-saver");
  craftOverlay.showInactive();
  craftOverlay.moveTop();
  craftController?.pushSnapshot();
  syncWatch();
}

function hideCraftOverlay() {
  if (!craftOverlay || craftOverlay.isDestroyed()) return;
  if (craftOverlay.isVisible()) craftOverlay.hide();
  syncWatch();
}

function restoreCraftAfterScan() {
  if (!craftHiddenForScan) return;
  craftHiddenForScan = false;
  if (craftPinned && !craftHiddenForFocus) showCraftOverlay();
}

let checkingPending = false;
function cancelPending() {
  revision++;
  checkingPending = false;
  trade.cancel();
  waiting.delete(overlay);
  if (scanTimeout) {
    clearTimeout(scanTimeout);
    scanTimeout = undefined;
  }
}
function hide() {
  cancelPending();
  current = undefined;
  overlay.hide();
  restoreCraftAfterScan();
  syncWatch();
}
function showDashboard(
  openSettings = false,
  openCraft = false,
  openBuild = false,
) {
  panel(preferences, {
    mode: "settings",
    text: "",
    settings,
    openSettings,
    openCraft,
    openBuild,
  });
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
  const wasHidden = !current;
  current = p;
  if (wasHidden) syncWatch();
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
let scanTimeout: ReturnType<typeof setTimeout> | undefined;
let activeScan: { id: number; bounds: Bounds } | undefined;

function ensureScanner() {
  if (worker) return worker;
  const task = (worker = utilityProcess.fork(
    path.join(__dirname, "scanner.cjs"),
  ));
  task.on("message", (result) => {
    if (!activeScan || result.id !== activeScan.id) return;
    const { bounds } = activeScan;
    activeScan = undefined;
    if (scanTimeout) {
      clearTimeout(scanTimeout);
      scanTimeout = undefined;
    }
    restoreCraftAfterScan();
    if (result.id !== revision) return;
    if (result.error || !result.hits?.length) {
      if (result.error) console.warn("scan:", result.error);
      return;
    }
    show(
      {
        mode: "scan",
        text: result.title,
        hits: result.hits,
        occluded: result.occluded,
        settings,
      },
      bounds,
    );
  });
  task.once("exit", () => {
    if (worker === task) worker = undefined;
    if (scanTimeout) {
      clearTimeout(scanTimeout);
      scanTimeout = undefined;
    }
    const pending = activeScan;
    activeScan = undefined;
    restoreCraftAfterScan();
    if (pending && pending.id === revision) {
      message("Не удалось выполнить распознавание", pending.bounds);
    }
  });
  return task;
}

function runScan(image: string, b: Bounds, mode: "rewards" | "inventory" = "rewards") {
  const id = revision;
  const task = ensureScanner();
  activeScan = { id, bounds: b };
  if (scanTimeout) clearTimeout(scanTimeout);
  scanTimeout = setTimeout(() => {
    scanTimeout = undefined;
    if (activeScan?.id !== id) return;
    activeScan = undefined;
    restoreCraftAfterScan();
    if (revision === id) {
      message("Распознавание заняло слишком много времени", b);
    }
    if (worker === task) worker = undefined;
    task.kill();
  }, 30000);
  const pointer = { x: b.MouseX - b.X, y: b.MouseY - b.Y };
  const knownNames = book ? Object.keys(book.Prices) : undefined;
  task.postMessage({
    id,
    dir: path.join(__dirname, "../data"),
    settings,
    image,
    pointer,
    knownNames,
    mode,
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
const trade = new TradeClient(
  path.join(app.getPath("userData"), "trade-limits.json"),
);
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
    if (craftPinned && !craftHiddenForScan && !craftHiddenForFocus) {
      showCraftOverlay();
    }
    registerBuild(preferences, {
    goCall: (op, args) => go.call(op, args),
    showBuildDashboard: () => showDashboard(false, false, true),
  });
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
      (event.sender !== overlay.webContents &&
        event.sender !== preferences.webContents &&
        event.sender !== craftOverlay.webContents) ||
      typeof url !== "string" ||
      !url.startsWith("https://www.pathofexile.com/trade2/search/poe2/")
    )
      return;
    void shell.openExternal(url).catch(console.error);
  });
  ipcMain.on("ready", (e) => {
    const w = BrowserWindow.fromWebContents(e.sender);
    if (!w || ![preferences, overlay, craftOverlay].includes(w)) return;
    ready.add(w);
    const p = waiting.get(w);
    if (p) panel(w, p);
    waiting.delete(w);
    if (w === craftOverlay) craftController?.pushSnapshot();
  });
  ipcMain.on("close", (e) => {
    if (e.sender === preferences.webContents) preferences.hide();
    else if (e.sender === craftOverlay.webContents) {
      // Do not close craft overlay via Escape/outside click; unpin explicitly.
      return;
    } else hide();
  });
  ipcMain.on("open-craft-dashboard", (e) => {
    if (
      e.sender !== craftOverlay.webContents &&
      e.sender !== preferences.webContents &&
      e.sender !== overlay.webContents
    )
      return;
    showDashboard(false, true);
  });
  ipcMain.on("send-to-craft", (e, text: string) => {
    if (
      e.sender !== overlay.webContents &&
      e.sender !== preferences.webContents
    )
      return;
    if (typeof text !== "string" || !text.trim()) return;
    hide();
    showDashboard(false, true);
    void craftController?.handleOpenFromHud(text);
  });
  ipcMain.on("craft-resize", (e, height: number) => {
    if (e.sender !== craftOverlay.webContents) return;
    if (typeof height !== "number" || !Number.isFinite(height)) return;
    const clamped = Math.max(200, Math.min(620, Math.ceil(height)));
    if (Math.abs(clamped - craftDesiredHeight) >= 12) {
      craftDesiredHeight = clamped;
      if (craftPinned && !craftCollapsed && craftOverlay.isVisible()) {
        layoutCraftOverlay();
      }
    }
  });
  const account = new PoeAccount();
  ipcMain.handle("account", (e, action, name) => {
    if (e.sender !== preferences.webContents) throw Error("Неверное окно");
    return account.run(action, name);
  });
  ipcMain.on("settings", () => showDashboard(true));
  preferences = windowFor(false);
  overlay = windowFor(true);
  craftOverlay = windowFor(true);

  craftOverlay.on("will-move", () => {
    craftDragging = true;
  });
  craftOverlay.on("moved", () => {
    if (craftDragging) craftPosition = craftOverlay.getBounds();
    craftDragging = false;
  });
  craftOverlay.on("blur", () => {
    if (!gameFocused && !preferences.isFocused() && craftPinned && !craftDragging) {
      craftHiddenForFocus = true;
      hideCraftOverlay();
    }
  });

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
      { label: "Item Craft Helper", click: () => showDashboard(false, true) },
      { label: "Настройки", click: () => showDashboard(true) },
      { label: "Выход", click: () => app.quit() },
    ]),
  );
  tray.on("click", () => showDashboard());
  go = backend(
    path.join(resources, "lens.exe"),
    app.getPath("userData"),
    ({ kind, data, error }) => {
      if (kind === "game-focus") {
        const active = !!(data && data.active);
        gameFocused = active;
        if (active && data && data.bounds) lastGameBounds = data.bounds;
        if (active) {
          craftHiddenForFocus = false;
          if (craftPinned && !craftHiddenForScan) showCraftOverlay();
        } else {
          setTimeout(() => {
            if (
              !gameFocused &&
              craftPinned &&
              !craftDragging &&
              !craftOverlay.isFocused() &&
              !preferences.isFocused()
            ) {
              craftHiddenForFocus = true;
              hideCraftOverlay();
            }
          }, 80);
        }
        return;
      }
      if (kind === "scan-prepare") {
        if (!data || !data.bounds) return;
        cancelPending();
        if (current) {
          current = undefined;
          overlay.hide();
        }
        if (craftPinned && craftOverlay.isVisible()) {
          craftHiddenForScan = true;
          hideCraftOverlay();
        }
        const scanId = data.scanId ?? 0;
        const mode = data.mode === "inventory" ? "inventory" : "rewards";
        const b = data.bounds;
        const craftVisible = !!(
          craftOverlay &&
          !craftOverlay.isDestroyed() &&
          craftOverlay.isVisible()
        );
        void go
          .call("watch", { visible: false, craftVisible })
          .catch(() => undefined)
          .finally(() => {
            setTimeout(() => {
              void go.call("capture", { scanId, mode, bounds: b }).catch((e) => {
                restoreCraftAfterScan();
                message(String(e), b);
              });
            }, 55);
          });
        return;
      }
      if (kind === "craft-checking") {
        if (data && data.bounds) lastGameBounds = data.bounds;
        void craftController?.handleCraftChecking();
        return;
      }
      if (kind === "craft-item") {
        if (data && data.bounds) lastGameBounds = data.bounds;
        void craftController?.handleCraftHotkey(
          data ? data.text : undefined,
          error,
        );
        if (craftPinned) {
          if (craftCollapsed) craftCollapsed = false;
          craftHiddenForFocus = false;
          showCraftOverlay();
        } else {
          // Give immediate visual feedback in-game even when the craft card wasn't pinned yet!
          message(
            error ||
              "Предмет передан в Item Craft Helper. Закрепите карточку крафта или откройте дашборд для подтверждения шага.",
            data ? data.bounds : lastGameBounds,
          );
        }
        return;
      }
      if (kind === "hide") return hide();
      if (kind === "click") {
        if (!current || !data || !data.bounds || dragging) return;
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
      if (kind === "item" && !checkingPending) return;
      cancelPending();
      if (kind === "warning") {
        console.warn(error);
        message(error);
        return;
      }
      if (kind === "item" || kind === "checking")
        console.info(settings.item, kind, error || "OK");
      if (error || !data) {
        restoreCraftAfterScan();
        if (kind !== "item") message(error, data ? data.bounds : undefined);
        return;
      }
      if (kind === "checking") {
        checkingPending = true;
        return;
      }
      if (kind === "item" && data.text && data.bounds)
        evaluate(data.text, data.bounds);
      if (kind === "scan" && data.image && data.bounds)
        runScan(
          data.image,
          data.bounds,
          data.mode === "inventory" ? "inventory" : "rewards",
        );
    },
    warn,
  );
  craftController = registerCraft(preferences, {
    getCraftWindow: () => craftOverlay,
    getBook: () => book,
    getSettings: () => settings,
    goCall: (op, args) => go.call(op, args),
    onPinChange: (pinned, collapsed) => {
      craftPinned = pinned;
      craftCollapsed = collapsed;
      if (pinned) {
        craftHiddenForFocus = false;
        showCraftOverlay();
      } else {
        craftHiddenForScan = false;
        craftHiddenForFocus = false;
        hideCraftOverlay();
      }
    },
  });
  registerBuild(preferences, {
    goCall: (op, args) => go.call(op, args),
    showBuildDashboard: () => showDashboard(false, false, true),
  });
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
