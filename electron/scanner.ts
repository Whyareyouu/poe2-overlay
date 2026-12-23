import { catalog, closeOcrWorker, scan, type References, type ScanOptions } from "./vision";
import type { Settings } from "../src/model";

type ScanRequest = {
  id: number;
  dir: string;
  settings: Settings;
  image: string;
  pointer?: { x: number; y: number };
  knownNames?: string[];
  mode?: "rewards" | "inventory";
  shutdown?: boolean;
};

let ref: References | undefined;
let refDir = "";
let queue = Promise.resolve();

process.parentPort.on("message", ({ data }: { data: ScanRequest }) => {
  if (data.shutdown) {
    queue = queue.finally(async () => {
      await closeOcrWorker();
      process.exit(0);
    });
    return;
  }
  const { dir, settings, image, id, pointer, knownNames, mode } = data;
  queue = queue.then(async () => {
    try {
      if (!ref || refDir !== dir) {
        ref = catalog(dir);
        refDir = dir;
      }
      const opts: ScanOptions = { pointer, knownNames, mode };
      const result = await scan(
        Buffer.from(image, "base64"),
        dir,
        settings,
        ref,
        opts,
      );
      process.parentPort.postMessage({ id, ...result });
    } catch (e) {
      process.parentPort.postMessage({ id, error: String(e) });
    }
  });
});
