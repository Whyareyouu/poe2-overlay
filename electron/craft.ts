import { app, ipcMain, utilityProcess, type BrowserWindow } from "electron";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { checkCraftCatalogUpdate } from "./craft-updater";
import type { CraftRequest, CraftResponse } from "../src/craft/builder.mts";
import {
  applyCommitStep,
  applyEditStep,
  applyUndoLastStep,
  defaultSession,
  summarizeExpenses,
  type CraftSessionState,
  type CraftSessionSummary,
  type CraftStepRecord,
} from "../src/craft/session.mts";
import { ODDS_ENGINE_VERSION } from "../src/craft/odds.mts";
import { priceSheetFromBook } from "../src/craft/pricing.mts";
import type { PlanResult } from "../src/craft/planner.mts";
import type { StrategyComparison } from "../src/craft/strategies.mts";
import {
  defaults,
  type CraftProgress,
  type CraftSessionAction,
  type CraftSessionSnapshot,
  type Settings,
} from "../src/model";
import type { Book } from "../src/price";

type RegisterCraftOptions = {
  getCraftWindow?: () => BrowserWindow | undefined;
  getBook?: () => Book | undefined;
  getSettings?: () => Settings;
  onPinChange?: (pinned: boolean, collapsed: boolean) => void;
  goCall?: <T>(op: string, args?: object) => Promise<T>;
};

