import { join } from "node:path";
import { loadCatalog } from "./store.mts";
import { createBuilder } from "./builder.mts";

let run: ReturnType<typeof createBuilder> | undefined;
process.parentPort.on("message", ({ data: { id, request } }) => {
  try {
    run ??= createBuilder(loadCatalog(join(__dirname, "..", "data", "craft")));
    process.parentPort.postMessage({ id, result: run(request) });
  } catch (error) {
    process.parentPort.postMessage({
      id,
      error:
        error instanceof Error
          ? error.message.slice(0, 600)
          : "Не удалось проверить предмет.",
    });
  }
});
