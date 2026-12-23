import type { Mat } from "@techstark/opencv-js";
const cvModule: typeof import("@techstark/opencv-js") = require("@techstark/opencv-js");
import { PNG } from "pngjs";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import type { Settings, Hit } from "../src/model";
import {
  clampRect,
  holds,
  minMaxLoc,
  overlaps,
  type Box,
  type CompiledBlob,
  type CornerPiece,
  type CV,
  type DigitTemplate,
  type Occluder,
  type Point,
  type References,
  type Sample,
  type ScanOptions,
  type ScanResult,
  type TemplateMeta,
  type UiMode,
} from "./vision/types";
import { detectGridOccluders, locateInventoryPanel } from "./vision/occluder";
import { closeOcrWorker, readExpedition, readTooltipTitle, reward } from "./vision/ocr";

export { reward, closeOcrWorker };
export type { References, ScanOptions, ScanResult };

export const cell = 70.18;

const W = 24;
const H = 48;
const PIXELS = W * H; // 1152

// Recognition thresholds calibrated against PoE 2 screenshots (Tuning.cs).
const MIN_SCORE = 0.45;
const MIN_MARGIN = 0.03;
const MIN_MULTI_SCORE = 0.60;
const MIN_MULTI_MARGIN = 0.10;
const LEARNED_MIN_SCORE = 0.82;
const LEARNED_MIN_LEAD = 0.04;
const GRAY_WEIGHT = 0.70;
const EDGE_WEIGHT = 0.30;
const COLOR_PENALTY_WEIGHT = 0.45;
const COLOR_PENALTY_SAT = 0.10;
const COLOR_PENALTY_MIN_PX = 12;
const DARK_SUM = 100;
const WIDEST_ASPECT = 2.4;
const REF_HEIGHT = 1440;

const readPng = (file: string) => PNG.sync.read(readFileSync(file));

function matFromPng(cv: CV, img: PNG): Mat {
  return cv.matFromImageData({
    data: new Uint8ClampedArray(img.data),
    width: img.width,
    height: img.height,
  });
}

function cornerOfOneCell(w: number, h: number, x: number, y: number): boolean {
  return w === 1 && h === 1 && ((x < 8 && y < 15) || (x > 15 && y > 31));
}

function exampleMask(w: number, h: number): Uint8Array {
  const mask = new Uint8Array(PIXELS);
  for (let y = 3; y < H - 3; y++) {
    for (let x = 2; x < W - 2; x++) {
      if (!cornerOfOneCell(w, h, x, y)) mask[y * W + x] = 255;
    }
  }
  return mask;
}

function compileBlob(
  index: number,
  offset: number,
  gray: Uint8Array,
  edge: Uint8Array,
  color: Uint8Array,
  mask: Uint8Array,
): CompiledBlob {
  let activeCount = 0;
  let colorCount = 0;
  for (let i = 0; i < PIXELS; i++) {
    if (mask[i] > 0) {
      activeCount++;
      const c3 = i * 3;
      if (color[c3] + color[c3 + 1] + color[c3 + 2] >= 128) colorCount++;
    }
  }

  const activeIdx = new Uint16Array(activeCount);
  const activeW = new Float32Array(activeCount);
  let sumW = 0;
  let sumWG = 0;
  let sumWE = 0;
  let ai = 0;
  for (let i = 0; i < PIXELS; i++) {
    const m = mask[i];
    if (m === 0) continue;
    const wk = m / 255;
    activeIdx[ai] = i;
    activeW[ai] = wk;
    sumW += wk;
    sumWG += wk * gray[i];
    sumWE += wk * edge[i];
    ai++;
  }

  const meanG = sumW > 0 ? sumWG / sumW : 0;
  const meanE = sumW > 0 ? sumWE / sumW : 0;
  const centeredG = new Float32Array(activeCount);
  const centeredE = new Float32Array(activeCount);
  let varG = 0;
  let varE = 0;
  for (let k = 0; k < activeCount; k++) {
    const p = activeIdx[k];
    const wk = activeW[k];
    const dg = gray[p] - meanG;
    const de = edge[p] - meanE;
    centeredG[k] = wk * dg;
    centeredE[k] = wk * de;
    varG += wk * dg * dg;
    varE += wk * de * de;
  }

  const colorIdx = new Uint16Array(colorCount);
  const colorR = new Uint8Array(colorCount);
  const colorG = new Uint8Array(colorCount);
  const colorB = new Uint8Array(colorCount);
  let ci = 0;
  for (let i = 0; i < PIXELS; i++) {
    if (mask[i] === 0) continue;
    const c3 = i * 3;
    const r = color[c3];
    const g = color[c3 + 1];
    const b = color[c3 + 2];
    if (r + g + b < 128) continue;
    colorIdx[ci] = i;
    colorR[ci] = r;
    colorG[ci] = g;
    colorB[ci] = b;
    ci++;
  }

  return {
    index,
    offset,
    sumW,
    invNormG: 1 / Math.sqrt(Math.max(1, varG)),
    invNormE: 1 / Math.sqrt(Math.max(1, varE)),
    activeIdx,
    activeW,
    centeredG,
    centeredE,
    colorIdx,
    colorR,
    colorG,
    colorB,
  };
}

type Mask = boolean[][];

function trimMask(a: Mask): Mask {
  const rows = a.filter((row) => row.some(Boolean));
  if (!rows.length) return [];
  const used = rows[0].map((_, i) => rows.some((row) => row[i]));
  return rows.map((row) => row.filter((_, i) => used[i]));
}

function loadDigitTemplate(dir: string, digit: number): DigitTemplate {
  const img = readPng(join(dir, "digits", `${digit}.png`));
  const rawMask: Mask = Array.from({ length: img.height }, (_, y) =>
    Array.from(
      { length: img.width },
      (_, x) => img.data[(y * img.width + x) * 4] > 128,
    ),
  );
  const mask = trimMask(rawMask);
  // Resample trimmed binary mask onto a 10x16 zero-mean Float32 vector for fast NCC.
  const gray = new Float32Array(160);
  let sum = 0;
  for (let y = 0; y < 16; y++) {
    const sy = Math.floor(((y + 0.5) * mask.length) / 16);
    for (let x = 0; x < 10; x++) {
      const sx = Math.floor(((x + 0.5) * mask[0].length) / 10);
      const v = mask[sy][sx] ? 1 : 0;
      gray[y * 10 + x] = v;
      sum += v;
    }
  }
  const mean = sum / 160;
  let normSq = 0;
  for (let i = 0; i < 160; i++) {
    gray[i] -= mean;
    normSq += gray[i] * gray[i];
  }
  return {
    digit,
    mask,
    width: mask[0]?.length ?? 0,
    height: mask.length,
    gray,
    norm: Math.sqrt(Math.max(1e-6, normSq)),
  };
}

// Build a RarityCorner piece scaled by 0.90 (matching RarityCorners.cs).
function loadCornerPiece(file: string): CornerPiece {
  const img = readPng(file);
  const scale = 0.9;
  const wholeW = Math.round(img.width * scale);
  const wholeH = Math.round(img.height * scale);

  // Area-averaged resize of RGBA PNG without needing OpenCV at synchronous catalog() time.
  const gray = new Uint8Array(wholeW * wholeH);
  const alpha = new Uint8Array(wholeW * wholeH);
  for (let y = 0; y < wholeH; y++) {
    const sy0 = (y * img.height) / wholeH;
    const sy1 = ((y + 1) * img.height) / wholeH;
    for (let x = 0; x < wholeW; x++) {
      const sx0 = (x * img.width) / wholeW;
      const sx1 = ((x + 1) * img.width) / wholeW;
      let sr = 0,
        sg = 0,
        sb = 0,
        sa = 0,
        area = 0;
      for (let iy = Math.floor(sy0); iy < Math.ceil(sy1); iy++) {
        if (iy < 0 || iy >= img.height) continue;
        const wy = Math.min(sy1, iy + 1) - Math.max(sy0, iy);
        for (let ix = Math.floor(sx0); ix < Math.ceil(sx1); ix++) {
          if (ix < 0 || ix >= img.width) continue;
          const wx = Math.min(sx1, ix + 1) - Math.max(sx0, ix);
          const w = wx * wy;
          const o = (iy * img.width + ix) * 4;
          sr += img.data[o] * w;
          sg += img.data[o + 1] * w;
          sb += img.data[o + 2] * w;
          sa += img.data[o + 3] * w;
          area += w;
        }
      }
      const inv = area > 0 ? 1 / area : 0;
      const r = sr * inv;
      const g = sg * inv;
      const b = sb * inv;
      gray[y * wholeW + x] = Math.round(0.299 * r + 0.587 * g + 0.114 * b);
      alpha[y * wholeW + x] = Math.round(sa * inv);
    }
  }

  let minX = wholeW,
    minY = wholeH,
    maxX = -1,
    maxY = -1;
  for (let y = 0; y < wholeH; y++) {
    for (let x = 0; x < wholeW; x++) {
      if (alpha[y * wholeW + x] > 100) {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      }
    }
  }
  const w = maxX - minX + 1;
  const h = maxY - minY + 1;
  const points: { x: number; y: number; v: number }[] = [];
  const templateData = new Uint8Array(w * h);
  for (let y = minY; y <= maxY; y++) {
    for (let x = minX; x <= maxX; x++) {
      const v = gray[y * wholeW + x];
      const a = alpha[y * wholeW + x];
      // Blend transparent background onto dark PoE 2 cell ground (~20) for template match pre-pass.
      const op = a / 255;
      templateData[(y - minY) * w + (x - minX)] = Math.round(
        v * op + 20 * (1 - op),
      );
      if (a > 100) {
        points.push({ x: x - minX, y: y - minY, v });
      }
    }
  }
  const mean = points.reduce((s, p) => s + p.v, 0) / Math.max(1, points.length);
  let normSq = 0;
  for (const p of points) {
    p.v -= mean;
    normSq += p.v * p.v;
  }
  return {
    points,
    length: Math.sqrt(Math.max(1, normSq)),
    w,
    h,
    inX: minX,
    inY: minY,
    wholeW,
    wholeH,
    templateData,
  };
}