export function registerCraft(
  window: BrowserWindow,
  options: RegisterCraftOptions = {},
) {
  let worker: Electron.UtilityProcess | undefined;
  let serial = 0;
  let activePlanJob: { id: number; version: number } | undefined;

  const pending = new Map<
    number,
    {
      resolve: (value: CraftResponse) => void;
      reject: (error: Error) => void;
      onProgress?: (p: CraftProgress) => void;
    }
  >();

  let session: CraftSessionState = defaultSession(
    "Metadata/Items/Weapons/TwoHandWeapons/Bows/FourBow6",
    "1.0.0.5.3",
    "",
  );
  let sessions: CraftSessionSummary[] = [];
  let loadedFromDb = false;
  let plan: PlanResult | undefined;
  let comparison: StrategyComparison | undefined;
  let busy = false;
  let progress: CraftProgress | undefined;
  let errorMsg: string | undefined;
  let importError: string | undefined;
  let checking = false;

  function allowedSender(sender: Electron.WebContents) {
    const craftWin = options.getCraftWindow?.();
    return sender === window.webContents || sender === craftWin?.webContents;
  }

  function currentPriceSheet() {
    const book = options.getBook?.();
    const cfg = options.getSettings?.() ?? defaults;
    return priceSheetFromBook(book, {
      manual: session.manualPrices,
      basePrice: session.basePrice,
      missSalvage: session.missSalvage,
      unit: cfg.currency as "Auto" | "Exalted" | "Chaos" | "Divine",
      league: book?.League || cfg.league || session.league,
    });
  }

  function makeSnapshot(): CraftSessionSnapshot {
    const priceSheet = currentPriceSheet();
    const list: CraftSessionSummary[] = sessions.length
      ? sessions
      : [
          {
            id: session.id,
            title: session.title || "Активный проект",
            league: priceSheet.league || session.league,
            baseId: session.item.baseId,
            stepsCount: session.steps.length,
            updatedAt: Math.floor(Date.now() / 1000),
          },
        ];
    return {
      session,
      sessions: list,
      plan,
      comparison,
      expenses: summarizeExpenses(session.steps, priceSheet),
      priceSheet,
      busy,
      progress,
      error: errorMsg,
      importError,
      checking,
    };
  }

  async function refreshSessionList() {
    if (!options.goCall) {
      sessions = [
        {
          id: session.id,
          title: session.title || "Активный проект",
          league: currentPriceSheet().league || session.league,
          baseId: session.item.baseId,
          stepsCount: session.steps.length,
          updatedAt: Math.floor(Date.now() / 1000),
        },
      ];
      return;
    }
    try {
      const list = await options.goCall<CraftSessionSummary[]>("craft_list");
      if (Array.isArray(list)) sessions = list;
    } catch {
      // Ignore list failure; current session remains usable.
    }
  }

  function broadcast() {
    const snap = makeSnapshot();
    if (!window.isDestroyed()) {
      window.webContents.send("craft-session-update", snap);
    }
    const craftWin = options.getCraftWindow?.();
    if (craftWin && !craftWin.isDestroyed()) {
      craftWin.webContents.send("craft-session-update", snap);
    }
    return snap;
  }

  const userCraftDir = join(app.getPath("userData"), "craft-data");
  const bundledCraftDir = join(__dirname, "..", "data", "craft");

  function start() {
    const task = utilityProcess.fork(join(__dirname, "craft-worker.cjs"), [], {
      env: {
        ...process.env,
        WL_CRAFT_DATA_DIR: userCraftDir,
      },
    });
    task.on("message", ({ id, result, error, progress: prog }) => {
      const callback = pending.get(id);
      if (prog) {
        callback?.onProgress?.(prog);
        return;
      }
      pending.delete(id);
      if (error) callback?.reject(Error(error));
      else callback?.resolve(result);
    });
    task.once("exit", () => {
      worker = undefined;
      for (const callback of pending.values())
        callback.reject(Error("Расчёт прерван. Повторите запрос."));
      pending.clear();
      if (activePlanJob) {
        activePlanJob = undefined;
        busy = false;
        progress = undefined;
        errorMsg = "Процесс расчёта завершился. Состояние сохранено — повторите запрос.";
        broadcast();
      }
    });
    return task;
  }

  function sendWorker(
    request: CraftRequest,
    onProgress?: (p: CraftProgress) => void,
  ): { id: number; promise: Promise<CraftResponse> } {
    const task = (worker ??= start());
    const id = ++serial;
    const promise = new Promise<CraftResponse>((resolve, reject) => {
      pending.set(id, { resolve, reject, onProgress });
      task.postMessage({ id, request });
    });
    return { id, promise };
  }

  function cancelPlanJob() {
    if (!activePlanJob) return;
    const jobId = activePlanJob.id;
    activePlanJob = undefined;
    busy = false;
    progress = undefined;
    worker?.postMessage({ cancel: jobId });
  }

  async function loadSessionById(sessionId: string) {
    if (!options.goCall) return;
    try {
      const saved = await options.goCall<{
        id: string;
        version: number;
        league: string;
        catalogPatch: string;
        state: Partial<CraftSessionState>;
        steps: CraftStepRecord[];
      } | null>("craft_load", { sessionId });
      if (saved && saved.state && saved.state.item) {
        session = {
          ...defaultSession(saved.state.item.baseId, saved.catalogPatch || "1.0.0.5.3", saved.league ?? ""),
          ...saved.state,
          id: saved.id || sessionId,
          version: saved.version || 1,
          league: saved.league ?? session.league,
          catalogPatch: saved.catalogPatch || session.catalogPatch,
          steps: Array.isArray(saved.steps) ? saved.steps : [],
          pendingProposal: undefined,
        };
      }
    } catch {
      // Ignore SQLite read issues; in-memory session stays operational.
    }
    await refreshSessionList();
  }

  async function ensureLoaded() {
    if (loadedFromDb) return;
    loadedFromDb = true;
    await refreshSessionList();
    if (sessions.some((s) => s.id === "active")) {
      await loadSessionById("active");
    } else if (sessions.length > 0) {
      await loadSessionById(sessions[0].id);
    }
  }

  function persistSession() {
    if (!options.goCall) return;
    const { steps: _steps, pendingProposal: _pending, ...stateBody } = session;
    void options
      .goCall("craft_save", {
        session: {
          id: session.id,
          version: session.version,
          league: currentPriceSheet().league,
          catalogPatch: session.catalogPatch,
          state: stateBody,
        },
      })
      .then(() => refreshSessionList())
      .catch(console.error);
  }

  async function runPlan() {
    cancelPlanJob();
    errorMsg = undefined;
    const targetVersion = session.version;
    const sheet = currentPriceSheet();
    busy = true;
    progress = { stage: "step", done: 0, total: 1 };
    broadcast();

    const { id, promise } = sendWorker(
      {
        kind: "plan",
        item: session.item,
        goal: session.goal,
        priceSheet: sheet,
        limits: session.limits,
      },
      (p) => {
        if (activePlanJob?.id !== id || session.version !== targetVersion)
          return;
        progress = p;
        broadcast();
      },
    );
    activePlanJob = { id, version: targetVersion };

    try {
      const res = await promise;
      // Ignore stale responses if session moved forward or job was cancelled!
      if (activePlanJob?.id !== id || session.version !== targetVersion) {
        return makeSnapshot();
      }
      activePlanJob = undefined;
      busy = false;
      progress = undefined;
      if (res.kind === "plan") {
        plan = res.plan;
        comparison = res.comparison;
        // Auto-select an available strategy if current selected has no route.
        if (
          !comparison.byStrategy[session.selectedStrategy] &&
          comparison.recommended[0]?.strategies[0]
        ) {
          session = {
            ...session,
            selectedStrategy: comparison.recommended[0].strategies[0],
          };
        }
      }
      return broadcast();
    } catch (err) {
      if (activePlanJob?.id !== id || session.version !== targetVersion) {
        return makeSnapshot();
      }
      activePlanJob = undefined;
      busy = false;
      progress = undefined;
      errorMsg =
        err instanceof Error
          ? err.message
          : "Не удалось рассчитать маршруты.";
      return broadcast();
    }
  }

  async function handleImportProposal(text: string, baseId?: string) {
    importError = undefined;
    checking = false;
    const expectedVersion = session.version;
    try {
      const imported = await sendWorker({ kind: "import", text, baseId }).promise;
      if (session.version !== expectedVersion) return makeSnapshot();
      if (imported.kind !== "import") return makeSnapshot();
      if (!imported.item) {
        const msg = imported.issues.map((i) => i.reason).join(" ");
        importError =
          msg ||
          "Недостаточное описание предмета. Последнее подтверждённое состояние сохранено.";
        return broadcast();
      }
      const after = imported.item;
      const sheet = currentPriceSheet();
      const selected =
        comparison?.byStrategy[session.selectedStrategy] ??
        comparison?.recommended[0];
      const plannedConsumables =
        selected?.nextStep.kind === "action"
          ? selected.nextStep.consumables
          : [];
      const diffRes = await sendWorker({
        kind: "diff-propose",
        before: session.item,
        after,
        priceSheet: sheet,
        plannedConsumables,
      }).promise;
      if (session.version !== expectedVersion) return makeSnapshot();
      if (diffRes.kind !== "diff-propose") return makeSnapshot();

      const actionLabel = diffRes.diff.baseChanged
        ? "Замена базы"
        : selected?.nextStep.name ?? "Обновление предмета";

      session = {
        ...session,
        pendingProposal: {
          operationId: randomUUID(),
          baseVersion: session.version,
          before: session.item,
          after,
          diff: diffRes.diff,
          actionLabel,
          proposed: diffRes.proposed,
          baseMismatch: diffRes.diff.baseChanged,
          forecast: selected
            ? {
                stepChance: selected.nextStep.stepChance,
                attemptSuccess: selected.attemptSuccess,
                strategy: session.selectedStrategy,
              }
            : undefined,
        },
      };
      return broadcast();
    } catch (err) {
      importError =
        err instanceof Error
          ? err.message
          : "Не удалось разобрать описание предмета.";
      return broadcast();
    }
  }

  ipcMain.handle("craft", (event, request: CraftRequest) => {
    if (!allowedSender(event.sender)) throw Error("Неверное окно");
    return sendWorker(request).promise;
  });

  ipcMain.handle("craft-session", async (event, act: CraftSessionAction) => {
    if (!allowedSender(event.sender)) throw Error("Неверное окно");
    await ensureLoaded();

    switch (act.kind) {
      case "get":
        return makeSnapshot();

      case "update": {
        cancelPlanJob();
        const patch = act.patch;
        const nextVersion = session.version + 1;
        const invalidated =
          patch.item !== undefined ||
          patch.goal !== undefined ||
          patch.limits !== undefined ||
          patch.manualPrices !== undefined ||
          patch.basePrice !== undefined ||
          patch.missSalvage !== undefined;
        session = {
          ...session,
          ...patch,
          version: nextVersion,
          pendingProposal: invalidated ? undefined : session.pendingProposal,
        };
        if (invalidated) {
          plan = undefined;
          comparison = undefined;
          errorMsg = undefined;
          importError = undefined;
        }
        persistSession();
        return broadcast();
      }

      case "plan":
        return runPlan();

      case "cancel":
        cancelPlanJob();
        return broadcast();

      case "pin":
        session = { ...session, pinned: act.pinned };
        options.onPinChange?.(session.pinned, session.collapsed);
        persistSession();
        return broadcast();

      case "collapse":
        session = { ...session, collapsed: act.collapsed };
        options.onPinChange?.(session.pinned, session.collapsed);
        persistSession();
        return broadcast();

      case "import-text":
        return handleImportProposal(act.text, act.baseId);

      case "discard-proposal":
        session = { ...session, pendingProposal: undefined };
        importError = undefined;
        return broadcast();

      case "confirm-proposal": {
        const prop = session.pendingProposal;
        if (!prop || prop.operationId !== act.operationId) {
          throw Error("Предложение устарело или уже обработано.");
        }
        if (prop.baseMismatch && !act.acceptBaseMismatch) {
          throw Error(
            "Импортирована другая база. Подтвердите замену базы явно.",
          );
        }
        const sheet = currentPriceSheet();
        const committed = applyCommitStep(session, {
          operationId: act.operationId,
          expectedVersion: act.expectedVersion,
          actionLabel: prop.actionLabel,
          before: prop.before,
          after: prop.after,
          proposed: prop.proposed,
          confirmed: act.confirmed,
          league: sheet.league,
          rates: sheet.rates,
          calcVersion: ODDS_ENGINE_VERSION,
          forecast: prop.forecast,
        });
        if (!committed.ok) throw Error(committed.reason);

        const nextSession = committed.session;
        const latestStep = nextSession.steps[nextSession.steps.length - 1];
        if (options.goCall && latestStep && !committed.duplicated) {
          const {
            steps: _steps,
            pendingProposal: _pending,
            ...stateBody
          } = nextSession;
          const dbRes = await options.goCall<{
            version: number;
            duplicated: boolean;
            steps: CraftStepRecord[];
          }>("craft_commit_step", {
            commit: {
              sessionId: nextSession.id,
              expectedVersion: act.expectedVersion,
              league: sheet.league,
              catalogPatch: nextSession.catalogPatch,
              state: stateBody,
              step: latestStep,
            },
          });
          session = {
            ...nextSession,
            version: dbRes.version,
            steps: dbRes.steps,
          };
        } else {
          session = nextSession;
        }
        plan = undefined;
        comparison = undefined;
        importError = undefined;
        broadcast();
        // Automatically recalculate route from the confirmed new item state if a goal is set!
        if (session.goal.some((g) => g.priority === "required")) {
          return runPlan();
        }
        return makeSnapshot();
      }

      case "edit-step": {
        const edited = applyEditStep(session, act.operationId, act.confirmed);
        if (!edited.ok) throw Error(edited.reason);
        if (options.goCall) {
          const dbRes = await options.goCall<{
            version: number;
            steps: CraftStepRecord[];
          }>("craft_edit_step", {
            sessionId: session.id,
            operationId: act.operationId,
            confirmed: act.confirmed,
          });
          session = {
            ...edited.session,
            version: dbRes.version,
            steps: dbRes.steps,
          };
        } else {
          session = edited.session;
        }
        return broadcast();
      }

      case "undo-step": {
        cancelPlanJob();
        const undone = applyUndoLastStep(session);
        if (!undone.ok) throw Error(undone.reason);
        if (options.goCall) {
          const dbRes = await options.goCall<{
            version: number;
            before: CraftSessionState["item"];
            steps: CraftStepRecord[];
          }>("craft_undo_step", { sessionId: session.id });
          session = {
            ...undone.session,
            version: dbRes.version,
            item: dbRes.before ?? undone.session.item,
            steps: dbRes.steps,
          };
        } else {
          session = undone.session;
        }
        plan = undefined;
        comparison = undefined;
        errorMsg = undefined;
        importError = undefined;
        await refreshSessionList();
        broadcast();
        if (session.goal.some((g) => g.priority === "required")) {
          return runPlan();
        }
        return makeSnapshot();
      }

      case "switch-session": {
        cancelPlanJob();
        persistSession();
        await loadSessionById(act.sessionId);
        plan = undefined;
        comparison = undefined;
        errorMsg = undefined;
        importError = undefined;
        return broadcast();
      }

      case "create-session": {
        cancelPlanJob();
        persistSession();
        const newId = "proj-" + randomUUID().slice(0, 8);
        const fresh = defaultSession(
          act.baseId ?? session.item.baseId,
          session.catalogPatch,
          currentPriceSheet().league,
        );
        session = {
          ...fresh,
          id: newId,
          title: act.title?.trim() || "Новый проект",
          manualPrices: { ...session.manualPrices },
          pinned: session.pinned,
          collapsed: session.collapsed,
        };
        plan = undefined;
        comparison = undefined;
        errorMsg = undefined;
        importError = undefined;
        persistSession();
        await refreshSessionList();
        return broadcast();
      }

      case "delete-session": {
        const targetId = act.sessionId;
        if (options.goCall) {
          await options
            .goCall("craft_reset", { sessionId: targetId })
            .catch(console.error);
        }
        await refreshSessionList();
        if (targetId === session.id) {
          cancelPlanJob();
          plan = undefined;
          comparison = undefined;
          errorMsg = undefined;
          importError = undefined;
          const fallback = sessions.find((s) => s.id !== targetId);
          if (fallback) {
            await loadSessionById(fallback.id);
          } else {
            const fresh = defaultSession(
              session.item.baseId,
              session.catalogPatch,
              currentPriceSheet().league,
            );
            session = {
              ...fresh,
              id: "active",
              title: "Основной проект",
              manualPrices: { ...session.manualPrices },
              limits: session.limits,
              pinned: session.pinned,
              collapsed: session.collapsed,
            };
            persistSession();
            await refreshSessionList();
          }
        }
        return broadcast();
      }

      case "reset": {
        cancelPlanJob();
        const fresh = defaultSession(
          session.item.baseId,
          session.catalogPatch,
          currentPriceSheet().league,
        );
        session = {
          ...fresh,
          version: session.version + 1,
          goal: act.keepGoal ? session.goal : [],
          steps: act.keepHistory ? session.steps : [],
          limits: session.limits,
          manualPrices: session.manualPrices,
          basePrice: session.basePrice,
          missSalvage: session.missSalvage,
          pinned: session.pinned,
          collapsed: session.collapsed,
        };
        plan = undefined;
        comparison = undefined;
        errorMsg = undefined;
        importError = undefined;
        if (options.goCall && !act.keepHistory) {
          await options.goCall("craft_reset", { sessionId: session.id }).catch(console.error);
        }
        persistSession();
        return broadcast();
      }
    }
  });

  async function pollCatalogUpdate() {
    try {
      const res = await checkCraftCatalogUpdate({
        userCraftDir,
        bundledCraftDir,
      });
      if (res.updated) {
        console.info(`Craft catalog updated to patch ${res.patch} (${res.sha256?.slice(0, 8)})`);
        worker?.postMessage({ reload: true });
      }
    } catch (e) {
      console.warn("Craft catalog update check failed:", e);
    }
  }
  void pollCatalogUpdate();
  const catalogUpdateTimer = setInterval(() => {
    void pollCatalogUpdate();
  }, 60 * 60 * 1000);

  window.once("closed", () => {
    clearInterval(catalogUpdateTimer);
    ipcMain.removeHandler("craft");
    ipcMain.removeHandler("craft-session");
    worker?.kill();
  });

  return {
    async handleCraftChecking() {
      await ensureLoaded();
      checking = true;
      importError = undefined;
      broadcast();
    },
    async handleCraftHotkey(text?: string, error?: string) {
      await ensureLoaded();
      checking = false;
      if (error || !text) {
        importError =
          error ||
          "Не получено описание вещи. Последнее подтверждённое состояние сохранено.";
        broadcast();
        return;
      }
      await handleImportProposal(text);
    },
    async handleOpenFromHud(text: string) {
      await ensureLoaded();
      cancelPlanJob();
      checking = false;
      importError = undefined;
      try {
        const imported = await sendWorker({ kind: "import", text }).promise;
        if (imported.kind !== "import") return;
        if (!imported.item) {
          const msg = imported.issues.map((i) => i.reason).join(" ");
          importError =
            msg || "Не удалось разобрать описание предмета из HUD.";
          broadcast();
          return;
        }
        const rawLines = text
          .split(/\r?\n/)
          .map((l) => l.trim())
          .filter(
            (l) =>
              l &&
              !l.startsWith("Item Class:") &&
              !l.startsWith("Rarity:") &&
              l !== "--------",
          );
        const derivedTitle = rawLines[0] || "Новый крафт";

        const currentHasWork =
          session.goal.length > 0 ||
          session.steps.length > 0 ||
          session.item.affixes.length > 0;
        if (currentHasWork) {
          persistSession();
        }
        const nextId = currentHasWork
          ? "proj-" + randomUUID().slice(0, 8)
          : session.id;
        const fresh = defaultSession(
          imported.item.baseId,
          session.catalogPatch,
          currentPriceSheet().league,
        );
        session = {
          ...fresh,
          id: nextId,
          title: derivedTitle,
          item: imported.item,
          goal: [],
          steps: [],
          pendingProposal: undefined,
          manualPrices: { ...session.manualPrices },
          limits: session.limits,
          pinned: session.pinned,
          collapsed: session.collapsed,
        };
        plan = undefined;
        comparison = undefined;
        errorMsg = undefined;
        importError = undefined;
        persistSession();
        await refreshSessionList();
        broadcast();
      } catch (err) {
        importError =
          err instanceof Error
            ? err.message
            : "Не удалось импортировать предмет из HUD.";
        broadcast();
      }
    },
    syncMarket() {
      if (loadedFromDb) broadcast();
    },
    isPinned: () => session.pinned,
    isCollapsed: () => session.collapsed,
    pushSnapshot() {
      broadcast();
    },
  };
}
