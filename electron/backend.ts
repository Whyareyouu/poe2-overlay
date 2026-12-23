import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import type { Bounds } from "../src/model";
type Event = {
  kind: string;
  id: number;
  data:
    | {
        bounds?: Bounds;
        text?: string;
        image?: string;
        scanId?: number;
        active?: boolean;
        mode?: string;
      }
    | false;
  error: string;
};
export function backend(
  exe: string,
  dir: string,
  handle: (event: Event) => void,
  failed: (message: string) => void,
) {
  const proc = spawn(exe, [dir], { windowsHide: true });
  const pending = new Map<
    number,
    { resolve: (value: any) => void; reject: (err: Error) => void }
  >();
  let serial = 0,
    stopped = false;
  function quit(reason: string) {
    if (stopped) return;
    stopped = true;
    for (const p of pending.values()) p.reject(Error(reason));
    pending.clear();
    failed(reason);
  }
  proc.once("error", (e) => quit(e.message));
  proc.once("exit", () =>
    quit("Модуль Go остановлен. Перезапустите приложение."),
  );
  proc.stderr.on("data", (s) => console.error(s.toString()));
  proc.stdin.on("error", (e) => quit(e.message));
  createInterface({ input: proc.stdout }).on("line", (line) => {
    const event = JSON.parse(line);
    if (!event.id) return handle(event);
    const p = pending.get(event.id);
    pending.delete(event.id);
    if (event.error) p?.reject(Error(event.error));
    else p?.resolve(event.data);
  });
  return {
    call<T>(op: string, args: object = {}): Promise<T> {
      return new Promise((resolve, reject) => {
        if (stopped) return reject(Error("Нет связи с модулем Go"));
        const id = ++serial;
        pending.set(id, { resolve, reject });
        proc.stdin.write(JSON.stringify({ ...args, id, op }) + "\n");
      });
    },
    stop() {
      stopped = true;
      proc.stdin.end();
    },
  };
}
