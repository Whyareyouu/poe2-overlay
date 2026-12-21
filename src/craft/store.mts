import { createHash, randomUUID } from "node:crypto";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { gzipSync, gunzipSync } from "node:zlib";
import { z } from "zod";
import { indexCatalog } from "./catalog.mts";
import {
  digest,
  readJson,
  snapshot,
  validate,
  version,
  type Snapshot,
} from "./schema.mts";

export const sha256 = (bytes: Buffer | string) =>
  createHash("sha256").update(bytes).digest("hex");
const release = z.strictObject({ patch: version, sha256: digest });
const pointer = z.strictObject({
  schema: z.literal(1),
  active: release,
  previous: release.optional(),
});
type Release = z.infer<typeof release>;

export function encode(data: Snapshot) {
  const checked = validate(snapshot.parse(data));
  indexCatalog(checked);
  const json = JSON.stringify(checked);
  return gzipSync(sha256(json) + "\n" + json, { level: 9 });
}

export function decode(bytes: Buffer): Snapshot {
  const text = gunzipSync(bytes, {
    maxOutputLength: 128 * 1024 * 1024,
  }).toString();
  const json = text.slice(65);
  if (text[64] !== "\n" || sha256(json) !== text.slice(0, 64))
    throw Error("Invalid snapshot checksum");
  return validate(snapshot.parse(readJson(json, "craft snapshot")));
}

function state(dir: string) {
  return pointer.parse(
    readJson(readFileSync(join(dir, "active.json"), "utf8"), "active.json"),
  );
}

function open(dir: string, ref: Release) {
  const bytes = readFileSync(join(dir, ref.sha256 + ".json.gz"));
  if (sha256(bytes) !== ref.sha256)
    throw Error("Catalog checksum mismatch: " + ref.patch);
  const data = decode(bytes);
  if (data.manifest.patch !== ref.patch) throw Error("Catalog patch mismatch");
  return indexCatalog(data);
}

export function loadCatalog(dir: string, gamePatch?: string) {
  const { active, previous } = state(dir);
  try {
    return {
      catalog: open(dir, active),
      release: active,
      stale: !!gamePatch && gamePatch !== active.patch,
      fallback: false,
    };
  } catch (error) {
    if (!previous) throw error;
    return {
      catalog: open(dir, previous),
      release: previous,
      stale: !!gamePatch && gamePatch !== previous.patch,
      fallback: true,
      reason: String(error),
    };
  }
}

// An interrupted update can leave an unused file, never a partially written active set.
function publish(file: string, content: Buffer | string) {
  const tmp = file + "." + randomUUID() + ".tmp";
  writeFileSync(tmp, content, { flag: "wx", flush: true });
  renameSync(tmp, file);
}
function activate(dir: string, active: Release, previous?: Release) {
  publish(
    join(dir, "active.json"),
    JSON.stringify({ schema: 1, active, previous }, null, 2) + "\n",
  );
}

export function install(dir: string, bytes: Buffer) {
  const data = decode(bytes);
  const next = { patch: data.manifest.patch, sha256: sha256(bytes) };
  mkdirSync(dir, { recursive: true });
  const current = existsSync(join(dir, "active.json"))
    ? loadCatalog(dir)
    : undefined;
  if (current?.release.sha256 === next.sha256 && !current.fallback) return next;
  if (
    current &&
    next.patch.localeCompare(current.release.patch, "en", { numeric: true }) < 0
  )
    throw Error("Older patch: use rollback");
  publish(join(dir, next.sha256 + ".json.gz"), bytes);
  open(dir, next);
  activate(
    dir,
    next,
    current?.release.sha256 !== next.sha256 ? current?.release : undefined,
  );
  return next;
}

export function rollback(dir: string) {
  const { active, previous } = state(dir);
  if (!previous) throw Error("No previous catalog");
  open(dir, previous);
  let valid = true;
  try {
    open(dir, active);
  } catch {
    valid = false;
  }
  activate(dir, previous, valid ? active : undefined);
  return previous;
}