export function catalog(dir: string): References {
  const payload = gunzipSync(readFileSync(join(dir, "templates.gz")));
  if (payload.subarray(0, 4).toString("ascii") !== "WLTM") {
    throw new Error("Unsupported templates.gz format; run tools/catalog.cjs");
  }
  const headerLen = payload.readUInt32LE(4);
  const header = JSON.parse(
    payload.subarray(8, 8 + headerLen).toString("utf8"),
  ) as {
    version: number;
    w: number;
    h: number;
    entries: TemplateMeta[];
  };
  const dataStart = 8 + headerLen;

  const groups = new Map<string, Sample[]>();
  const byId = new Map<string, Sample>();
  const byName = new Map<string, Sample>();
  const omenGroups = new Map<string, Sample[]>();
  const tieredFamilies = new Map<
    string,
    { tier1?: Sample; tier2?: Sample; tier3?: Sample }
  >();
  const nameSet = new Set<string>();
  const blobCache = new Map<string, CompiledBlob>();
  const exampleMasks = new Map<string, Uint8Array>();

  const getExampleMask = (w: number, h: number) => {
    const k = `${w}x${h}`;
    let m = exampleMasks.get(k);
    if (!m) {
      m = exampleMask(w, h);
      exampleMasks.set(k, m);
    }
    return m;
  };

  for (const meta of header.entries) {
    const base = dataStart + meta.offset;
    const gray = payload.subarray(base, base + PIXELS);
    const edge = payload.subarray(base + PIXELS, base + PIXELS * 2);
    const color = payload.subarray(base + PIXELS * 2, base + PIXELS * 5);
    const mask = meta.trained
      ? getExampleMask(meta.w, meta.h)
      : payload.subarray(base + PIXELS * 5, base + PIXELS * 6);

    const blobKey = `${meta.offset}:${meta.trained ? `${meta.w}x${meta.h}` : "a"}`;
    let blob = blobCache.get(blobKey);
    if (!blob) {
      blob = compileBlob(blobCache.size, meta.offset, gray, edge, color, mask);
      blobCache.set(blobKey, blob);
    }

    const sample: Sample = { ...meta, blob, gray, color, mask };
    const sizeKey = `${meta.w}x${meta.h}`;
    let bucket = groups.get(sizeKey);
    if (!bucket) {
      bucket = [];
      groups.set(sizeKey, bucket);
    }
    bucket.push(sample);

    if (!meta.trained) {
      if (!byId.has(meta.id)) byId.set(meta.id, sample);
      if (!byName.has(meta.name)) byName.set(meta.name, sample);
      nameSet.add(meta.name);
      if (meta.omenGroup) {
        let og = omenGroups.get(meta.omenGroup);
        if (!og) {
          og = [];
          omenGroups.set(meta.omenGroup, og);
        }
        if (!og.some((s) => s.id === meta.id)) og.push(sample);
      }
      if (meta.tierFamily && meta.tier) {
        let tf = tieredFamilies.get(meta.tierFamily);
        if (!tf) {
          tf = {};
          tieredFamilies.set(meta.tierFamily, tf);
        }
        if (meta.tier === 1 && !tf.tier1) tf.tier1 = sample;
        if (meta.tier === 2 && !tf.tier2) tf.tier2 = sample;
        if (meta.tier === 3 && !tf.tier3) tf.tier3 = sample;
      }
    }
  }

  const digits = Array.from({ length: 10 }, (_, d) => loadDigitTemplate(dir, d));
  const topLeftCorner = loadCornerPiece(join(dir, "left.png"));
  const bottomRightCorner = loadCornerPiece(join(dir, "right.png"));

  return {
    dir,
    groups,
    blobCount: blobCache.size,
    byId,
    byName,
    omenGroups,
    tieredFamilies,
    allNames: [...nameSet],
    digits,
    topLeftCorner,
    bottomRightCorner,
  };
}

// ---------------------------------------------------------------------------
// GameView: PoE 2 aspect clamping (2.4:1) and resolution normalization to 1440p
// ---------------------------------------------------------------------------

type GameView = {
  srcW: number;
  srcH: number;
  cropX: number;
  shownW: number;
  refW: number;
  refH: number;
  toNormX: (refX: number) => number;
  toNormY: (refY: number) => number;
  pointerToRef: (p?: Point) => Point | undefined;
};

function makeGameView(cv: CV, src: Mat): { frame: Mat; view: GameView } {
  const srcW = src.cols;
  const srcH = src.rows;
  const shownW = Math.min(srcW, Math.round(srcH * WIDEST_ASPECT));
  const cropX = Math.floor((srcW - shownW) / 2);
  const sameScale = Math.abs(srcH / REF_HEIGHT - 1) < 0.02;
  const refH = sameScale ? srcH : REF_HEIGHT;
  const refW = sameScale ? shownW : Math.round((shownW * REF_HEIGHT) / srcH);

  const cropped =
    cropX > 0 || shownW !== srcW
      ? src.roi(new cv.Rect(cropX, 0, shownW, srcH))
      : src;
  const frame = new cv.Mat();
  try {
    if (sameScale) {
      cropped.copyTo(frame);
    } else {
      const interp = srcH > refH ? cv.INTER_AREA : cv.INTER_CUBIC;
      cv.resize(cropped, frame, new cv.Size(refW, refH), 0, 0, interp);
    }
  } finally {
    if (cropped !== src) cropped.delete();
  }

  const view: GameView = {
    srcW,
    srcH,
    cropX,
    shownW,
    refW,
    refH,
    toNormX: (refX: number) => (cropX + (refX / refW) * shownW) / srcW,
    toNormY: (refY: number) => refY / refH,
    pointerToRef: (p?: Point) => {
      if (!p) return undefined;
      if (p.x < cropX || p.x >= cropX + shownW || p.y < 0 || p.y >= srcH) {
        return undefined;
      }
      return {
        x: Math.round(((p.x - cropX) * refW) / shownW),
        y: Math.round((p.y * refH) / srcH),
      };
    },
  };
  return { frame, view };
}

// ---------------------------------------------------------------------------
// Anchor search
// ---------------------------------------------------------------------------

function anchor(
  cv: CV,
  gray: Mat,
  file: string,
  y: number,
  minScore: number,
  clip = 0,
  radius = 24,
): { x: number; y: number; score: number } | undefined {
  const src = matFromPng(cv, readPng(file));
  const ref = new cv.Mat();
  const scores = new cv.Mat();
  const top = Math.max(0, y - radius);
  const bandH = Math.min(gray.rows - top, src.rows + radius * 2);
  if (bandH < src.rows || gray.cols < (clip || src.cols)) {
    src.delete();
    ref.delete();
    scores.delete();
    return undefined;
  }
  const band = gray.roi(new cv.Rect(0, top, gray.cols, bandH));
  try {
    cv.cvtColor(src, ref, cv.COLOR_RGBA2GRAY);
    const piece = clip ? ref.roi(new cv.Rect(0, 0, clip, ref.rows)) : ref;
    try {
      cv.matchTemplate(band, piece, scores, cv.TM_CCOEFF_NORMED);
    } finally {
      if (clip) piece.delete();
    }
    const best = minMaxLoc(cv, scores);
    if (best.maxVal >= minScore) {
      return { x: best.maxLoc.x, y: best.maxLoc.y + top, score: best.maxVal };
    }
  } finally {
    band.delete();
    scores.delete();
    ref.delete();
    src.delete();
  }
  return undefined;
}

// ---------------------------------------------------------------------------
// ItemGround occupancy, hover detection, greyed-out Omen saturation
// ---------------------------------------------------------------------------

function isBlueGround(r: number, g: number, b: number): boolean {
  return b > r * 1.3 + 4 && b > g * 1.15 + 3;
}
function isRedGround(r: number, g: number, b: number): boolean {
  return r > b * 1.3 + 4 && r > g * 1.3 + 4;
}
function isGreenGround(r: number, g: number, b: number): boolean {
  return g > r * 1.3 + 4 && g > b * 1.3 + 4;
}

function innerCellBox(box: Box): Box {
  return {
    x: box.x + Math.floor(box.w * 0.09),
    y: box.y + Math.floor(box.h * 0.08),
    w: Math.max(4, Math.floor(box.w * 0.80)),
    h: Math.max(4, Math.floor(box.h * 0.80)),
  };
}

function isCellOccupied(frame: Mat, box: Box): boolean {
  const inner = clampRect(
    box.x + Math.floor(box.w * 0.09),
    box.y + Math.floor(box.h * 0.08),
    Math.max(4, Math.floor(box.w * 0.80)),
    Math.max(4, Math.floor(box.h * 0.80)),
    frame.cols,
    frame.rows,
  );
  if (!inner) return false;
  const rgba = frame.data;
  const cols = frame.cols;
  let blue = 0,
    red = 0,
    green = 0,
    bright = 0,
    total = 0;
  for (let y = inner.y; y < inner.y + inner.h; y += 2) {
    const rowOff = y * cols;
    for (let x = inner.x; x < inner.x + inner.w; x += 2) {
      const o = (rowOff + x) * 4;
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];
      if (isBlueGround(r, g, b)) blue++;
      if (isRedGround(r, g, b)) red++;
      if (isGreenGround(r, g, b)) green++;
      if (r > 65 || g > 65 || b > 65) bright++;
      total++;
    }
  }
  if (total === 0) return false;
  return (
    blue / total > 0.14 ||
    red / total > 0.14 ||
    green / total > 0.14 ||
    bright / total > 0.08
  );
}

function isCellUnderMouse(frame: Mat, box: Box): boolean {
  const inner = innerCellBox(box);
  const clamped = clampRect(
    inner.x,
    inner.y,
    inner.w,
    inner.h,
    frame.cols,
    frame.rows,
  );
  if (!clamped) return false;
  const rgba = frame.data;
  const cols = frame.cols;
  let green = 0,
    total = 0;
  for (let y = clamped.y; y < clamped.y + clamped.h; y += 2) {
    const rowOff = y * cols;
    for (let x = clamped.x; x < clamped.x + clamped.w; x += 2) {
      const o = (rowOff + x) * 4;
      if (isGreenGround(rgba[o], rgba[o + 1], rgba[o + 2])) green++;
      total++;
    }
  }
  return total > 0 && green / total > 0.14;
}

// 75th-percentile HSV saturation inside a 1x1 cell (OmenGroups.cs).
function isCellGrey(frame: Mat, box: Box): boolean {
  const s = box.w / 70.0;
  const inner = clampRect(
    box.x + Math.floor(12 * s),
    box.y + Math.floor(14 * s),
    Math.floor(38 * s),
    Math.floor(36 * s),
    frame.cols,
    frame.rows,
  );
  if (!inner) return false;
  const rgba = frame.data;
  const cols = frame.cols;
  const sats: number[] = [];
  for (let y = inner.y; y < inner.y + inner.h; y++) {
    const rowOff = y * cols;
    for (let x = inner.x; x < inner.x + inner.w; x++) {
      const o = (rowOff + x) * 4;
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      if (mx < 60) continue;
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      sats.push(Math.round(((mx - mn) * 255) / mx));
    }
  }
  if (sats.length <= 20) return false;
  sats.sort((a, b) => a - b);
  return sats[Math.floor(sats.length * 0.75)] < 80;
}

// ---------------------------------------------------------------------------
// 24x48 Gray + Sobel Edge + Chromaticity descriptor & fast scoring
// ---------------------------------------------------------------------------

type CellFeatures = {
  gray: Uint8Array;
  edge: Float32Array;
  color: Uint8Array;
};

function describeCell(cv: CV, frame: Mat, box: Box): CellFeatures {
  const clamped = clampRect(
    box.x,
    box.y,
    box.w,
    box.h,
    frame.cols,
    frame.rows,
  );
  if (!clamped) {
    return {
      gray: new Uint8Array(PIXELS),
      edge: new Float32Array(PIXELS),
      color: new Uint8Array(PIXELS * 3),
    };
  }
  const roi = frame.roi(
    new cv.Rect(clamped.x, clamped.y, clamped.w, clamped.h),
  );
  const resized = new cv.Mat();
  const grayMat = new cv.Mat();
  const gx = new cv.Mat();
  const gy = new cv.Mat();
  try {
    cv.resize(roi, resized, new cv.Size(W, H), 0, 0, cv.INTER_AREA);
    cv.cvtColor(resized, grayMat, cv.COLOR_RGBA2GRAY);
    cv.Sobel(grayMat, gx, cv.CV_32F, 1, 0, 3);
    cv.Sobel(grayMat, gy, cv.CV_32F, 0, 1, 3);

    const gray = new Uint8Array(PIXELS);
    gray.set(grayMat.data);
    const edge = new Float32Array(PIXELS);
    const gxData = gx.data32F;
    const gyData = gy.data32F;
    for (let i = 0; i < PIXELS; i++) {
      edge[i] = Math.abs(gxData[i]) + Math.abs(gyData[i]);
    }
    const color = new Uint8Array(PIXELS * 3);
    const rData = resized.data;
    for (let i = 0; i < PIXELS; i++) {
      const o = i * 4;
      const r = rData[o];
      const g = rData[o + 1];
      const b = rData[o + 2];
      const sum = r + g + b;
      if (sum >= DARK_SUM) {
        color[i * 3] = Math.round((r / sum) * 255);
        color[i * 3 + 1] = Math.round((g / sum) * 255);
        color[i * 3 + 2] = Math.round((b / sum) * 255);
      }
    }
    return { gray, edge, color };
  } finally {
    gy.delete();
    gx.delete();
    grayMat.delete();
    resized.delete();
    roi.delete();
  }
}

