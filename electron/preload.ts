import { contextBridge, ipcRenderer } from "electron";
import type { Bridge } from "../src/model";
const api: Bridge = {
  craft: (request) => ipcRenderer.invoke("craft", request),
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
