import { createWorker, OEM, PSM, type Worker } from "tesseract.js";
import type { Mat } from "@techstark/opencv-js";
import { join } from "node:path";
import { PNG } from "pngjs";
import type { Hit } from "../../src/model";
import {
  clampRect,
  intersects,
  type Box,
  type CV,
  type Occluder,
  type References,
  type UiMode,
} from "./types";
import { detectRuneTooltips } from "./occluder";

let sharedWorker: Promise<Worker> | undefined;

function unpack(p: string): string {
  return p.replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
}

async function getOcrWorker(): Promise<Worker> {
  if (!sharedWorker) {
    sharedWorker = (async () => {
      const worker = await createWorker("eng", OEM.LSTM_ONLY, {
        langPath: unpack(
          join(require("@tesseract.js-data/eng").langPath, "../4.0.0_best_int"),
        ),
        workerPath: unpack(
          require.resolve("tesseract.js/src/worker-script/node/index.js"),
        ),
        cacheMethod: "none",
        gzip: true,
      });
      await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
      return worker;
    })().catch((err) => {
      sharedWorker = undefined;
      throw err;
    });
  }
  return sharedWorker;
}

export async function closeOcrWorker(): Promise<void> {
  const pending = sharedWorker;
  sharedWorker = undefined;
  if (!pending) return;
  try {
    const w = await pending;
    await w.terminate();
  } catch {
    // Ignore shutdown errors.
  }
}