function scoreBlob(blob: CompiledBlob, obs: CellFeatures): number {
  const sumW = blob.sumW;
  if (sumW < 8) return -1;

  const idx = blob.activeIdx;
  const w = blob.activeW;
  const cG = blob.centeredG;
  const cE = blob.centeredE;
  const obsG = obs.gray;
  const obsE = obs.edge;
  const len = idx.length;

  let sg = 0,
    sgg = 0,
    dotG = 0;
  let se = 0,
    see = 0,
    dotE = 0;

  for (let k = 0; k < len; k++) {
    const p = idx[k];
    const wk = w[k];
    const ga = obsG[p];
    const ea = obsE[p];
    sg += wk * ga;
    sgg += wk * ga * ga;
    dotG += cG[k] * ga;
    se += wk * ea;
    see += wk * ea * ea;
    dotE += cE[k] * ea;
  }

  const invW = 1 / sumW;
  const varObsG = sgg - sg * sg * invW;
  const varObsE = see - se * se * invW;
  const corrG =
    (dotG * blob.invNormG) / Math.sqrt(varObsG > 1 ? varObsG : 1);
  const corrE =
    (dotE * blob.invNormE) / Math.sqrt(varObsE > 1 ? varObsE : 1);

  // Chromaticity tie-break penalty (zeroed automatically when observed cell is greyed out).
  const cIdx = blob.colorIdx;
  const cLen = cIdx.length;
  let penalty = 0;
  if (cLen > COLOR_PENALTY_MIN_PX) {
    const obsC = obs.color;
    const tR = blob.colorR;
    const tG = blob.colorG;
    const tB = blob.colorB;
    let dist = 0,
      sat = 0,
      cn = 0;
    for (let k = 0; k < cLen; k++) {
      const p3 = cIdx[k] * 3;
      const or = obsC[p3];
      const og = obsC[p3 + 1];
      const ob = obsC[p3 + 2];
      if (or + og + ob < 128) continue;
      const mx = or > og ? (or > ob ? or : ob) : og > ob ? og : ob;
      const mn = or < og ? (or < ob ? or : ob) : og < ob ? og : ob;
      sat += mx - mn;
      dist +=
        Math.abs(or - tR[k]) + Math.abs(og - tG[k]) + Math.abs(ob - tB[k]);
      cn++;
    }
    if (cn > COLOR_PENALTY_MIN_PX && sat / (cn * 255) > COLOR_PENALTY_SAT) {
      penalty = (COLOR_PENALTY_WEIGHT * dist) / (cn * 255);
    }
  }

  return GRAY_WEIGHT * corrG + EDGE_WEIGHT * corrE - penalty;
}

// ---------------------------------------------------------------------------
// RarityCorners: exact masked grayscale NCC at top-left & bottom-right corners
// ---------------------------------------------------------------------------

function cornerMatchAt(
  gray: Mat,
  x: number,
  y: number,
  piece: CornerPiece,
  search = 3,
): { score: number; x: number; y: number } {
  const area = clampRect(
    x - search,
    y - search,
    piece.w + 2 * search,
    piece.h + 2 * search,
    gray.cols,
    gray.rows,
  );
  if (!area || area.w < piece.w || area.h < piece.h) {
    return { score: 0, x, y };
  }
  const data = gray.data;
  const cols = gray.cols;
  const pts = piece.points;
  const n = pts.length;
  let best = 0;
  let bestX = x;
  let bestY = y;
  for (let dy = 0; dy <= area.h - piece.h; dy++) {
    const oy = area.y + dy;
    for (let dx = 0; dx <= area.w - piece.w; dx++) {
      const ox = area.x + dx;
      let sum = 0,
        sq = 0,
        dot = 0;
      for (let i = 0; i < n; i++) {
        const p = pts[i];
        const v = data[(oy + p.y) * cols + ox + p.x];
        sum += v;
        sq += v * v;
        dot += v * p.v;
      }
      const spread = sq - (sum * sum) / n;
      if (spread > 1e-6) {
        const s = dot / (Math.sqrt(spread) * piece.length);
        if (s > best) {
          best = s;
          bestX = ox;
          bestY = oy;
        }
      }
    }
  }
  return { score: best, x: bestX, y: bestY };
}

function cornerScoreAt(
  gray: Mat,
  x: number,
  y: number,
  piece: CornerPiece,
  search = 3,
): number {
  return cornerMatchAt(gray, x, y, piece, search).score;
}

function topLeftCornerScore(gray: Mat, box: Box, ref: References, search = 3): number {
  return cornerScoreAt(
    gray,
    box.x + ref.topLeftCorner.inX,
    box.y + ref.topLeftCorner.inY,
    ref.topLeftCorner,
    search,
  );
}

function bottomRightCornerScore(
  gray: Mat,
  box: Box,
  ref: References,
  search = 3,
): number {
  const p = ref.bottomRightCorner;
  return cornerScoreAt(
    gray,
    box.x + box.w - p.wholeW + p.inX,
    box.y + box.h - p.wholeH + p.inY,
    p,
    search,
  );
}

function hasRarityCorner(gray: Mat, box: Box, ref: References): boolean {
  return (
    topLeftCornerScore(gray, box, ref) >= 0.66 ||
    bottomRightCornerScore(gray, box, ref) >= 0.66
  );
}

// ---------------------------------------------------------------------------
// Stack count reader (neutral bright + dark outline + baseline/gap guard)
// ---------------------------------------------------------------------------

function matchDigitBlob(blob: Mask, digits: DigitTemplate[]): { d: number; score: number; lead: number } {
  const bh = blob.length;
  const bw = blob[0].length;
  // Build 10x16 zero-mean Float32 vector for NCC alongside IoU.
  const vec = new Float32Array(160);
  let sum = 0;
  for (let y = 0; y < 16; y++) {
    const sy = Math.floor(((y + 0.5) * bh) / 16);
    for (let x = 0; x < 10; x++) {
      const sx = Math.floor(((x + 0.5) * bw) / 10);
      const v = blob[sy][sx] ? 1 : 0;
      vec[y * 10 + x] = v;
      sum += v;
    }
  }
  const mean = sum / 160;
  let normSq = 0;
  for (let i = 0; i < 160; i++) {
    vec[i] -= mean;
    normSq += vec[i] * vec[i];
  }
  const norm = Math.sqrt(Math.max(1e-6, normSq));

  let bestD = -1;
  let bestScore = -1;
  let secondScore = -1;
  for (const tpl of digits) {
    let dot = 0;
    let good = 0;
    let total = 0;
    for (let y = 0; y < 16; y++) {
      const syA = Math.floor(((y + 0.5) * bh) / 16);
      const syB = Math.floor(((y + 0.5) * tpl.height) / 16);
      for (let x = 0; x < 10; x++) {
        const i = y * 10 + x;
        dot += vec[i] * tpl.gray[i];
        const p = blob[syA][Math.floor(((x + 0.5) * bw) / 10)];
        const q = tpl.mask[syB][Math.floor(((x + 0.5) * tpl.width) / 10)];
        if (p || q) total++;
        if (p && q) good++;
      }
    }
    const ncc = dot / (norm * tpl.norm);
    const iou = total > 0 ? good / total : 0;
    const score = 0.55 * iou + 0.45 * Math.max(0, ncc);
    if (score > bestScore) {
      secondScore = bestScore;
      bestScore = score;
      bestD = tpl.digit;
    } else if (score > secondScore) {
      secondScore = score;
    }
  }
  return { d: bestD, score: bestScore, lead: bestScore - secondScore };
}

function readStackPass(
  frame: Mat,
  box: Box,
  digits: DigitTemplate[],
  minBright: number,
  maxTint: number,
  requireOutline: boolean,
): { count: number; foundDigits: number; failed: boolean } {
  const cols = frame.cols;
  const rows = frame.rows;
  const rgba = frame.data;
  const rx = Math.round(box.x) + 2;
  const ry = Math.round(box.y) + 2;
  const rw = Math.min(46, Math.max(24, Math.round(box.w * 0.66)));
  const rh = Math.min(25, Math.max(18, Math.round(box.h * 0.36)));
  if (rx < 0 || ry < 0 || rx + rw >= cols || ry + rh >= rows) {
    return { count: 1, foundDigits: 0, failed: false };
  }

  const isDark = (px: number, py: number) => {
    if (px < 0 || py < 0 || px >= cols || py >= rows) return false;
    const o = (py * cols + px) * 4;
    return rgba[o] <= 75 && rgba[o + 1] <= 75 && rgba[o + 2] <= 75;
  };

  const mask: Mask = Array.from({ length: rh }, (_, j) =>
    Array.from({ length: rw }, (_, k) => {
      const px = rx + k;
      const py = ry + j;
      const o = (py * cols + px) * 4;
      const r = rgba[o];
      const g = rgba[o + 1];
      const b = rgba[o + 2];
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      if (mn < minBright || mx - mn > maxTint) return false;
      if (!requireOutline) return true;
      // Real PoE 2 stack digits carry a dark outline within 2 px around the white strokes.
      for (let dy = -2; dy <= 2; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (dx === 0 && dy === 0) continue;
          if (isDark(px + dx, py + dy)) return true;
        }
      }
      return false;
    }),
  );

  // Segment candidate column runs from left to right.
  let value = "";
  let firstTop = -1;
  let firstBottom = -1;
  let lastEnd = -1;
  let failed = false;

  for (let i = 0; i < rw; ) {
    if (!mask.some((row) => row[i])) {
      i++;
      continue;
    }
    const start = i;
    while (i < rw && mask.some((row) => row[i])) i++;
    const end = i;
    const width = end - start;

    // First digit must begin near the top-left corner; consecutive digits sit within <= 5px gap.
    if (!value && start > 11) break;
    if (value && start - lastEnd > 5) break;

    // Vertical bounds of this column run.
    let top = rh,
      bottom = -1;
    for (let y = 0; y < rh; y++) {
      for (let x = start; x < end; x++) {
        if (mask[y][x]) {
          if (y < top) top = y;
          if (y > bottom) bottom = y;
        }
      }
    }
    const height = bottom - top + 1;
    if (height < 8 || width < 2) continue;

    // Once the first digit is anchored, reject stray bright artwork blobs far below the baseline.
    if (value && (top > firstTop + 4 || bottom < firstBottom - 4 || height > (firstBottom - firstTop + 1) + 5)) {
      break;
    }
    // Reject overly wide connected blobs unless we split them (up to 2 touching digits).
    const slices: [number, number][] =
      width > 16 && width <= 30
        ? [
            [start, start + Math.floor(width / 2)],
            [start + Math.floor(width / 2), end],
          ]
        : [[start, end]];

    for (const [s0, s1] of slices) {
      if (s1 - s0 > 16) {
        if (!value) failed = true;
        break;
      }
      const sub = trimMask(mask.map((row) => row.slice(s0, s1)));
      if (sub.length < 8 || sub[0].length < 2) continue;
      const m = matchDigitBlob(sub, digits);
      if (m.score < 0.46 || m.lead < 0.025) {
        if (!value) {
          failed = true;
        } else {
          // Artwork touched just after valid digit(s): stop cleanly, keep valid digits read so far.
          return { count: Number(value), foundDigits: value.length, failed: false };
        }
        break;
      }
      if (!value) {
        firstTop = top;
        firstBottom = bottom;
      }
      value += String(m.d);
      lastEnd = s1;
    }
    if (failed) break;
  }

  return {
    count: value ? Number(value) : 1,
    foundDigits: value.length,
    failed,
  };
}

