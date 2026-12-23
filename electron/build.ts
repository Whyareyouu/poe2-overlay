import { app, dialog, ipcMain, type BrowserWindow } from "electron";
import { readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { deflateSync, inflateSync } from "node:zlib";
import { calculateBuild } from "../src/build/calc.mts";
import {
  exportWraeclastFile,
  importWraeclastFile,
  migrateBuildToCurrentPatch,
} from "../src/build/importers.mts";
import { exportPobXml, parsePobXml } from "../src/build/pob.mts";
import type {
  BuildDocument,
  BuildSummary,
  CalcResult,
  TryOnRequest,
} from "../src/build/schema.mts";
import type { BuildAction } from "../src/model";
import { BuildEngineUpdater } from "./build-updater";

type GoRecord = {
  id: string;
  name: string;
  classId: string;
  level: number;
  patchVersion: string;
  saved: BuildDocument;
  draft?: BuildDocument;
  hasDraft: boolean;
  createdAt: number;
  updatedAt: number;
};

export function decodePobCode(code: string): string {
  const cleaned = code.trim().replace(/\s+/g, "");
  if (!cleaned) throw new Error("Пустой код Path of Building 2.");
  const b64 = cleaned.replace(/-/g, "+").replace(/_/g, "/");
  const compressed = Buffer.from(b64, "base64");
  return inflateSync(compressed).toString("utf8");
}

export function encodePobCode(xml: string): string {
  const deflated = deflateSync(Buffer.from(xml, "utf8"), { level: 9 });
  return deflated
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/g, "");
}

