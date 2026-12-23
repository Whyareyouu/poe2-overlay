import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { install, loadCatalog, sha256 } from "../src/craft/store.mts";
import { digest, version } from "../src/craft/schema.mts";

const remotePointerSchema = z.strictObject({
  schema: z.literal(1),
  active: z.strictObject({
    patch: version,
    sha256: digest,
  }),
  previous: z
    .strictObject({
      patch: version,
      sha256: digest,
    })
    .optional(),
});

export type CatalogUpdateResult = {
  updated: boolean;
  patch?: string;
  sha256?: string;
  reason?: string;
};

export type CatalogUpdateOptions = {
  /** Writable per-user directory, e.g. path.join(app.getPath("userData"), "craft-data"). */
  userCraftDir: string;
  /** Read-only bundled fallback directory, e.g. path.join(appRoot, "data", "craft"). */
  bundledCraftDir: string;
  /** Base raw URL hosting active.json and <sha256>.json.gz (must end with '/'). */
  baseUrl?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
};

export const DEFAULT_CRAFT_DATA_URL =
  process.env.WL_CRAFT_DATA_URL || "";

function currentActiveRelease(userCraftDir: string, bundledCraftDir: string) {
  for (const dir of [userCraftDir, bundledCraftDir]) {
    const activeFile = join(dir, "active.json");
    if (!existsSync(activeFile)) continue;
    try {
      const parsed = remotePointerSchema.parse(
        JSON.parse(readFileSync(activeFile, "utf8")),
      );
      return parsed.active;
    } catch {
      // Try next fallback directory.
    }
  }
  return undefined;
}

/**
 * Checks remote active.json and atomically installs a newer verified craft catalog
 * into `userCraftDir` without requiring a new application build.
 * On corruption or validation failure, the previous snapshot remains active.
 */
export async function checkCraftCatalogUpdate(
  opts: CatalogUpdateOptions,
): Promise<CatalogUpdateResult> {
  const baseUrl = (opts.baseUrl ?? DEFAULT_CRAFT_DATA_URL).trim();
  if (!baseUrl) {
    return { updated: false, reason: "no_remote_url" };
  }
  const normalizedBase = baseUrl.endsWith("/") ? baseUrl : baseUrl + "/";
  const doFetch = opts.fetchFn ?? fetch;
  const timeout = opts.timeoutMs ?? 15_000;

  const current = currentActiveRelease(opts.userCraftDir, opts.bundledCraftDir);

  let pointerText: string;
  try {
    const res = await doFetch(normalizedBase + "active.json", {
      headers: { "User-Agent": "WraeclastLens/0.1", Accept: "application/json" },
      signal: AbortSignal.timeout(timeout),
      redirect: "follow",
    });
    if (!res.ok) {
      return { updated: false, reason: `http_${res.status}` };
    }
    pointerText = await res.text();
  } catch (e) {
    return { updated: false, reason: `fetch_pointer_failed: ${String(e)}` };
  }

  let remote: z.infer<typeof remotePointerSchema>;
  try {
    remote = remotePointerSchema.parse(JSON.parse(pointerText));
  } catch (e) {
    return { updated: false, reason: `invalid_pointer: ${String(e)}` };
  }

  if (current && current.sha256 === remote.active.sha256) {
    return {
      updated: false,
      patch: current.patch,
      sha256: current.sha256,
      reason: "up_to_date",
    };
  }
  if (
    current &&
    remote.active.patch.localeCompare(current.patch, "en", { numeric: true }) < 0
  ) {
    return {
      updated: false,
      patch: current.patch,
      sha256: current.sha256,
      reason: "older_remote_patch",
    };
  }

  let bytes: Buffer;
  try {
    const res = await doFetch(normalizedBase + remote.active.sha256 + ".json.gz", {
      headers: { "User-Agent": "WraeclastLens/0.1" },
      signal: AbortSignal.timeout(Math.max(timeout, 30_000)),
      redirect: "follow",
    });
    if (!res.ok) {
      return { updated: false, reason: `archive_http_${res.status}` };
    }
    const buf = Buffer.from(await res.arrayBuffer());
    if (buf.length > 64 * 1024 * 1024) {
      return { updated: false, reason: "archive_too_large" };
    }
    bytes = buf;
  } catch (e) {
    return { updated: false, reason: `fetch_archive_failed: ${String(e)}` };
  }

  if (sha256(bytes) !== remote.active.sha256) {
    return { updated: false, reason: "checksum_mismatch" };
  }

  try {
    const installed = install(opts.userCraftDir, bytes);
    // Smoke-verify that the installed catalog loads cleanly.
    loadCatalog(opts.userCraftDir);
    return {
      updated: true,
      patch: installed.patch,
      sha256: installed.sha256,
    };
  } catch (e) {
    return { updated: false, reason: `install_failed: ${String(e)}` };
  }
}