function readStackCount(
  frame: Mat,
  box: Box,
  digits: DigitTemplate[],
): { count: number; uncertainCount: boolean } {
  // Pass 1: bright neutral white digits with dark outline (standard PoE 2 items & Ritual).
  const p1 = readStackPass(frame, box, digits, 165, 52, true);
  if (p1.foundDigits > 0 && !p1.failed) {
    return { count: p1.count, uncertainCount: false };
  }
  // Pass 2: dimmed/greyed-out unaffordable items (lower digit brightness, tighter neutrality).
  if (isCellGrey(frame, box)) {
    const p2 = readStackPass(frame, box, digits, 110, 36, true);
    if (p2.foundDigits > 0 && !p2.failed) {
      return { count: p2.count, uncertainCount: false };
    }
  }
  // Pass 3: relaxed fallback without strict outline (handles high-contrast synthetic scenes).
  if (p1.failed) {
    const p3 = readStackPass(frame, box, digits, 174, 45, false);
    if (p3.foundDigits > 0 && !p3.failed) {
      return { count: p3.count, uncertainCount: false };
    }
  }
  // Never return count = 0 and wipe out the price of a recognized item!
  return { count: 1, uncertainCount: p1.failed };
}

// ---------------------------------------------------------------------------
// Tiered currency Roman numeral detector ("II" = Greater, "III" = Perfect, none = base)
// ---------------------------------------------------------------------------

function detectTierMark(
  frame: Mat,
  box: Box,
): 1 | 2 | 3 | "ambiguous" {
  const cols = frame.cols;
  const rows = frame.rows;
  const rgba = frame.data;

  // Check for golden Ritual defer medallion occupying bottom-right corner.
  const med = clampRect(
    box.x + Math.floor(box.w * 0.66),
    box.y + Math.floor(box.h * 0.66),
    Math.ceil(box.w * 0.30),
    Math.ceil(box.h * 0.30),
    cols,
    rows,
  );
  if (med) {
    let gold = 0;
    const total = med.w * med.h;
    for (let y = med.y; y < med.y + med.h; y++) {
      const ro = y * cols;
      for (let x = med.x; x < med.x + med.w; x++) {
        const o = (ro + x) * 4;
        const r = rgba[o],
          g = rgba[o + 1],
          b = rgba[o + 2];
        if (r > 130 && g > 95 && r > b * 1.6 + 20 && g > b * 1.3 + 10) gold++;
      }
    }
    if (total > 0 && gold / total > 0.22) return "ambiguous";
  }

  const area = clampRect(
    box.x + Math.floor(box.w * 0.42),
    box.y + Math.floor(box.h * 0.48),
    Math.ceil(box.w * 0.54),
    Math.ceil(box.h * 0.44),
    cols,
    rows,
  );
  if (!area || area.w < 12 || area.h < 12) return "ambiguous";

  const grey = isCellGrey(frame, box);
  const minBright = grey ? 110 : 165;
  const maxTint = grey ? 35 : 48;

  const isDark = (px: number, py: number) => {
    if (px < 0 || py < 0 || px >= cols || py >= rows) return false;
    const o = (py * cols + px) * 4;
    return rgba[o] <= 70 && rgba[o + 1] <= 70 && rgba[o + 2] <= 70;
  };

  // Build neutral-white-with-dark-outline mask in the bottom-right corner.
  const mask = new Uint8Array(area.w * area.h);
  for (let y = 0; y < area.h; y++) {
    const py = area.y + y;
    const ro = py * cols;
    for (let x = 0; x < area.w; x++) {
      const px = area.x + x;
      const o = (ro + px) * 4;
      const r = rgba[o],
        g = rgba[o + 1],
        b = rgba[o + 2];
      const mn = r < g ? (r < b ? r : b) : g < b ? g : b;
      const mx = r > g ? (r > b ? r : b) : g > b ? g : b;
      if (mn < minBright || mx - mn > maxTint) continue;
      let outlined = false;
      for (let dy = -2; dy <= 2 && !outlined; dy++) {
        for (let dx = -2; dx <= 2; dx++) {
          if (isDark(px + dx, py + dy)) {
            outlined = true;
            break;
          }
        }
      }
      if (outlined) mask[y * area.w + x] = 1;
    }
  }

  // Segment column runs representing vertical Roman numeral strokes "I".
  const minBarH = Math.max(7, Math.round(box.h * 0.12));
  const maxBarH = Math.max(18, Math.round(box.h * 0.34));
  type Bar = { x0: number; x1: number; y0: number; y1: number; h: number };
  const bars: Bar[] = [];
  for (let x = 0; x < area.w; ) {
    let colCount = 0;
    for (let y = 0; y < area.h; y++) colCount += mask[y * area.w + x];
    if (colCount < minBarH - 1) {
      x++;
      continue;
    }
    const x0 = x;
    while (x < area.w) {
      let cc = 0;
      for (let y = 0; y < area.h; y++) cc += mask[y * area.w + x];
      if (cc < Math.max(4, minBarH - 3)) break;
      x++;
    }
    const x1 = x - 1;
    const bw = x1 - x0 + 1;
    if (bw > 6) continue;
    let y0 = area.h,
      y1 = -1,
      filled = 0;
    for (let y = 0; y < area.h; y++) {
      for (let xx = x0; xx <= x1; xx++) {
        if (mask[y * area.w + xx]) {
          if (y < y0) y0 = y;
          if (y > y1) y1 = y;
          filled++;
        }
      }
    }
    const bh = y1 - y0 + 1;
    const density = filled / Math.max(1, bw * bh);
    if (bh >= minBarH && bh <= maxBarH && bh >= bw * 1.6 && density >= 0.65) {
      bars.push({ x0, x1, y0, y1, h: bh });
    }
  }

  if (bars.length === 0) return 1;

  // Find the rightmost aligned group of bars (sharing top/bottom within +-3px and gap 1..8px).
  let bestGroup: Bar[] = [];
  for (let i = 0; i < bars.length; i++) {
    const group: Bar[] = [bars[i]];
    for (let j = i + 1; j < bars.length; j++) {
      const prev = group[group.length - 1];
      const cur = bars[j];
      const gap = cur.x0 - prev.x1 - 1;
      if (
        gap >= 1 &&
        gap <= 8 &&
        Math.abs(cur.y0 - prev.y0) <= 3 &&
        Math.abs(cur.y1 - prev.y1) <= 3
      ) {
        group.push(cur);
      }
    }
    if (group.length > bestGroup.length) bestGroup = group;
  }

  if (bestGroup.length === 3) return 3;
  if (bestGroup.length === 2) return 2;
  // Single ambiguous vertical stroke in bottom-right: don't guess!
  return "ambiguous";
}

// ---------------------------------------------------------------------------
// Beam-search global grid region partitioner (RegionPartitioner.cs)
// ---------------------------------------------------------------------------

type RegionCandidate = {
  x: number;
  y: number;
  w: number;
  h: number;
  score: number;
  index: number;
};

type Trace = { index: number; prev: Trace | null };
type BeamState = { covered: bigint; score: number; trace: Trace | null };

function selectPartition(
  candidates: RegionCandidate[],
  width: number,
  height: number,
): number[] {
  const total = width * height;
  const groups = new Map<number, RegionCandidate[]>();
  for (const c of candidates) {
    const key = c.y * width + c.x;
    let list = groups.get(key);
    if (!list) {
      list = [];
      groups.set(key, list);
    }
    list.push(c);
  }

  let states: BeamState[] = [{ covered: 0n, score: 0, trace: null }];
  for (let idx = 0; idx < total; idx++) {
    const bit = 1n << BigInt(idx);
    const options = groups.get(idx);
    const next = new Map<bigint, BeamState>();
    const add = (st: BeamState) => {
      const old = next.get(st.covered);
      if (!old || st.score > old.score) next.set(st.covered, st);
    };
    for (const st of states) {
      if ((st.covered & bit) !== 0n || !options) {
        add(st);
        continue;
      }
      // Also allow leaving this cell uncovered if no good option fits without breaking a better neighbor.
      add(st);
      for (const p of options) {
        let mask = 0n;
        for (let yy = p.y; yy < p.y + p.h; yy++) {
          for (let xx = p.x; xx < p.x + p.w; xx++) {
            mask |= 1n << BigInt(yy * width + xx);
          }
        }
        if ((mask & st.covered) !== 0n) continue;
        const ev = Math.max(0.01, p.score);
        const covered = st.covered | mask;
        const score = st.score + p.w * p.h * ev * ev;
        const existing = next.get(covered);
        if (!existing || score > existing.score) {
          next.set(covered, {
            covered,
            score,
            trace: { index: p.index, prev: st.trace },
          });
        }
      }
    }
    // Merge states with identical future frontier (covered bits > idx).
    const pastMask = (1n << BigInt(idx + 1)) - 1n;
    const frontier = new Map<bigint, BeamState>();
    for (const st of next.values()) {
      const f = st.covered & ~pastMask;
      const old = frontier.get(f);
      if (!old || st.score > old.score) frontier.set(f, st);
    }
    states = [...frontier.values()]
      .sort((a, b) => b.score - a.score)
      .slice(0, 96);
  }

  let best: BeamState | undefined;
  for (const st of states) {
    if (!best || st.score > best.score) best = st;
  }
  const indices: number[] = [];
  for (let t = best?.trace ?? null; t; t = t.prev) indices.push(t.index);
  indices.reverse();
  return indices;
}

// ---------------------------------------------------------------------------
// Core grid recognition engine (Ritual, War Spoils, Vendors)
// ---------------------------------------------------------------------------

type ScoredCandidate = {
  sample: Sample;
  score: number;
};

type GridProposal = {
  col: number;
  row: number;
  w: number;
  h: number;
  box: Box;
  candidates: ScoredCandidate[];
  score: number;
  margin: number;
  lead: number;
};

