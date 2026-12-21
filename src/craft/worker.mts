import { join } from "node:path";
import { loadCatalog } from "./store.mts";
import { createBuilder } from "./builder.mts";

let run: ReturnType<typeof createBuilder> | undefined;
const cancelled = new Set<number>();

process.parentPort.on("message", ({ data }) => {
  if (data && typeof data.cancel === "number") {
    cancelled.add(data.cancel);
    return;
  }
  const { id, request } = data;
  if (cancelled.has(id)) {
    cancelled.delete(id);
    process.parentPort.postMessage({ id, error: "Расчёт отменён." });
    return;
  }
  try {
    run ??= createBuilder(loadCatalog(join(__dirname, "..", "data", "craft")));
    const result = run(request, {
      shouldCancel: () => cancelled.has(id),
      onProgress: (stage, done, total) => {
        process.parentPort.postMessage({
          id,
          progress: { stage, done, total },
        });
      },
    });
    cancelled.delete(id);
    process.parentPort.postMessage({ id, result });
  } catch (error) {
    cancelled.delete(id);
    process.parentPort.postMessage({
      id,
      error:
        error instanceof Error
          ? error.message.slice(0, 600)
          : "Не удалось проверить предмет.",
    });
  }
});