export function foldName(s: string): string {
  return s
    .replace(/[\u2018\u2019`]/g, "'")
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
}

function digitsOnly(s: string): string {
  return s.replace(/[^0-9]/g, "");
}

export function editDistance(a: string, b: string): number {
  const m = a.length;
  const n = b.length;
  if (m === 0) return n;
  if (n === 0) return m;
  const prev = new Int32Array(n + 1);
  const curr = new Int32Array(n + 1);
  for (let j = 0; j <= n; j++) prev[j] = j;
  for (let i = 1; i <= m; i++) {
    curr[0] = i;
    const ca = a.charCodeAt(i - 1);
    for (let j = 1; j <= n; j++) {
      const cost = ca === b.charCodeAt(j - 1) ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    prev.set(curr);
  }
  return prev[n];
}

function ocrDigit(ch: string): string {
  if (ch >= "0" && ch <= "9") return ch;
  switch (ch) {
    case "O":
    case "o":
    case "Q":
    case "D":
      return "0";
    case "Z":
    case "z":
      return "2";
    case "S":
    case "s":
      return "5";
    case "B":
      return "8";
    default:
      return "1";
  }
}

const FIXED_EXPEDITION_NOTES: { words: string[]; note: string }[] = [
  { words: ["unique", "belt"], note: "Headhunter!" },
  { words: ["random", "currency"], note: "5 Mirrors" },
];

export function fixedExpeditionNote(text: string): string | undefined {
  const lower = text.toLowerCase();
  return FIXED_EXPEDITION_NOTES.find((f) =>
    f.words.every((w) => lower.includes(w)),
  )?.note;
}

export function fuzzyMatchName(
  rawText: string,
  names: Map<string, string>,
): string | undefined {
  const key = foldName(rawText);
  if (key.length < 3) return undefined;
  const exact = names.get(key) ?? names.get(key.replace(/aloy$/, "alloy"));
  if (exact) return exact;

  // Match within max(1, floor(len / 8)) edits (PriceBook.cs / TitleReader.cs),
  // requiring exact numeric parity when a candidate name carries digits (e.g. Level 19 vs 20).
  const keyDigits = digitsOnly(key);
  const maxDist = Math.max(1, Math.floor(key.length / 8));
  let bestName: string | undefined;
  let bestDist = Infinity;
  let tied = false;

  for (const [folded, canonical] of names) {
    if (Math.abs(folded.length - key.length) > maxDist) continue;
    const candDigits = digitsOnly(folded);
    if (candDigits.length > 0 && candDigits !== keyDigits) continue;
    const d = editDistance(key, folded);
    if (d <= maxDist) {
      if (d < bestDist) {
        bestDist = d;
        bestName = canonical;
        tied = false;
      } else if (d === bestDist && canonical !== bestName) {
        tied = true;
      }
    }
  }
  return tied ? undefined : bestName;
}

export function reward(
  line: string,
  names: Map<string, string>,
): { name: string; count: number; note?: string } | undefined {
  const raw = line
    .trim()
    .replace(/^[|:._\-~*•+\s]+/, "")
    .replace(/[|:._\-~*•+\s]+$/, "");
  if (!raw || /skill level|grants skill/i.test(raw)) return undefined;

  // Allow matching "Nx Name" even if leading rune noise leaked into the start of the line.
  const countMatch =
    /(?:^|\s)([0-9OoQDlIi|!ZzSsB]{1,3})\s*[x×]\s+(.{3,})$/.exec(raw);
  const textPart = (countMatch ? countMatch[2] : raw).trim();
  const count = countMatch
    ? Number([...countMatch[1]].map(ocrDigit).join(""))
    : 1;
  if (!Number.isFinite(count) || count <= 0) return undefined;

  const note = fixedExpeditionNote(textPart);
  if (note) return { name: "", count, note };

  const matched = fuzzyMatchName(textPart, names);
  const folded = foldName(textPart);
  if (
    !matched &&
    !countMatch &&
    (!/^[A-Za-z][A-Za-z0-9 '()\-]+$/.test(textPart) || folded.length < 5)
  ) {
    return undefined;
  }
  return { name: matched ?? "", count };
}

function buildNameLookup(
  ref: References,
  knownNames?: string[],
): Map<string, string> {
  const names = new Map<string, string>();
  // Prefer market-priced names first so exact scout keys win over catalog-only variants.
  if (knownNames) {
    for (const n of knownNames) {
      const k = foldName(n);
      if (k.length >= 3 && !names.has(k)) names.set(k, n);
    }
  }
  for (const n of ref.allNames) {
    const k = foldName(n);
    if (k.length >= 3 && !names.has(k)) names.set(k, n);
  }
  return names;
}

function matToPngBuffer(cv: CV, src: Mat): Buffer {
  const rgba = new cv.Mat();
  try {
    if (src.channels() === 1) cv.cvtColor(src, rgba, cv.COLOR_GRAY2RGBA);
    else if (src.channels() === 3) cv.cvtColor(src, rgba, cv.COLOR_RGB2RGBA);
    else src.copyTo(rgba);
    const png = new PNG({ width: rgba.cols, height: rgba.rows });
    png.data.set(rgba.data);
    return PNG.sync.write(png);
  } finally {
    rgba.delete();
  }
}

// Preprocess parchment text for Tesseract: take max(R,G,B) first so colored purple/blue/gold
// rune symbols and brown borders wash out to white while dark black ink stays crisp, then upscale
// 2x with cubic interpolation + soft contrast stretch and white padding border.
function prepareParchmentOcr(
  cv: CV,
  frame: Mat,
  area: Box,
  scale = 2,
  pad = 16,
): Buffer {
  const maxCh = new cv.Mat(area.h, area.w, cv.CV_8UC1);
  const large = new cv.Mat();
  const padded = new cv.Mat();
  try {
    const src = frame.data;
    const fCols = frame.cols;
    const dst = maxCh.data;
    for (let y = 0; y < area.h; y++) {
      const srcRow = (area.y + y) * fCols + area.x;
      const dstRow = y * area.w;
      for (let x = 0; x < area.w; x++) {
        const o = (srcRow + x) * 4;
        const r = src[o];
        const g = src[o + 1];
        const b = src[o + 2];
        dst[dstRow + x] = r > g ? (r > b ? r : b) : g > b ? g : b;
      }
    }
    cv.resize(
      maxCh,
      large,
      new cv.Size(Math.round(area.w * scale), Math.round(area.h * scale)),
      0,
      0,
      cv.INTER_CUBIC,
    );
    const d = large.data;
    for (let i = 0; i < d.length; i++) {
      const v = d[i];
      if (v <= 85) d[i] = 0;
      else if (v >= 145) d[i] = 255;
      else d[i] = Math.round(((v - 85) * 255) / 60);
    }
    cv.copyMakeBorder(
      large,
      padded,
      pad,
      pad,
      pad,
      pad,
      cv.BORDER_CONSTANT,
      new cv.Scalar(255, 255, 255, 255),
    );
    return matToPngBuffer(cv, padded);
  } finally {
    padded.delete();
    large.delete();
    maxCh.delete();
  }
}

export async function readExpedition(
  cv: CV,
  frame: Mat,
  gray: Mat,
  ref: References,
  anchorX: number,
  anchorY: number,
  mode: UiMode,
  knownNames?: string[],
): Promise<Hit[]> {
  const names = buildNameLookup(ref, knownNames);
  const width = 670;
  const height = mode === "controller" ? 745 : 715;
  const start = mode === "controller" ? anchorX - 490 : anchorX - 493;
  const top = mode === "controller" ? anchorY + 65 : anchorY + 62;
  const windowRight = mode === "controller" ? anchorX + 212 : anchorX + 213;

  const listBox = clampRect(start, top, width, height, frame.cols, frame.rows);
  if (!listBox || listBox.w < 300 || listBox.h < 100) return [];

  const runeTooltips = detectRuneTooltips(cv, gray, listBox);
  // Keyboard UI text is ~17px tall at 1440p (2x -> 34px); Controller UI text is already ~31px tall (1.25x -> 39px).
  const scale = mode === "controller" ? 1.25 : 2;
  const pad = 16;
  const ocrPng = prepareParchmentOcr(cv, frame, listBox, scale, pad);
  const worker = await getOcrWorker();
  await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
  const { data: result } = await worker.recognize(ocrPng, {}, { blocks: true });

  const hits: Hit[] = [];
  for (const block of result.blocks ?? []) {
    for (const para of block.paragraphs) {
      for (const line of para.lines) {
        const x1 = (line.bbox.x1 - pad) / scale;
        const y0 = (line.bbox.y0 - pad) / scale;
        const y1 = (line.bbox.y1 - pad) / scale;
        if (x1 < listBox.w - 85 || y0 < -2 || y1 > listBox.h + 2) continue;

        // If rune glyphs on the left got merged into the same OCR line, keep only the right-aligned
        // cluster of words separated by a large horizontal gap (> 40 px in reference coords).
        let text = line.text;
        const words = line.words ?? [];
        if (words.length > 1) {
          let splitAt = 0;
          for (let i = words.length - 1; i > 0; i--) {
            const gap = (words[i].bbox.x0 - words[i - 1].bbox.x1) / scale;
            if (gap > 42) {
              splitAt = i;
              break;
            }
          }
          if (splitAt > 0) {
            text = words
              .slice(splitAt)
              .map((w) => w.text)
              .join(" ");
          }
        }

        const cy = listBox.y + (y0 + y1) / 2;
        const rowHitBox: Box = {
          x: listBox.x + Math.floor(listBox.w * 0.45),
          y: Math.floor(cy - 12),
          w: Math.floor(listBox.w * 0.55),
          h: 24,
        };
        if (runeTooltips.some((tt) => intersects(tt, rowHitBox))) continue;

        const item = reward(text, names);
        if (!item) continue;

        const hitX =
          mode === "controller"
            ? Math.min(0.96, (listBox.x + listBox.w - 62) / frame.cols)
            : Math.min(0.96, (windowRight + 52) / frame.cols);
        const hitY =
          mode === "controller"
            ? Math.max(0.02, (cy - 50) / frame.rows)
            : cy / frame.rows;

        hits.push({
          name: item.name,
          count: item.count,
          x: hitX,
          y: hitY,
          ...(item.note ? { note: item.note } : {}),
        });
      }
    }
  }
  return hits;
}

// Read the title bar of an open item tooltip to disambiguate a hovered greyed-out omen,
// tiered currency, or unique item (TooltipResolver.cs / TitleReader.cs).
export async function readTooltipTitle(
  cv: CV,
  frame: Mat,
  tooltip: Occluder,
  candidates: string[],
): Promise<string | undefined> {
  if (!tooltip.kind.startsWith("tooltip-") || !candidates.length) return undefined;
  const twoLines =
    tooltip.kind === "tooltip-rare" || tooltip.kind === "tooltip-unique";
  const cap = 40;
  const h = twoLines ? 76 : 46;
  const area = clampRect(
    tooltip.bounds.x + cap,
    tooltip.bounds.y,
    tooltip.bounds.w - 2 * cap,
    h,
    frame.cols,
    frame.rows,
  );
  if (!area || area.w < 20 || area.h < 10) return undefined;

  const roi = frame.roi(new cv.Rect(area.x, area.y, area.w, area.h));
  const large = new cv.Mat();
  const gray = new cv.Mat();
  try {
    cv.resize(
      roi,
      large,
      new cv.Size(area.w * 2, area.h * 2),
      0,
      0,
      cv.INTER_CUBIC,
    );
    cv.cvtColor(large, gray, cv.COLOR_RGBA2GRAY);
    // Invert light-on-dark PoE 2 tooltip title bar into crisp dark-on-light text for Tesseract.
    const d = gray.data;
    for (let i = 0; i < d.length; i++) {
      const v = d[i];
      d[i] = v < 95 ? 255 : v > 205 ? 0 : Math.round(((205 - v) * 255) / 110);
    }
    const worker = await getOcrWorker();
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SINGLE_BLOCK });
    const { data } = await worker.recognize(matToPngBuffer(cv, gray));
    const lookup = new Map<string, string>();
    for (const c of candidates) lookup.set(foldName(c), c);

    for (const rawLine of data.text.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.length < 3) continue;
      const hit = fuzzyMatchName(line, lookup);
      if (hit) return hit;
    }
    return undefined;
  } finally {
    gray.delete();
    large.delete();
    roi.delete();
  }
}