function cellBox(
  left: number,
  top: number,
  col: number,
  row: number,
  w: number,
  h: number,
  step: number,
): Box {
  const x0 = Math.round(left + col * step);
  const y0 = Math.round(top + row * step);
  const x1 = Math.round(left + (col + w) * step);
  const y1 = Math.round(top + (row + h) * step);
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

function scoreTemplates(
  templates: Sample[],
  obs: CellFeatures,
  uniqueOnly: boolean,
  scoreScratch: Float32Array,
): ScoredCandidate[] {
  scoreScratch.fill(-2);
  const bestById = new Map<string, ScoredCandidate>();
  const learnedById = new Map<string, number>();

  for (let i = 0; i < templates.length; i++) {
    const t = templates[i];
    if (uniqueOnly && !t.unique) continue;
    const bi = t.blob.index;
    let s = scoreScratch[bi];
    if (s < -1.5) {
      s = scoreBlob(t.blob, obs);
      scoreScratch[bi] = s;
    }
    if (s <= 0) continue;
    if (t.trained) {
      const prev = learnedById.get(t.id) ?? -1;
      if (s > prev) learnedById.set(t.id, s);
    }
  }

  // Gate learned prototypes (Recognizer.cs): require >= 0.82 and lead >= 0.04 over second learned item.
  const learnedSorted = [...learnedById.values()].sort((a, b) => b - a);
  const learnedReliable =
    learnedSorted.length > 0 &&
    learnedSorted[0] >= LEARNED_MIN_SCORE &&
    (learnedSorted.length === 1 ||
      learnedSorted[0] - learnedSorted[1] >= LEARNED_MIN_LEAD);

  for (let i = 0; i < templates.length; i++) {
    const t = templates[i];
    if (uniqueOnly && !t.unique) continue;
    if (t.trained && !learnedReliable) continue;
    const s = scoreScratch[t.blob.index];
    if (s <= 0) continue;
    if (t.trained && s < LEARNED_MIN_SCORE) continue;
    const prev = bestById.get(t.id);
    if (!prev || s > prev.score) bestById.set(t.id, { sample: t, score: s });
  }

  return [...bestById.values()].sort((a, b) => b.score - a.score).slice(0, 6);
}

type GridScanResult = {
  hits: Hit[];
  occluded: number;
};

type GridScanOpts = {
  uniqueOnly?: boolean;
  step?: number;
  occluders?: Occluder[];
  pointer?: Point;
  view?: GameView;
  lockedUniques?: Set<string>; // "col,row,w,h" confirmed by both top-left and bottom-right rarity corners
};

async function scanGridInternal(
  cv: CV,
  frame: Mat,
  gray: Mat,
  ref: References,
  left: number,
  top: number,
  cols: number,
  rows: number,
  opts: GridScanOpts = {},
): Promise<GridScanResult> {
  const step = opts.step ?? cell;
  const uniqueOnly = opts.uniqueOnly ?? false;
  if (
    left < -2 ||
    top < -2 ||
    left + step * cols > frame.cols + 2 ||
    top + step * rows > frame.rows + 2
  ) {
    return { hits: [], occluded: 0 };
  }

  const occupied = new Uint8Array(cols * rows);
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      const box = cellBox(left, top, c, r, 1, 1, step);
      if (
        box.x >= 0 &&
        box.y >= 0 &&
        box.x + box.w <= frame.cols &&
        box.y + box.h <= frame.rows &&
        isCellOccupied(frame, box)
      ) {
        occupied[r * cols + c] = 1;
      }
    }
  }

  const allOccupied = (c: number, r: number, w: number, h: number) => {
    for (let dy = 0; dy < h; dy++) {
      for (let dx = 0; dx < w; dx++) {
        if (!occupied[(r + dy) * cols + (c + dx)]) return false;
      }
    }
    return true;
  };

  // Detect unique footprints inside this grid when both top-left and bottom-right rarity corners align.
  const lockedUniques = new Set<string>(opts.lockedUniques);
  if (!uniqueOnly) {
    const hasTL = new Uint8Array(cols * rows);
    const hasBR = new Uint8Array(cols * rows);
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (!occupied[r * cols + c]) continue;
        const b = cellBox(left, top, c, r, 1, 1, step);
        if (topLeftCornerScore(gray, b, ref) >= 0.66) hasTL[r * cols + c] = 1;
        if (bottomRightCornerScore(gray, b, ref) >= 0.66) hasBR[r * cols + c] = 1;
      }
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (!hasTL[r * cols + c]) continue;
        for (let h = 1; h <= 4 && r + h <= rows; h++) {
          for (let w = 1; w <= 2 && c + w <= cols; w++) {
            if (
              hasBR[(r + h - 1) * cols + (c + w - 1)] &&
              allOccupied(c, r, w, h)
            ) {
              lockedUniques.add(`${c},${r},${w},${h}`);
            }
          }
        }
      }
    }
  }

  const scoreScratch = new Float32Array(ref.blobCount);
  const proposals: GridProposal[] = [];
  for (let r = 0; r < rows; r++) {
    for (let c = 0; c < cols; c++) {
      if (!occupied[r * cols + c]) continue;
      for (const templates of ref.groups.values()) {
        const w = templates[0].w;
        const h = templates[0].h;
        if (c + w > cols || r + h > rows || !allOccupied(c, r, w, h)) continue;
        const box = cellBox(left, top, c, r, w, h, step);
        const obs = describeCell(cv, frame, box);
        const isLockedUnique = lockedUniques.has(`${c},${r},${w},${h}`);
        const candidates = scoreTemplates(
          templates,
          obs,
          uniqueOnly || isLockedUnique,
          scoreScratch,
        );
        if (!candidates.length) continue;

        const best = candidates[0];
        const nextDiffImg = candidates.find(
          (cand) => cand.sample.img !== best.sample.img,
        );
        const lead = best.score - (nextDiffImg?.score ?? 0);
        const margin =
          candidates.length > 1 ? best.score - candidates[1].score : 1;

        const ok =
          w * h === 1
            ? best.score >= MIN_SCORE && lead >= MIN_MARGIN
            : isLockedUnique
              ? best.score >= MIN_SCORE && lead >= MIN_MARGIN
              : best.score >= MIN_MULTI_SCORE && lead >= MIN_MULTI_MARGIN;
        if (!ok) continue;

        proposals.push({
          col: c,
          row: r,
          w,
          h,
          box,
          candidates,
          score: best.score + (isLockedUnique ? 0.08 : 0),
          margin,
          lead,
        });
      }
    }
  }

  const chosenIndices = selectPartition(
    proposals.map((p, index) => ({
      x: p.col,
      y: p.row,
      w: p.w,
      h: p.h,
      score: p.score,
      index,
    })),
    cols,
    rows,
  );
  const chosen = chosenIndices.map((i) => proposals[i]);

  // Adjust detected tooltip bottom edge to the top of the hovered item when mouse pointer is known.
  let occluders = opts.occluders ?? [];
  const pointer = opts.pointer;
  if (pointer && occluders.length) {
    const pCol = Math.floor((pointer.x - left) / step);
    const pRow = Math.floor((pointer.y - top) / step);
    if (pCol >= 0 && pCol < cols && pRow >= 0 && pRow < rows) {
      let hoveredTop: number | undefined;
      if (isCellUnderMouse(frame, cellBox(left, top, pCol, pRow, 1, 1, step))) {
        let rr = pRow;
        while (
          rr > 0 &&
          isCellUnderMouse(frame, cellBox(left, top, pCol, rr - 1, 1, 1, step))
        ) {
          rr--;
        }
        hoveredTop = cellBox(left, top, pCol, rr, 1, 1, step).y;
      } else {
        const under = chosen.find((p) => holds(p.box, pointer.x, pointer.y));
        if (under) hoveredTop = under.box.y;
      }
      if (hoveredTop !== undefined) {
        occluders = occluders.map((o) =>
          o.kind.startsWith("tooltip-") &&
          o.bounds.x <= pointer.x &&
          pointer.x <= o.bounds.x + o.bounds.w &&
          o.bounds.y < hoveredTop!
            ? {
                ...o,
                bounds: { ...o.bounds, h: hoveredTop! - o.bounds.y },
              }
            : o,
        );
      }
    }
  }

  const tooltips = occluders
    .filter((o) => o.kind.startsWith("tooltip-"))
    .sort((a, b) => a.bounds.x - b.bounds.x);

  const toNormX = opts.view
    ? opts.view.toNormX
    : (rx: number) => rx / frame.cols;
  const toNormY = opts.view
    ? opts.view.toNormY
    : (ry: number) => ry / frame.rows;

  const hits: Hit[] = [];
  let occludedCount = 0;

  for (const p of chosen) {
    const best = p.candidates[0].sample;
    const isHovered = pointer ? holds(p.box, pointer.x, pointer.y) : false;

    // Exclude items occluded by popups/tooltips/dialogs/hints (except a tooltip belonging to the hovered item itself).
    const hidden = occluders.some((o) => {
      if (isHovered && o.kind === "hint") return false;
      return overlaps(o.bounds, p.box, 10);
    });
    if (hidden) {
      occludedCount++;
      continue;
    }

    // RarityCorners unmasking: a 1x1 currency match inside a unique corner ornament is a false hit on a larger unique.
    if (p.w === 1 && p.h === 1 && !best.unique && hasRarityCorner(gray, p.box, ref)) {
      continue;
    }

    let resolvedName = best.name;
    let resolvedSample = best;
    let mark: "!" | undefined;

    // Case 1: Greyed-out Omen belonging to a color-only shape group (VoodooOmens1..4).
    if (p.w === 1 && p.h === 1 && best.omenGroup && isCellGrey(frame, p.box)) {
      const groupMembers = ref.omenGroups.get(best.omenGroup) ?? [];
      const fromTip =
        isHovered && tooltips.length
          ? await readTooltipTitle(
              cv,
              frame,
              tooltips[0],
              groupMembers.map((m) => m.name),
            )
          : undefined;
      if (fromTip) {
        resolvedName = fromTip;
        resolvedSample = ref.byName.get(fromTip) ?? best;
      } else {
        resolvedName = "";
        mark = "!";
      }
    }
    // Case 2: Tiered currency (Exalted / Chaos / Regal / Augmentation / Transmutation).
    else if (best.tierFamily) {
      const family = ref.tieredFamilies.get(best.tierFamily);
      const tier = detectTierMark(frame, p.box);
      if (tier === 1 && family?.tier1) {
        resolvedSample = family.tier1;
        resolvedName = family.tier1.name;
      } else if (tier === 2 && family?.tier2) {
        resolvedSample = family.tier2;
        resolvedName = family.tier2.name;
      } else if (tier === 3 && family?.tier3) {
        resolvedSample = family.tier3;
        resolvedName = family.tier3.name;
      } else {
        const candidates = [family?.tier1, family?.tier2, family?.tier3]
          .filter((s): s is Sample => !!s)
          .map((s) => s.name);
        const fromTip =
          isHovered && tooltips.length
            ? await readTooltipTitle(cv, frame, tooltips[0], candidates)
            : undefined;
        if (fromTip) {
          resolvedName = fromTip;
          resolvedSample = ref.byName.get(fromTip) ?? best;
        } else {
          resolvedName = "";
          mark = "!";
        }
      }
    }
    // Case 3: Other identical-image ties (e.g. Elysium/Requiem, Uncut Gems, Legacy items).
    else if (p.margin < MIN_MARGIN) {
      const tiedNames = p.candidates
        .filter((c) => p.candidates[0].score - c.score < MIN_MARGIN)
        .map((c) => c.sample.name);
      const fromTip =
        isHovered && tooltips.length
          ? await readTooltipTitle(cv, frame, tooltips[0], tiedNames)
          : undefined;
      if (fromTip) {
        resolvedName = fromTip;
        resolvedSample = ref.byName.get(fromTip) ?? best;
      } else {
        resolvedName = "";
        mark = "!";
      }
    }

    const badgeX = toNormX(p.box.x + p.box.w / 2);
    // Place badge centered near the bottom edge so stack counts (top-left) and center art stay visible.
    const badgeY = toNormY(p.box.y + p.box.h - Math.min(15, step * 0.22));

    if (mark) {
      hits.push({ name: "", count: 1, x: badgeX, y: badgeY, mark });
      continue;
    }

    const stack = resolvedSample.stack
      ? readStackCount(frame, p.box, ref.digits)
      : { count: 1, uncertainCount: false };

    hits.push({
      name: resolvedName,
      count: stack.count,
      x: badgeX,
      y: badgeY,
      ...(stack.uncertainCount ? { uncertainCount: true } : {}),
    });
  }

  hits.sort((a, b) => (Math.abs(a.y - b.y) > 0.02 ? a.y - b.y : a.x - b.x));
  return { hits, occluded: occludedCount };
}

