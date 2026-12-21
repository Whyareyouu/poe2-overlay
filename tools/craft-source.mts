import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { setTimeout as wait } from "node:timers/promises";
import { z } from "zod";
import {
  manifest,
  readJson,
  repoeFiles,
  snapshot,
  validate,
  version,
  type Snapshot,
  type Page,
} from "../src/craft/schema.mts";
import { sha256 } from "../src/craft/store.mts";

export const exportUrl = "https://repoe-fork.github.io/poe2/";
export const dbUrl = "https://poe2db.tw/us/";
const files = repoeFiles.map((name) => name + ".min.json");

function patchFrom(html: string) {
  return version.parse(html.match(/RePoE - PoE2 version ([\w.]+)/)?.[1]);
}

export async function latestPatch() {
  const response = await fetch(exportUrl, {
    signal: AbortSignal.timeout(30000),
  });
  if (!response.ok) throw Error(exportUrl + " HTTP " + response.status);
  return patchFrom(await response.text());
}

// Only accept known links from the public index. Never evaluate embedded JavaScript.
export function pageNames(html: string) {
  const pages = new Set(
    [...html.matchAll(/href="(?:\/us\/)?([\w-]+)#ModifiersCalc"/g)].map(
      (m) => m[1],
    ),
  );
  if (!pages.has("Bows") || !pages.has("Amulets"))
    throw Error("PoE2DB: missing class index");
  for (const m of html.matchAll(
    /href="(?:\/us\/)?(Waystones_\w+|Expedition_Logbook|Inscribed_Ultimatum|Prosperos_Coin|Strongbox)"/g,
  ))
    pages.add(m[1]);
  return [...pages].sort();
}

export async function download(dir: string) {
  mkdirSync(dir, { recursive: false });
  async function save(file: string, url: string) {
    const res = await fetch(url, { signal: AbortSignal.timeout(60000) });
    if (!res.ok) throw Error(url + " HTTP " + res.status);
    const bytes = Buffer.from(await res.arrayBuffer());
    writeFileSync(join(dir, file), bytes, { flag: "wx" });
    return bytes.toString();
  }
  const patch = patchFrom(await save("RePoE.html", exportUrl));
  for (const name of files) await save(name, exportUrl + name);
  const pages = pageNames(await save("Modifiers.html", dbUrl + "Modifiers"));
  for (const name of pages) {
    await wait(1000);
    await save(name + ".html", dbUrl + name);
  }
  if (patchFrom(await save("RePoE-end.html", exportUrl)) !== patch)
    throw Error("Patch changed during download");
  seal(dir, patch);
}

export function seal(dir: string, patch: string) {
  const read = (f: string) => readFileSync(join(dir, f));
  for (const f of ["RePoE.html", "RePoE-end.html"]) {
    if (patchFrom(read(f).toString()) !== patch)
      throw Error("RePoE patch mismatch: " + f);
  }
  const pages = pageNames(read("Modifiers.html").toString());
  const names = [
    "RePoE.html",
    "RePoE-end.html",
    "Modifiers.html",
    ...files,
    ...pages.map((p) => p + ".html"),
  ];
  const sources = manifest.parse({
    schema: 1,
    patch,
    capturedAt: new Date().toISOString(),
    files: Object.fromEntries(names.map((name) => [name, sha256(read(name))])),
  });
  writeFileSync(
    join(dir, "sources.json"),
    JSON.stringify(sources, null, 2) + "\n",
    { flag: "wx" },
  );
}

const field = z.union([
  z.int().nonnegative(),
  z.string().regex(/^\d+$/).transform(Number),
]);
const row = z.object({
  Name: z.string(),
  Code: z.string().optional(),
  Level: field,
  ModGenerationTypeID: field,
  ModFamilyList: z.array(z.string()),
  spawn_no: z.array(z.string()).optional(),
  DropChance: field.optional(),
  str: z.string().optional(),
});
const header = z.object({
  ItemClassesCode: z.string(),
  tags: z.string().nullish(),
  BaseItemName: z.string().optional(),
});
function plain(s: string) {
  return s
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<[^>]*>/g, "")
    .replaceAll("&#039;", "'")
    .replaceAll("&amp;", "&")
    .trim();
}

export function importPage(html: string, name: string): Page | string {
  const json = html.match(/new ModsView\((.*)\);/)?.[1];
  if (!json) {
    if (
      ["Expedition_Logbook", "Prosperos_Coin"].includes(name) &&
      html.includes("</html>")
    )
      return "No ModsView table";
    throw Error("PoE2DB: missing ModsView for " + name);
  }
  const view = z.record(z.string(), z.unknown()).parse(readJson(json, name));
  const opt = header.parse(view.opt);
  if (!opt.ItemClassesCode && name === "Strongbox")
    return "No RePoE item class for Strongbox";
  const pools: Page["pools"] = {};
  for (const [key, value] of Object.entries(view)) {
    if (["config", "ids", "baseitem", "opt", "gen"].includes(key)) continue;
    if (!Array.isArray(value)) throw Error("Unknown ModsView field: " + key);
    if (value.length === 0) continue;
    pools[key] = z
      .array(row)
      .parse(value)
      .map((r) => ({
        name: plain(r.Name),
        code: r.Code,
        level: r.Level,
        families: r.ModFamilyList,
        spawnTags: r.spawn_no ?? [],
        generation: r.ModGenerationTypeID,
        rawWeight: r.DropChance ?? null,
        text: plain(r.str ?? ""),
      }));
  }
  if (!pools.normal) throw Error("Missing normal pool: " + name);
  return {
    classId: opt.ItemClassesCode,
    tag: opt.tags ?? undefined,
    baseName: opt.BaseItemName,
    pools,
  };
}

export function build(dir: string): Snapshot {
  const info = manifest.parse(
    readJson(readFileSync(join(dir, "sources.json"), "utf8"), "sources.json"),
  );
  function read(file: string) {
    const bytes = readFileSync(join(dir, file));
    if (sha256(bytes) !== info.files[file])
      throw Error("Source checksum mismatch: " + file);
    return bytes.toString();
  }
  for (const name of ["RePoE.html", "RePoE-end.html"])
    if (patchFrom(read(name)) !== info.patch)
      throw Error("Source patch mismatch");
  const entries = repoeFiles.map((key) => [
    key,
    readJson(read(key + ".min.json"), key),
  ]);
  const pages: Snapshot["pages"] = {},
    gaps: Snapshot["gaps"] = {};
  for (const name of pageNames(read("Modifiers.html"))) {
    const page = importPage(read(name + ".html"), name);
    if (typeof page === "string") gaps[name] = page;
    else pages[name] = page;
  }
  return validate(
    snapshot.parse({
      manifest: info,
      ...Object.fromEntries(entries),
      pages,
      gaps,
    }),
  );
}