export function registerBuild(
  preferences: BrowserWindow,
  deps: {
    goCall: <T>(op: string, args?: object) => Promise<T>;
    showBuildDashboard: () => void;
  },
) {
  const updater = new BuildEngineUpdater({
    userDir: path.join(app.getPath("userData"), "build-data"),
    bundledDir: path.join(__dirname, "..", "data", "build"),
  });

  // Auto-check updates on startup (non-blocking, user confirms install)
  void updater.checkForUpdate().catch(() => undefined);

  ipcMain.on("send-to-build", (_, req: TryOnRequest) => {
    deps.showBuildDashboard();
    preferences.webContents.send("build-try-on", req);
  });

  ipcMain.handle("build-action", async (_, action: BuildAction) => {
    switch (action.kind) {
      case "list": {
        return deps.goCall<BuildSummary[]>("build_list");
      }
      case "load": {
        const rec = await deps.goCall<GoRecord>("build_load", {
          buildId: action.buildId,
        });
        return {
          id: rec.id,
          hasDraft: rec.hasDraft,
          saved: rec.saved,
          active: rec.hasDraft && rec.draft ? rec.draft : rec.saved,
        };
      }
      case "create": {
        const b = action.build;
        const rec = await deps.goCall<GoRecord>("build_create", {
          build: {
            id: b.id,
            name: b.name,
            classId: b.classId,
            level: b.level,
            patchVersion: b.patchVersion,
            saved: b,
            createdAt: b.createdAt,
            updatedAt: b.updatedAt,
          },
        });
        return {
          id: rec.id,
          hasDraft: false,
          saved: rec.saved,
          active: rec.saved,
        };
      }
      case "save-draft": {
        const b = action.build;
        await deps.goCall("build_save_draft", {
          build: {
            id: b.id,
            name: b.name,
            classId: b.classId,
            level: b.level,
            patchVersion: b.patchVersion,
            draft: b,
          },
        });
        return { ok: true };
      }
      case "commit": {
        const b = action.build;
        const rec = await deps.goCall<GoRecord>("build_commit", {
          build: {
            id: b.id,
            name: b.name,
            classId: b.classId,
            level: b.level,
            patchVersion: b.patchVersion,
            saved: b,
          },
        });
        return {
          id: rec.id,
          hasDraft: false,
          saved: rec.saved,
          active: rec.saved,
        };
      }
      case "discard-draft": {
        const rec = await deps.goCall<GoRecord>("build_discard_draft", {
          buildId: action.buildId,
        });
        return {
          id: rec.id,
          hasDraft: false,
          saved: rec.saved,
          active: rec.saved,
        };
      }
      case "rename": {
        await deps.goCall("build_rename", {
          buildId: action.buildId,
          name: action.name,
        });
        return { ok: true };
      }
      case "delete": {
        await deps.goCall("build_delete", { buildId: action.buildId });
        return { ok: true };
      }
      case "calculate": {
        return calculateBuild(
          action.build,
          action.previousValid as CalcResult | undefined,
        );
      }
      case "import-pob-code": {
        const xml = decodePobCode(action.code);
        return parsePobXml(xml, action.name);
      }
      case "import-pob-xml": {
        return parsePobXml(action.xml, action.name);
      }
      case "export-pob-code": {
        const { xml, warnings } = exportPobXml(action.build);
        return { code: encodePobCode(xml), xml, warnings };
      }
      case "export-pob-xml-file": {
        const { xml, warnings } = exportPobXml(action.build);
        const res = await dialog.showSaveDialog(preferences, {
          title: "Экспорт билда в XML Path of Building 2",
          defaultPath: `${action.build.name.replace(/[\\/:*?"<>|]/g, "_")}.xml`,
          filters: [{ name: "Path of Building 2 XML", extensions: ["xml"] }],
        });
        if (res.canceled || !res.filePath) return { canceled: true, warnings };
        writeFileSync(res.filePath, xml, "utf8");
        return { canceled: false, path: res.filePath, warnings };
      }
      case "export-wl-file": {
        const payload = exportWraeclastFile(action.build);
        const res = await dialog.showSaveDialog(preferences, {
          title: "Экспорт файла Wraeclast Lens",
          defaultPath: `${action.build.name.replace(/[\\/:*?"<>|]/g, "_")}.wlbuild.json`,
          filters: [
            { name: "Wraeclast Lens Build", extensions: ["wlbuild.json", "json"] },
          ],
        });
        if (res.canceled || !res.filePath) return { canceled: true };
        writeFileSync(res.filePath, JSON.stringify(payload, null, 2), "utf8");
        return { canceled: false, path: res.filePath };
      }
      case "import-file-dialog": {
        const res = await dialog.showOpenDialog(preferences, {
          title: "Импорт билда (Wraeclast Lens или PoB 2 XML)",
          properties: ["openFile"],
          filters: [
            {
              name: "Файлы билдов",
              extensions: ["wlbuild.json", "json", "xml"],
            },
          ],
        });
        if (res.canceled || !res.filePaths[0]) return { canceled: true };
        const filePath = res.filePaths[0];
        const text = readFileSync(filePath, "utf8");
        const baseName = path.basename(filePath).replace(/\.(wlbuild\.json|json|xml)$/i, "");
        if (filePath.toLowerCase().endsWith(".xml") || text.trim().startsWith("<")) {
          return { canceled: false, build: parsePobXml(text, baseName) };
        }
        return {
          canceled: false,
          build: importWraeclastFile(JSON.parse(text)),
        };
      }
      case "migrate-patch": {
        const { build: migrated, report } = migrateBuildToCurrentPatch(
          action.build,
        );
        await deps.goCall("build_create", {
          build: {
            id: migrated.id,
            name: migrated.name,
            classId: migrated.classId,
            level: migrated.level,
            patchVersion: migrated.patchVersion,
            saved: migrated,
            createdAt: migrated.createdAt,
            updatedAt: migrated.updatedAt,
          },
        });
        return { build: migrated, report };
      }
      case "engine-status": {
        return updater.getStatus();
      }
      case "engine-check-update": {
        return updater.checkForUpdate();
      }
      case "engine-install-update": {
        return updater.installUpdate();
      }
      case "engine-rollback": {
        return updater.rollback();
      }
      default:
        throw new Error("Неизвестное действие Build Helper.");
    }
  });

  return { updater };
}
