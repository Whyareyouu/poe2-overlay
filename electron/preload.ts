import { contextBridge, ipcRenderer } from "electron";
import type { Bridge, CraftSessionSnapshot } from "../src/model";
const api: Bridge = {
  craft: (request) => ipcRenderer.invoke("craft", request),
  craftSession: (action) => ipcRenderer.invoke("craft-session", action),
  onCraftSession(fn) {
    const handler = (
      _: Electron.IpcRendererEvent,
      snapshot: CraftSessionSnapshot,
    ) => {
      fn(snapshot);
    };
    ipcRenderer.on("craft-session-update", handler);
    return () => {
      ipcRenderer.off("craft-session-update", handler);
    };
  },
  build: (action) => ipcRenderer.invoke("build-action", action),
  sendToBuild: (req) => {
    ipcRenderer.send("send-to-build", req);
  },
  onBuildTryOn(fn) {
    const handler = (
      _: Electron.IpcRendererEvent,
      req: import("../src/build/schema.mts").TryOnRequest,
    ) => {
      fn(req);
    };
    ipcRenderer.on("build-try-on", handler);
    return () => {
      ipcRenderer.off("build-try-on", handler);
    };
  },
  openCraftDashboard: () => {
    ipcRenderer.send("open-craft-dashboard");
  },
  sendToCraft: (text: string) => {
    ipcRenderer.send("send-to-craft", text);
  },
  resizeCraftOverlay: (height: number) => {
    ipcRenderer.send("craft-resize", height);
  },
  listen(fn) {
    ipcRenderer.on("overlay-click", (_, x: number, y: number) => {
      const inside = Array.from(document.querySelectorAll("#root > *")).some(
        (el) => {
          const r = el.getBoundingClientRect();
          return x >= r.left && x < r.right && y >= r.top && y < r.bottom;
        },
      );
      if (!inside) ipcRenderer.send("close");
    });
    ipcRenderer.on("panel", (_, p) => fn(p));
    ipcRenderer.send("ready");
  },
  save: (s, key, remove) => ipcRenderer.invoke("save", s, key, remove),
  account: (action, name) => ipcRenderer.invoke("account", action, name),
  demo: () => ipcRenderer.send("demo"),
  listings: (token, league, query) =>
    ipcRenderer.invoke("listings", token, league, query),
  trade: (url) => ipcRenderer.send("trade", url),
  close: () => ipcRenderer.send("close"),
  settings: () => ipcRenderer.send("settings"),
};
contextBridge.exposeInMainWorld("lens", api);