// Public grid() export preserved for direct unit testing & backwards compatibility.
export function grid(
  cv: CV,
  frame: Mat,
  ref: References,
  left: number,
  top: number,
  cols: number,
  rows: number,
  unique = false,
  step = cell,
): Hit[] {
  const gray = new cv.Mat();
  try {
    cv.cvtColor(frame, gray, cv.COLOR_RGBA2GRAY);
    // Synchronous wrapper using the exact same non-OCR path when no tooltips are supplied.
    const occupied = new Uint8Array(cols * rows);
    if (
      left < -2 ||
      top < -2 ||
      left + step * cols > frame.cols + 2 ||
      top + step * rows > frame.rows + 2
    ) {
      return [];
    }
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        const b = cellBox(left, top, c, r, 1, 1, step);
        if (
          b.x >= 0 &&
          b.y >= 0 &&
          b.x + b.w <= frame.cols &&
          b.y + b.h <= frame.rows &&
          isCellOccupied(frame, b)
        ) {
          occupied[r * cols + c] = 1;
        }
      }
    }
    const allOcc = (c: number, r: number, w: number, h: number) => {
      for (let dy = 0; dy < h; dy++)
        for (let dx = 0; dx < w; dx++)
          if (!occupied[(r + dy) * cols + (c + dx)]) return false;
      return true;
    };
    const scoreScratch = new Float32Array(ref.blobCount);
    const proposals: GridProposal[] = [];
    for (let r = 0; r < rows; r++) {
      for (let c = 0; c < cols; c++) {
        if (!occupied[r * cols + c]) continue;
        for (const templates of ref.groups.values()) {
          const w = templates[0].w;
          const h = templates[0].h;
          if (c + w > cols || r + h > rows || !allOcc(c, r, w, h)) continue;
          const box = cellBox(left, top, c, r, w, h, step);
          const obs = describeCell(cv, frame, box);
          const candidates = scoreTemplates(templates, obs, unique, scoreScratch);
          if (!candidates.length) continue;
          const best = candidates[0];
          const nextDiffImg = candidates.find(
            (cand) => cand.sample.img !== best.sample.img,
          );
          const lead = best.score - (nextDiffImg?.score ?? 0);
          const margin =
            candidates.length > 1 ? best.score - candidates[1].score : 1;
          const ok =
            w * h === 1
              ? best.score >= MIN_SCORE && lead >= MIN_MARGIN
              : best.score >= MIN_MULTI_SCORE && lead >= MIN_MULTI_MARGIN;
          if (!ok) continue;
          proposals.push({
            col: c,
            row: r,
            w,
            h,
            box,
            candidates,
            score: best.score,
            margin,
            lead,
          });
        }
      }
    }
    const chosen = selectPartition(
      proposals.map((p, index) => ({
        x: p.col,
        y: p.row,
        w: p.w,
        h: p.h,
        score: p.score,
        index,
      })),
      cols,
      rows,
    ).map((i) => proposals[i]);

    const hits: Hit[] = [];
    for (const p of chosen) {
      const best = p.candidates[0].sample;
      if (p.w === 1 && p.h === 1 && !best.unique && hasRarityCorner(gray, p.box, ref)) {
        continue;
      }
      let name = best.name;
      let sample = best;
      let mark: "!" | undefined;
      if (p.w === 1 && p.h === 1 && best.omenGroup && isCellGrey(frame, p.box)) {
        name = "";
        mark = "!";
      } else if (best.tierFamily) {
        const tf = ref.tieredFamilies.get(best.tierFamily);
        const tier = detectTierMark(frame, p.box);
        if (tier === 1 && tf?.tier1) {
          sample = tf.tier1;
          name = tf.tier1.name;
        } else if (tier === 2 && tf?.tier2) {
          sample = tf.tier2;
          name = tf.tier2.name;
        } else if (tier === 3 && tf?.tier3) {
          sample = tf.tier3;
          name = tf.tier3.name;
        } else {
          name = "";
          mark = "!";
        }
      } else if (p.margin < MIN_MARGIN) {
        name = "";
        mark = "!";
      }
      const x = (p.box.x + p.box.w / 2) / frame.cols;
      const y = (p.box.y + p.box.h - Math.min(15, step * 0.22)) / frame.rows;
      if (mark) {
        hits.push({ name: "", count: 1, x, y, mark });
        continue;
      }
      const stack = sample.stack
        ? readStackCount(frame, p.box, ref.digits)
        : { count: 1, uncertainCount: false };
      hits.push({
        name,
        count: stack.count,
        x,
        y,
        ...(stack.uncertainCount ? { uncertainCount: true } : {}),
      });
    }
    return hits;
  } finally {
    gray.delete();
  }
}

// ---------------------------------------------------------------------------
// Fast grayscale RarityCorners search + Vendor / Nameless Seer scanning
// ---------------------------------------------------------------------------

function findCornerPeaks(
  cv: CV,
  gray: Mat,
  piece: CornerPiece,
  isBottomRight: boolean,
  maxX: number,
  minTipScore: number,
  minExactScore: number,
): { x: number; y: number; score: number }[] {
  const area = clampRect(0, 30, maxX, gray.rows - 60, gray.cols, gray.rows);
  if (!area || area.w < piece.w || area.h < piece.h) return [];

  // Match the dense 14x14 corner tip first (avoids transparent center being polluted by bright item art
  // like shields or 1x1 amulets), then verify each peak with exact full-piece masked NCC.
  const tipSize = Math.min(14, piece.w, piece.h);
  const tipOffX = isBottomRight ? piece.w - tipSize : 0;
  const tipOffY = isBottomRight ? piece.h - tipSize : 0;

  const roi = gray.roi(new cv.Rect(area.x, area.y, area.w, area.h));
  const fullTpl = new cv.Mat(piece.h, piece.w, cv.CV_8UC1);
  fullTpl.data.set(piece.templateData);
  const tipTpl = fullTpl.roi(new cv.Rect(tipOffX, tipOffY, tipSize, tipSize));
  const scores = new cv.Mat();
  const found: { x: number; y: number; score: number }[] = [];

  try {
    cv.matchTemplate(roi, tipTpl, scores, cv.TM_CCOEFF_NORMED);
    const data = scores.data32F;
    const sw = scores.cols;
    const sh = scores.rows;
    const tile = 16;
    const raw: { x: number; y: number; score: number }[] = [];

    // Single-pass tiled maximum scan: O(W*H) once instead of hundreds of minMaxLoc sweeps.
    for (let by = 0; by < sh; by += tile) {
      const yEnd = Math.min(sh, by + tile);
      for (let bx = 0; bx < sw; bx += tile) {
        const xEnd = Math.min(sw, bx + tile);
        let bestV = minTipScore;
        let bestX = -1;
        let bestY = -1;
        for (let y = by; y < yEnd; y++) {
          const ro = y * sw;
          for (let x = bx; x < xEnd; x++) {
            const v = data[ro + x];
            if (v >= bestV) {
              bestV = v;
              bestX = x;
              bestY = y;
            }
          }
        }
        if (bestX >= 0) raw.push({ x: bestX, y: bestY, score: bestV });
      }
    }

    raw.sort((a, b) => b.score - a.score);
    const kept: { x: number; y: number }[] = [];
    for (let i = 0; i < raw.length && kept.length < 320; i++) {
      const p = raw[i];
      if (
        kept.some(
          (k) => Math.abs(k.x - p.x) < 18 && Math.abs(k.y - p.y) < 18,
        )
      ) {
        continue;
      }
      kept.push(p);
      const gx = area.x + p.x - tipOffX;
      const gy = area.y + p.y - tipOffY;
      const exact = cornerMatchAt(gray, gx, gy, piece, 2);
      if (exact.score >= minExactScore) {
        found.push({ x: exact.x, y: exact.y, score: exact.score });
      }
    }
  } finally {
    scores.delete();
    tipTpl.delete();
    fullTpl.delete();
    roi.delete();
  }
  return found;
}

type UniqueRect = {
  x: number;
  y: number;
  w: number;
  h: number;
  box: Box;
  cornerScore: number;
  itemScore: number;
  name: string;
  mark?: "!";
};

