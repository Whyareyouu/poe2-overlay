import { ipcMain, utilityProcess, type BrowserWindow } from "electron";
import { join } from "node:path";
import type { CraftRequest, CraftResponse } from "../src/craft/builder.mts";

export function registerCraft(window: BrowserWindow) {
  let worker: Electron.UtilityProcess | undefined;
  let serial = 0;
  const pending = new Map<
    number,
    { resolve: (value: CraftResponse) => void; reject: (error: Error) => void }
  >();
  function start() {
    const task = utilityProcess.fork(join(__dirname, "craft-worker.cjs"));
    task.on("message", ({ id, result, error }) => {
      const callback = pending.get(id);
      pending.delete(id);
      if (error) callback?.reject(Error(error));
      else callback?.resolve(result);
    });
    task.once("exit", () => {
      worker = undefined;
      for (const callback of pending.values())
        callback.reject(Error("Расчёт прерван. Повторите запрос."));
      pending.clear();
    });
    return task;
  }
  ipcMain.handle("craft", (event, request: CraftRequest) => {
    if (event.sender !== window.webContents) throw Error("Неверное окно");
    const task = (worker ??= start());
    const id = ++serial;
    return new Promise<CraftResponse>((resolve, reject) => {
      task.postMessage({ id, request });
      pending.set(id, { resolve, reject });
    });
  });
  window.once("closed", () => {
    ipcMain.removeHandler("craft");
    worker?.kill();
  });
}
