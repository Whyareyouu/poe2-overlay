import { contextBridge, ipcRenderer } from "electron";
import type { Bridge } from "../src/model";
const api: Bridge = {
  listen(fn) {
    ipcRenderer.on("panel", (_, p) => fn(p));
    ipcRenderer.send("ready");
  },
  save: (s, key, remove) => ipcRenderer.invoke("save", s, key, remove),
  demo: () => ipcRenderer.send("demo"),
  trade: (url, external) => ipcRenderer.send("trade", url, external),
  close: () => ipcRenderer.send("close"),
  settings: () => ipcRenderer.send("settings"),
};
contextBridge.exposeInMainWorld("lens", api);