function findUniqueBoxes(
  cv: CV,
  frame: Mat,
  gray: Mat,
  ref: References,
  maxX: number,
  occluders: Occluder[],
): UniqueRect[] {
  const tlRaw = findCornerPeaks(cv, gray, ref.topLeftCorner, false, maxX, 0.48, 0.64);
  if (!tlRaw.length) return [];
  const brRaw = findCornerPeaks(
    cv,
    gray,
    ref.bottomRightCorner,
    true,
    maxX,
    0.48,
    0.64,
  );
  if (!brRaw.length) return [];

  // Convert peak positions from inner-bounding-rect origin to full item cell corner coordinates.
  const tls = tlRaw.map((p) => ({
    x: p.x - ref.topLeftCorner.inX,
    y: p.y - ref.topLeftCorner.inY,
    score: p.score,
  }));
  const brs = brRaw.map((p) => ({
    x: p.x - ref.bottomRightCorner.inX + ref.bottomRightCorner.wholeW,
    y: p.y - ref.bottomRightCorner.inY + ref.bottomRightCorner.wholeH,
    score: p.score,
  }));

  const scoreScratch = new Float32Array(ref.blobCount);
  const candidates: UniqueRect[] = [];
  for (const tl of tls) {
    for (const br of brs) {
      const dx = br.x - tl.x;
      const dy = br.y - tl.y;
      if (dx < cell * 0.8 || dx > cell * 2.2 || dy < cell * 0.8 || dy > cell * 4.2) {
        continue;
      }
      const w = Math.round(dx / cell);
      const h = Math.round(dy / cell);
      if (w < 1 || w > 2 || h < 1 || h > 4) continue;
      if (Math.abs(dx - w * cell) > 7 || Math.abs(dy - h * cell) > 7) continue;

      const box: Box = {
        x: Math.max(0, Math.round(tl.x)),
        y: Math.max(0, Math.round(tl.y)),
        w: Math.round(w * cell),
        h: Math.round(h * cell),
      };
      if (box.x + box.w > frame.cols || box.y + box.h > frame.rows) continue;
      if (occluders.some((o) => overlaps(o.bounds, box, 12))) continue;

      const templates = ref.groups.get(`${w}x${h}`);
      if (!templates) continue;
      const obs = describeCell(cv, frame, box);
      const scored = scoreTemplates(templates, obs, true, scoreScratch);
      const best = scored[0];
      const nextDiffImg = best
        ? scored.find((c) => c.sample.img !== best.sample.img)
        : undefined;
      const lead = best ? best.score - (nextDiffImg?.score ?? 0) : 0;
      const margin =
        best && scored.length > 1 ? best.score - scored[1].score : 1;

      let name = "";
      let mark: "!" | undefined;
      if (best && best.score >= MIN_SCORE && lead >= MIN_MARGIN) {
        if (margin < MIN_MARGIN) mark = "!";
        else name = best.sample.name;
      }

      candidates.push({
        x: tl.x,
        y: tl.y,
        w,
        h,
        box,
        cornerScore: tl.score + br.score,
        itemScore: best?.score ?? 0,
        name,
        mark,
      });
    }
  }

  // Filter to grid-aligned boxes (consistent modulo cell with at least one other unique when multiple exist).
  const alignedMod = (delta: number) =>
    Math.abs(delta - Math.round(delta / cell) * cell) < 6;

  // Prefer recognized uniques & strong non-overlapping corner pairs.
  candidates.sort(
    (a, b) =>
      (b.name ? 1 : 0) - (a.name ? 1 : 0) ||
      b.itemScore * 1.4 + b.cornerScore - (a.itemScore * 1.4 + a.cornerScore),
  );

  const accepted: UniqueRect[] = [];
  for (const c of candidates) {
    if (accepted.some((a) => overlaps(a.box, c.box, 12))) continue;
    accepted.push(c);
  }

  // If multiple accepted boxes exist, keep the largest mutually grid-aligned cluster so stray background false hits drop out.
  let cluster = accepted;
  if (accepted.length >= 2) {
    let bestCluster: UniqueRect[] = [];
    for (const seed of accepted) {
      const group = accepted.filter(
        (g) =>
          alignedMod(g.x - seed.x) &&
          alignedMod(g.y - seed.y) &&
          Math.abs(g.x - seed.x) < cell * 12 &&
          Math.abs(g.y - seed.y) < cell * 11,
      );
      if (group.length > bestCluster.length) bestCluster = group;
    }
    cluster = bestCluster;
  }

  // Refine on the locked grid using exact masked corner NCC so 1x1 amulets/rings/jewels
  // (whose unmasked tip score can dip due to bright art inside the slot) are never missed.
  if (cluster.length >= 1) {
    const anchorBox = cluster[0];
    const phaseX = ((anchorBox.x % cell) + cell) % cell;
    const phaseY = ((anchorBox.y % cell) + cell) % cell;
    const minC = Math.max(
      0,
      Math.min(...cluster.map((u) => Math.round((u.x - phaseX) / cell))) - 4,
    );
    const maxC = Math.min(
      Math.floor((maxX - phaseX) / cell) - 1,
      Math.max(...cluster.map((u) => Math.round((u.x - phaseX) / cell) + u.w - 1)) + 4,
    );
    const minR = Math.max(
      0,
      Math.min(...cluster.map((u) => Math.round((u.y - phaseY) / cell))) - 4,
    );
    const maxR = Math.min(
      Math.floor((frame.rows - 40 - phaseY) / cell) - 1,
      Math.max(...cluster.map((u) => Math.round((u.y - phaseY) / cell) + u.h - 1)) + 4,
    );

    const gridCols = maxC - minC + 1;
    const gridRows = maxR - minR + 1;
    if (gridCols > 0 && gridRows > 0 && gridCols <= 16 && gridRows <= 14) {
      const originX = phaseX + minC * cell;
      const originY = phaseY + minR * cell;
      const tlMap = new Float32Array(gridCols * gridRows);
      const brMap = new Float32Array(gridCols * gridRows);

      for (let r = 0; r < gridRows; r++) {
        for (let c = 0; c < gridCols; c++) {
          const b = cellBox(originX, originY, c, r, 1, 1, cell);
          if (
            b.x < 0 ||
            b.y < 0 ||
            b.x + b.w > maxX ||
            b.y + b.h > frame.rows ||
            !isCellOccupied(frame, b)
          ) {
            continue;
          }
          if (cluster.some((u) => overlaps(u.box, b, 12))) continue;
          tlMap[r * gridCols + c] = topLeftCornerScore(gray, b, ref, 3);
          brMap[r * gridCols + c] = bottomRightCornerScore(gray, b, ref, 3);
        }
      }

      const extras: UniqueRect[] = [];
      for (let r = 0; r < gridRows; r++) {
        for (let c = 0; c < gridCols; c++) {
          const tlS = tlMap[r * gridCols + c];
          if (tlS < 0.64) continue;
          for (let h = 1; h <= 4 && r + h <= gridRows; h++) {
            for (let w = 1; w <= 2 && c + w <= gridCols; w++) {
              const brS = brMap[(r + h - 1) * gridCols + (c + w - 1)];
              if (brS < 0.64) continue;
              const box = cellBox(originX, originY, c, r, w, h, cell);
              if (
                cluster.some((u) => overlaps(u.box, box, 12)) ||
                occluders.some((o) => overlaps(o.bounds, box, 12))
              ) {
                continue;
              }
              const templates = ref.groups.get(`${w}x${h}`);
              if (!templates) continue;
              const obs = describeCell(cv, frame, box);
              const scored = scoreTemplates(templates, obs, true, scoreScratch);
              const best = scored[0];
              const nextDiffImg = best
                ? scored.find((cand) => cand.sample.img !== best.sample.img)
                : undefined;
              const lead = best ? best.score - (nextDiffImg?.score ?? 0) : 0;
              const margin =
                best && scored.length > 1 ? best.score - scored[1].score : 1;
              let name = "";
              let mark: "!" | undefined;
              if (best && best.score >= MIN_SCORE && lead >= MIN_MARGIN) {
                if (margin < MIN_MARGIN) mark = "!";
                else name = best.sample.name;
              }
              extras.push({
                x: box.x,
                y: box.y,
                w,
                h,
                box,
                cornerScore: tlS + brS,
                itemScore: best?.score ?? 0,
                name,
                mark,
              });
            }
          }
        }
      }
      extras.sort(
        (a, b) =>
          (b.name ? 1 : 0) - (a.name ? 1 : 0) ||
          b.itemScore * 1.4 + b.cornerScore - (a.itemScore * 1.4 + a.cornerScore),
      );
      for (const e of extras) {
        if (cluster.some((u) => overlaps(u.box, e.box, 12))) continue;
        cluster.push(e);
      }
    }
  }

  return cluster;
}

// Infer a PoE 2 vendor 70.18px grid on the left side when InventoryPanel is open on the right
// (handles Expedition vendors Tujen/Dannig/Rog/Gwennen, Gamble vendor, and regular NPC merchants).
function locateVendorGrid(
  frame: Mat,
  gray: Mat,
  limitX: number,
  seedUniques: UniqueRect[],
): { left: number; top: number; cols: number; rows: number } | undefined {
  const minY = 140;
  const maxY = Math.min(frame.rows - 80, 1220);
  const maxX = Math.min(limitX, frame.cols - 40);
  if (maxX < cell * 4 || maxY - minY < cell * 4) return undefined;

  const rgba = frame.data;
  const cols = frame.cols;
  // Build coarse 4px ItemGround presence map to find occupied vendor grid bounding box.
  const ds = 4;
  const gw = Math.floor(maxX / ds);
  const gh = Math.floor((maxY - minY) / ds);
  const gmap = new Uint8Array(gw * gh);
  let groundPixels = 0;
  for (let gy = 0; gy < gh; gy++) {
    const py = minY + gy * ds;
    const ro = py * cols;
    for (let gx = 0; gx < gw; gx++) {
      const o = (ro + gx * ds) * 4;
      const r = rgba[o],
        g = rgba[o + 1],
        b = rgba[o + 2];
      if (isBlueGround(r, g, b) || isRedGround(r, g, b) || isGreenGround(r, g, b)) {
        gmap[gy * gw + gx] = 1;
        groundPixels++;
      }
    }
  }
  if (groundPixels < 80 && seedUniques.length === 0) return undefined;

  // Estimate grid phase (phaseX, phaseY) in [0, cell).
  let phaseX: number;
  let phaseY: number;

  if (seedUniques.length > 0) {
    // Unique corners give exact sub-pixel grid origin immediately!
    phaseX = ((seedUniques[0].x % cell) + cell) % cell;
    phaseY = ((seedUniques[0].y % cell) + cell) % cell;
  } else {
    // Find exact lattice phase maximizing contrast between dark grid border lines and bright/blue cell interiors.
    const gData = gray.data;
    const colDark = new Float32Array(maxX);
    const rowDark = new Float32Array(maxY - minY);
    for (let y = minY; y < maxY; y += 2) {
      const ro = y * cols;
      let rSum = 0;
      for (let x = 20; x < maxX; x += 2) {
        const v = gData[ro + x];
        // Grid border lines in PoE 2 are very dark/subtle lines separating cells.
        const dark = v < 36 ? 1 : 0;
        colDark[x] += dark;
        rSum += dark;
      }
      rowDark[y - minY] = rSum;
    }

    // Also compute ItemGround projection onto x and y to prefer phases where ground sits inside cells.
    const colGround = new Float32Array(maxX);
    const rowGround = new Float32Array(maxY - minY);
    for (let gy = 0; gy < gh; gy++) {
      const py = gy * ds;
      for (let gx = 0; gx < gw; gx++) {
        if (!gmap[gy * gw + gx]) continue;
        colGround[gx * ds] += 1;
        rowGround[py] += 1;
      }
    }

    const bestPhase = (
      darkProj: Float32Array,
      groundProj: Float32Array,
      offset: number,
    ) => {
      let bestP = 0;
      let bestScore = -Infinity;
      for (let p = 0; p < Math.floor(cell); p++) {
        let score = 0;
        for (let line = p; line < darkProj.length; line += cell) {
          const i = Math.round(line);
          if (i >= 2 && i < darkProj.length - 2) {
            // Border should be dark and NOT have item ground crossing it; cell interior (+35px) should have ground.
            score += darkProj[i] * 1.5 - groundProj[i] * 4;
          }
          const mid = Math.round(line + cell * 0.5);
          if (mid < groundProj.length) score += groundProj[mid] * 2;
        }
        if (score > bestScore) {
          bestScore = score;
          bestP = p;
        }
      }
      return ((bestP + offset) % cell + cell) % cell;
    };

    phaseX = bestPhase(colDark, colGround, 0);
    phaseY = bestPhase(rowDark, rowGround, minY);
  }

  // Locate bounding occupied grid cells aligned to (phaseX, phaseY).
  const maxCols = Math.floor((maxX - phaseX) / cell);
  const maxRows = Math.floor((maxY - phaseY) / cell);
  let minC = maxCols,
    maxC = -1,
    minR = maxRows,
    maxR = -1;
  let occCount = 0;

  for (let r = 0; r < maxRows; r++) {
    const y = phaseY + r * cell;
    if (y < minY - 20 || y + cell > maxY + 20) continue;
    for (let c = 0; c < maxCols; c++) {
      const x = phaseX + c * cell;
      const box: Box = {
        x: Math.round(x),
        y: Math.round(y),
        w: Math.round(cell),
        h: Math.round(cell),
      };
      if (isCellOccupied(frame, box)) {
        if (c < minC) minC = c;
        if (c > maxC) maxC = c;
        if (r < minR) minR = r;
        if (r > maxR) maxR = r;
        occCount++;
      }
    }
  }
  for (const u of seedUniques) {
    const c = Math.round((u.x - phaseX) / cell);
    const r = Math.round((u.y - phaseY) / cell);
    if (c >= 0 && r >= 0) {
      minC = Math.min(minC, c);
      maxC = Math.max(maxC, c + u.w - 1);
      minR = Math.min(minR, r);
      maxR = Math.max(maxR, r + u.h - 1);
    }
  }

  if (occCount < 2 && seedUniques.length === 0) return undefined;
  const gCols = maxC - minC + 1;
  const gRows = maxR - minR + 1;
  if (gCols < 1 || gRows < 1 || gCols > 12 || gRows > 12) return undefined;

  return {
    left: phaseX + minC * cell,
    top: phaseY + minR * cell,
    cols: gCols,
    rows: gRows,
  };
}

