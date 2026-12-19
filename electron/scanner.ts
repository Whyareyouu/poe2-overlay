import { catalog, scan } from "./vision";
import type { Settings } from "../src/model";
let ref: ReturnType<typeof catalog>;
process.parentPort.on(
  "message",
  async ({
    data,
  }: {
    data: { dir: string; settings: Settings; image: string; id: number };
  }) => {
    const { dir, settings, image, id } = data;
    try {
      ref ??= catalog(dir);
      const result = await scan(
        Buffer.from(image, "base64"),
        dir,
        settings,
        ref,
      );
      process.parentPort.postMessage({ id, ...result });
    } catch (e) {
      process.parentPort.postMessage({ id, error: String(e) });
    }
  },
);
