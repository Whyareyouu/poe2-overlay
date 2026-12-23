import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { join } from "node:path";
import { gunzipSync } from "node:zlib";
import { z } from "zod";
import {
  CURRENT_GAME_PATCH,
  type BuildEngineStatus,
} from "../src/build/schema.mts";

const pointerSchema = z.object({
  schema: z.literal(1),
  active: z.object({
    patch: z.string().min(1),
    sha256: z.string().regex(/^[0-9a-f]{64}$/i),
    notes: z.string().optional(),
  }),
  previous: z
    .object({
      patch: z.string().min(1),
      sha256: z.string().regex(/^[0-9a-f]{64}$/i),
      notes: z.string().optional(),
    })
    .optional(),
});

export type BuildPointer = z.infer<typeof pointerSchema>;

export const DEFAULT_BUILD_DATA_URL = process.env.WL_BUILD_DATA_URL || "";

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

function readPointer(dir: string): BuildPointer | undefined {
  const file = join(dir, "active.json");
  if (!existsSync(file)) return undefined;
  try {
    return pointerSchema.parse(JSON.parse(readFileSync(file, "utf8")));
  } catch {
    return undefined;
  }
}

function writePointerAtomic(dir: string, ptr: BuildPointer) {
  mkdirSync(dir, { recursive: true });
  const tmp = join(dir, "active.json.tmp");
  const target = join(dir, "active.json");
  writeFileSync(tmp, JSON.stringify(ptr, null, 2), "utf8");
  renameSync(tmp, target);
}

export class BuildEngineUpdater {
  private userDir: string;
  private bundledDir: string;
  private baseUrl: string;
  private fetchFn: typeof fetch;
  private pendingUpdate?: { patch: string; sha256: string; notes?: string };
  private lastCheckError?: string;

  constructor(opts: {
    userDir: string;
    bundledDir: string;
    baseUrl?: string;
    fetchFn?: typeof fetch;
  }) {
    this.userDir = opts.userDir;
    this.bundledDir = opts.bundledDir;
    this.baseUrl = (opts.baseUrl ?? DEFAULT_BUILD_DATA_URL).trim();
    this.fetchFn = opts.fetchFn ?? fetch;
  }

  private currentPointer(): BuildPointer | undefined {
    return readPointer(this.userDir) ?? readPointer(this.bundledDir);
  }

  getStatus(): BuildEngineStatus {
    const ptr = this.currentPointer();
    const pobBundled =
      existsSync(join(this.userDir, "pob2", "luajit.exe")) ||
      existsSync(join(this.bundledDir, "pob2", "luajit.exe"));
    return {
      currentPatch: ptr?.active.patch ?? CURRENT_GAME_PATCH,
      engineKind: pobBundled ? "pob2-luajit" : "builtin-static",
      updateAvailable: this.pendingUpdate,
      canRollback: Boolean(ptr?.previous),
      previousPatch: ptr?.previous?.patch,
      lastCheckError: this.lastCheckError,
    };
  }

  /**
   * Automatically checks remote active.json without installing.
   * User must explicitly confirm installation via installUpdate().
   */
  async checkForUpdate(): Promise<BuildEngineStatus> {
    this.lastCheckError = undefined;
    if (!this.baseUrl) {
      return this.getStatus();
    }
    const base = this.baseUrl.endsWith("/") ? this.baseUrl : this.baseUrl + "/";
    try {
      const res = await this.fetchFn(base + "active.json", {
        headers: {
          "User-Agent": "WraeclastLens/0.1",
          Accept: "application/json",
        },
        signal: AbortSignal.timeout(12_000),
      });
      if (!res.ok) {
        this.lastCheckError = `HTTP ${res.status}`;
        return this.getStatus();
      }
      const remote = pointerSchema.parse(JSON.parse(await res.text()));
      const cur = this.currentPointer();
      const curPatch = cur?.active.patch ?? CURRENT_GAME_PATCH;
      const newer =
        remote.active.sha256 !== cur?.active.sha256 &&
        remote.active.patch.localeCompare(curPatch, "en", { numeric: true }) >=
          0;
      this.pendingUpdate = newer ? remote.active : undefined;
    } catch (e) {
      // Offline mode: local editing and calculations continue unaffected.
      this.lastCheckError = String(e);
    }
    return this.getStatus();
  }

  /**
   * Downloads, verifies checksum & archive integrity, and atomically switches active.json.
   * Preserves previous working version for rollback and on any failure.
   */
  async installUpdate(): Promise<{
    installed: boolean;
    status: BuildEngineStatus;
    error?: string;
  }> {
    if (!this.pendingUpdate || !this.baseUrl) {
      return {
        installed: false,
        status: this.getStatus(),
        error: "Нет доступного обновления.",
      };
    }
    const target = this.pendingUpdate;
    const base = this.baseUrl.endsWith("/") ? this.baseUrl : this.baseUrl + "/";
    try {
      const res = await this.fetchFn(base + target.sha256 + ".json.gz", {
        headers: { "User-Agent": "WraeclastLens/0.1" },
        signal: AbortSignal.timeout(30_000),
      });
      if (!res.ok) {
        return {
          installed: false,
          status: this.getStatus(),
          error: `Ошибка загрузки архива: HTTP ${res.status}`,
        };
      }
      const buf = Buffer.from(await res.arrayBuffer());
      if (sha256(buf) !== target.sha256) {
        return {
          installed: false,
          status: this.getStatus(),
          error: "Контрольная сумма архива не совпадает. Текущая версия сохранена.",
        };
      }
      // Verify gzip + JSON compatibility before atomic switch
      const parsed = JSON.parse(gunzipSync(buf).toString("utf8"));
      if (!parsed || typeof parsed !== "object" || !parsed.patch) {
        return {
          installed: false,
          status: this.getStatus(),
          error: "Несовместимый формат данных движка. Текущая версия сохранена.",
        };
      }

      mkdirSync(this.userDir, { recursive: true });
      const archiveTmp = join(this.userDir, `${target.sha256}.json.gz.tmp`);
      const archiveFinal = join(this.userDir, `${target.sha256}.json.gz`);
      writeFileSync(archiveTmp, buf);
      renameSync(archiveTmp, archiveFinal);

      const cur = this.currentPointer();
      const prevEntry = cur?.active ?? {
        patch: CURRENT_GAME_PATCH,
        sha256: "0".repeat(64),
      };
      writePointerAtomic(this.userDir, {
        schema: 1,
        active: target,
        previous: prevEntry,
      });
      this.pendingUpdate = undefined;
      return { installed: true, status: this.getStatus() };
    } catch (e) {
      return {
        installed: false,
        status: this.getStatus(),
        error: `Установка прервана (${String(e)}). Рабочая версия сохранена.`,
      };
    }
  }

  rollback(): { rolledBack: boolean; status: BuildEngineStatus; error?: string } {
    const ptr = readPointer(this.userDir);
    if (!ptr?.previous) {
      return {
        rolledBack: false,
        status: this.getStatus(),
        error: "Нет предыдущей версии для отката.",
      };
    }
    writePointerAtomic(this.userDir, {
      schema: 1,
      active: ptr.previous,
      previous: undefined,
    });
    return { rolledBack: true, status: this.getStatus() };
  }
}