async function scanVendor(
  cv: CV,
  frame: Mat,
  gray: Mat,
  dir: string,
  ref: References,
  view: GameView,
  pointer?: Point,
): Promise<ScanResult> {
  const inv = locateInventoryPanel(cv, gray, dir);
  const vendorLimitX = inv ? Math.max(0, inv.panel.x - 16) : frame.cols;
  const vendorArea: Box = { x: 0, y: 0, w: vendorLimitX, h: frame.rows };
  const occluders = detectGridOccluders(cv, gray, vendorArea, dir);

  const uniqueBoxes = findUniqueBoxes(
    cv,
    frame,
    gray,
    ref,
    vendorLimitX,
    occluders,
  );

  // If the right-side InventoryPanel is open, scan the full vendor grid (uniques + currency + omens + runes + fragments).
  if (inv) {
    const vendorGrid = locateVendorGrid(frame, gray, vendorLimitX, uniqueBoxes);
    if (vendorGrid) {
      const locked = new Set<string>();
      for (const u of uniqueBoxes) {
        const c = Math.round((u.x - vendorGrid.left) / cell);
        const r = Math.round((u.y - vendorGrid.top) / cell);
        if (
          c >= 0 &&
          r >= 0 &&
          c + u.w <= vendorGrid.cols &&
          r + u.h <= vendorGrid.rows
        ) {
          locked.add(`${c},${r},${u.w},${u.h}`);
        }
      }
      const res = await scanGridInternal(
        cv,
        frame,
        gray,
        ref,
        vendorGrid.left,
        vendorGrid.top,
        vendorGrid.cols,
        vendorGrid.rows,
        {
          uniqueOnly: false,
          step: cell,
          occluders,
          pointer,
          view,
          lockedUniques: locked,
        },
      );
      if (res.hits.length > 0) {
        const allUnique =
          uniqueBoxes.length >= 2 &&
          res.hits.every((h) => {
            const s = h.name ? ref.byName.get(h.name) : undefined;
            return !s || s.unique;
          });
        return {
          title: allUnique ? "Nameless Seer" : "Торговец",
          hits: res.hits,
          occluded: res.occluded,
        };
      }
    }
  }

  // Standalone Nameless Seer / Unique shop (without requiring right-side InventoryPanel):
  // require >= 2 grid-aligned unique boxes (or >= 1 when InventoryPanel confirmed a vendor screen).
  const minUniques = inv ? 1 : 2;
  if (uniqueBoxes.length < minUniques) return { title: "", hits: [] };

  const hits: Hit[] = [];
  for (const u of uniqueBoxes) {
    const x = view.toNormX(u.box.x + u.box.w / 2);
    const y = view.toNormY(u.box.y + u.box.h - Math.min(15, cell * 0.22));
    if (u.name) {
      hits.push({ name: u.name, count: 1, x, y });
    } else if (u.mark) {
      hits.push({ name: "", count: 1, x, y, mark: u.mark });
    } else {
      hits.push({ name: "", count: 0, x, y, mark: "?" });
    }
  }
  return { title: "Nameless Seer", hits };
}

async function scanStashAndInventory(
  cv: CV,
  frame: Mat,
  gray: Mat,
  dir: string,
  ref: References,
  view: GameView,
  pointer?: Point,
): Promise<ScanResult> {
  const inv = locateInventoryPanel(cv, gray, dir);
  const hits: Hit[] = [];
  let occluded = 0;

  const markZone = (
    list: Hit[],
    zone: "stash" | "inventory",
  ): Hit[] =>
    list.map((h) => ({
      ...h,
      zone,
      unique: h.name ? !!ref.byName.get(h.name)?.unique : false,
    }));

  // 1. Right-side 12x5 inventory grid inside InventoryPanel (when open).
  if (inv) {
    const invCols = 12;
    const invRows = 5;
    const invW = invCols * cell;
    const invH = invRows * cell;
    const invLeft = Math.max(
      0,
      Math.min(
        frame.cols - invW,
        inv.panel.x + Math.round((inv.panel.w - invW) / 2),
      ),
    );
    const invTop = Math.max(
      0,
      Math.min(
        frame.rows - invH - 8,
        inv.panel.y + Math.round(inv.panel.h * 0.54),
      ),
    );
    const invBounds = cellBox(invLeft, invTop, 0, 0, invCols, invRows, cell);
    const invOccluders = detectGridOccluders(cv, gray, invBounds, dir);
    const invRes = await scanGridInternal(
      cv,
      frame,
      gray,
      ref,
      invLeft,
      invTop,
      invCols,
      invRows,
      {
        uniqueOnly: false,
        step: cell,
        occluders: invOccluders,
        pointer,
        view,
      },
    );
    hits.push(...markZone(invRes.hits, "inventory"));
    occluded += invRes.occluded ?? 0;
  }

  // 2. Left-side stash tab grid (currency, omens, fragments, and uniques).
  const stashLimitX = inv ? Math.max(0, inv.panel.x - 16) : Math.floor(frame.cols * 0.55);
  if (stashLimitX >= cell * 4) {
    const stashArea: Box = { x: 0, y: 0, w: stashLimitX, h: frame.rows };
    const stashOccluders = detectGridOccluders(cv, gray, stashArea, dir);
    const uniqueBoxes = findUniqueBoxes(
      cv,
      frame,
      gray,
      ref,
      stashLimitX,
      stashOccluders,
    );
    const stashGrid = locateVendorGrid(frame, gray, stashLimitX, uniqueBoxes);
    if (stashGrid) {
      const locked = new Set<string>();
      for (const u of uniqueBoxes) {
        const c = Math.round((u.x - stashGrid.left) / cell);
        const r = Math.round((u.y - stashGrid.top) / cell);
        if (
          c >= 0 &&
          r >= 0 &&
          c + u.w <= stashGrid.cols &&
          r + u.h <= stashGrid.rows
        ) {
          for (let dr = 0; dr < u.h; dr++) {
            for (let dc = 0; dc < u.w; dc++) {
              locked.add(`${c + dc},${r + dr}`);
            }
          }
        }
      }
      const stashRes = await scanGridInternal(
        cv,
        frame,
        gray,
        ref,
        stashGrid.left,
        stashGrid.top,
        stashGrid.cols,
        stashGrid.rows,
        {
          uniqueOnly: false,
          step: cell,
          occluders: stashOccluders,
          pointer,
          view,
          lockedUniques: locked,
        },
      );
      hits.push(...markZone(stashRes.hits, "stash"));
      occluded += stashRes.occluded ?? 0;
    }
  }

  if (!hits.length) return { title: "", hits: [] };
  const hasStash = hits.some((h) => h.zone === "stash");
  const hasInv = hits.some((h) => h.zone === "inventory");
  const title =
    hasStash && hasInv
      ? "Стеш и инвентарь"
      : hasStash
        ? "Вкладка стеша"
        : "Инвентарь";
  return { title, hits, occluded };
}

// ---------------------------------------------------------------------------
// Main scan() entry point
// ---------------------------------------------------------------------------

export async function scan(
  image: Buffer,
  dir: string,
  settings: Settings,
  ref: References,
  options: ScanOptions = {},
): Promise<ScanResult> {
  const cv = await cvModule;
  const src = matFromPng(cv, PNG.sync.read(image));
  const { frame, view } = makeGameView(cv, src);
  const gray = new cv.Mat();
  const pointer = view.pointerToRef(options.pointer);

  try {
    cv.cvtColor(frame, gray, cv.COLOR_RGBA2GRAY);

    if (options.mode === "inventory") {
      return await scanStashAndInventory(cv, frame, gray, dir, ref, view, pointer);
    }

    const scanRewards = async (
      title: string,
      left: number,
      top: number,
      rows: number,
    ): Promise<ScanResult> => {
      const cols = 12;
      const bounds = cellBox(left, top, 0, 0, cols, rows, cell);
      const result = await scanGridInternal(cv, frame, gray, ref, left, top, cols, rows, {
        occluders: detectGridOccluders(cv, gray, bounds, dir),
        pointer,
        view,
      });
      return { title, ...result };
    };

    // Ritual Favours (both Keyboard/Mouse at y=1061 and Controller at y=1117).
    if (settings.ritual || settings.seer) {
      const kb = anchor(cv, gray, join(dir, "ritual.png"), 1061, 0.69, 0, 24);
      const ctrl = anchor(cv, gray, join(dir, "ritual.png"), 1117, 0.69, 0, 24);
      const best =
        kb && ctrl
          ? kb.score >= ctrl.score
            ? { a: kb, dx: 30, dy: 705 }
            : { a: ctrl, dx: 31, dy: 706 }
          : kb
            ? { a: kb, dx: 30, dy: 705 }
            : ctrl
              ? { a: ctrl, dx: 31, dy: 706 }
              : undefined;

      if (best && !settings.ritual) return { title: "", hits: [] };
      if (best) {
        return await scanRewards(
          "Ritual Favours",
          best.a.x - best.dx,
          best.a.y - best.dy,
          10,
        );
      }
    }

    // The title is 56 px above the 12x12 grid. Search all positions that
    // leave room for the grid, regardless of where the panel is docked.
    if (settings.warSpoils || settings.seer) {
      const rows = 12;
      const gridOffset = { x: -349, y: 56 };
      const radius = Math.ceil((frame.rows - rows * cell - gridOffset.y) / 2);
      const title = anchor(
        cv, gray, join(dir, "war-spoils.png"), radius, 0.69, 0, radius,
      );
      if (title) {
        if (!settings.warSpoils) return { title: "", hits: [] };
        return await scanRewards(
          "War Spoils",
          title.x + gridOffset.x,
          title.y + gridOffset.y,
          rows,
        );
      }
    }

    // Expedition (Runeshape Combinations — both Keyboard/Mouse y=128 and Controller y=280, full & clipped 75px).
    if (settings.expedition) {
      const expFile = join(dir, "expedition.png");
      const candidates: { a: { x: number; y: number; score: number }; mode: UiMode }[] = [];
      const kbFull = anchor(cv, gray, expFile, 128, 0.63, 0, 24);
      if (kbFull) candidates.push({ a: kbFull, mode: "keyboard" });
      const kbClip = anchor(cv, gray, expFile, 128, 0.73, 75, 24);
      if (kbClip) candidates.push({ a: kbClip, mode: "keyboard" });
      const ctrlFull = anchor(cv, gray, expFile, 280, 0.65, 0, 24);
      if (ctrlFull) candidates.push({ a: ctrlFull, mode: "controller" });
      const ctrlClip = anchor(cv, gray, expFile, 280, 0.73, 75, 24);
      if (ctrlClip) candidates.push({ a: ctrlClip, mode: "controller" });

      candidates.sort((u, v) => v.a.score - u.a.score);
      if (candidates.length) {
        const pick = candidates[0];
        const rawHits = await readExpedition(
          cv,
          frame,
          gray,
          ref,
          pick.a.x,
          pick.a.y,
          pick.mode,
          options.knownNames,
        );
        // Project reference normalized x back into full client normalized x (for > 2.4:1 ultrawide).
        const hits = rawHits.map((h) => ({
          ...h,
          x: view.toNormX(h.x * frame.cols),
          y: view.toNormY(h.y * frame.rows),
        }));
        return { title: "Runeshape Combinations", hits };
      }
    }

    // Vendors & Nameless Seer (Nameless Seer, Expedition vendors Tujen/Dannig/Rog/Gwennen, Gamble & NPC merchants).
    if (settings.seer) {
      const vendor = await scanVendor(cv, frame, gray, dir, ref, view, pointer);
      if (vendor.hits.length > 0) return vendor;
    }

    return { title: "", hits: [] };
  } finally {
    src.delete();
    frame.delete();
    gray.delete();
  }
}
