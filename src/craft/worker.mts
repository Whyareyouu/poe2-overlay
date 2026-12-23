import { existsSync } from "node:fs";
import { join } from "node:path";
import { isMainThread, parentPort, Worker, workerData } from "node:worker_threads";
import { loadCatalog } from "./store.mts";
import { createBuilder } from "./builder.mts";

// Self-spawning worker_threads architecture:
// - UtilityProcess main thread handles fast requests (catalog, inspect, import, diff-propose, simulate-step)
//   AND immediately flips a SharedArrayBuffer Int32 cancel flag on `{ cancel: jobId }`.
// - Dedicated compute Worker thread runs heavy `plan` / `odds` jobs and checks
//   `Atomics.load(cancelView, 0) === id` in nanoseconds — unblocking cancellation and UI interactivity!

const bundledCatalogDir = join(__dirname, "..", "data", "craft");
const userCatalogDir = process.env.WL_CRAFT_DATA_DIR || "";

function loadBestCatalog() {
  if (userCatalogDir && existsSync(join(userCatalogDir, "active.json"))) {
    try {
      return loadCatalog(userCatalogDir);
    } catch (err) {
      console.warn("User craft catalog failed to load, falling back to bundled:", err);
    }
  }
  return loadCatalog(bundledCatalogDir);
}

if (!isMainThread && parentPort) {
  const cancelView = new Int32Array(workerData.cancelBuf as SharedArrayBuffer);
  let run: ReturnType<typeof createBuilder> | undefined;

  parentPort.on("message", ({ id, request }) => {
    if (Atomics.load(cancelView, 0) === id) {
      parentPort!.postMessage({ id, error: "Расчёт отменён." });
      return;
    }
    try {
      run ??= createBuilder(loadBestCatalog());
      const result = run(request, {
        shouldCancel: () => Atomics.load(cancelView, 0) === id,
        onProgress: (stage, done, total) => {
          parentPort!.postMessage({
            id,
            progress: { stage, done, total },
          });
        },
      });
      parentPort!.postMessage({ id, result });
    } catch (error) {
      parentPort!.postMessage({
        id,
        error:
          error instanceof Error
            ? error.message.slice(0, 600)
            : "Не удалось рассчитать план.",
      });
    }
  });
} else if (process.parentPort) {
  let fastRun: ReturnType<typeof createBuilder> | undefined;
  const cancelBuf = new SharedArrayBuffer(8);
  const cancelView = new Int32Array(cancelBuf);
  const cancelled = new Set<number>();
  let computeWorker: Worker | undefined;

  const ensureComputeWorker = () => {
    if (computeWorker) return computeWorker;
    const w = new Worker(__filename, { workerData: { cancelBuf } });
    w.on("message", (msg) => {
      if (msg && typeof msg.id === "number" && !msg.progress) {
        cancelled.delete(msg.id);
      }
      process.parentPort.postMessage(msg);
    });
    w.on("error", (err) => {
      console.error("craft compute worker error:", err);
      computeWorker = undefined;
    });
    w.on("exit", () => {
      if (computeWorker === w) computeWorker = undefined;
    });
    computeWorker = w;
    return w;
  };

  process.parentPort.on("message", ({ data }) => {
    if (data && data.reload) {
      fastRun = undefined;
      if (computeWorker) {
        void computeWorker.terminate();
        computeWorker = undefined;
      }
      return;
    }
    if (data && typeof data.cancel === "number") {
      cancelled.add(data.cancel);
      Atomics.store(cancelView, 0, data.cancel);
      return;
    }
    const { id, request } = data;
    if (cancelled.has(id)) {
      cancelled.delete(id);
      process.parentPort.postMessage({ id, error: "Расчёт отменён." });
      return;
    }
    // Route heavy planning/odds/simulation to the non-blocking compute Worker thread!
    if (
      request?.kind === "plan" ||
      request?.kind === "odds" ||
      request?.kind === "simulate-script"
    ) {
      try {
        ensureComputeWorker().postMessage({ id, request });
        return;
      } catch {
        // Fallback to inline execution if worker_threads fails in a restricted host.
      }
    }
    try {
      fastRun ??= createBuilder(loadBestCatalog());
      const result = fastRun(request, {
        shouldCancel: () =>
          cancelled.has(id) || Atomics.load(cancelView, 0) === id,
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
}
