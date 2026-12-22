import type { Mat } from "@techstark/opencv-js";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { PNG } from "pngjs";
import {
  clampRect,
  minMaxLoc,
  type Box,
  type CV,
  type InventoryWindow,
  type Occluder,
  type Point,
  type UiMode,
} from "./types";

const HEADERS: { style: string; left: string; right: string | null; scale: number }[] = [
  { style: "currency", left: "currency", right: "currency", scale: 1 },
  { style: "white", left: "white", right: "white", scale: 1 },
  { style: "magic", left: "magic", right: "magic", scale: 1 },
  { style: "rare", left: "rare", right: "rare", scale: 1 },
  { style: "unique", left: "unique", right: "unique", scale: 1 },
  { style: "unique", left: "unique-vaal", right: "unique", scale: 2 },
  { style: "gem", left: "gem", right: null, scale: 1 },
];

const HEADER_SCALE = 0.9;
const HEADER_INSET = 1;
const COARSE_SCALE = 0.5;
const COARSE_SLACK = 0.15;
const COARSE_MARGIN = 3;
const CAP_THRESHOLD = 0.75;
const CLOSE_THRESHOLD = 0.70;
const HINT_THRESHOLD = 0.80;
const DIALOG_THRESHOLD = 0.80;
const DIALOG_CAP = 16;

type GrayTemplate = {
  width: number;
  height: number;
  data: Uint8Array;
};

function loadGrayPng(file: string): GrayTemplate | undefined {
  if (!existsSync(file)) return undefined;
  const img = PNG.sync.read(readFileSync(file));
  const data = new Uint8Array(img.width * img.height);
  for (let i = 0; i < data.length; i++) {
    const o = i * 4;
    // Standard OpenCV RGB2GRAY coefficients: 0.299*R + 0.587*G + 0.114*B
    data[i] = Math.round(
      0.299 * img.data[o] + 0.587 * img.data[o + 1] + 0.114 * img.data[o + 2],
    );
  }
  return { width: img.width, height: img.height, data };
}

function grayMatFromTemplate(cv: CV, tpl: GrayTemplate): Mat {
  const m = new cv.Mat(tpl.height, tpl.width, cv.CV_8UC1);
  m.data.set(tpl.data);
  return m;
}

function resizeGray(cv: CV, src: Mat, width: number, height: number): Mat {
  const dst = new cv.Mat();
  const interp =
    width < src.cols || height < src.rows ? cv.INTER_AREA : cv.INTER_CUBIC;
  cv.resize(src, dst, new cv.Size(Math.max(1, width), Math.max(1, height)), 0, 0, interp);
  return dst;
}

function peaks(
  cv: CV,
  gray: Mat,
  area: Box,
  template: Mat,
  threshold: number,
  maxPeaks = 12,
): { at: Point; score: number }[] {
  const result: { at: Point; score: number }[] = [];
  if (area.w < template.cols || area.h < template.rows) return result;
  const roi = gray.roi(new cv.Rect(area.x, area.y, area.w, area.h));
  const scores = new cv.Mat();
  try {
    cv.matchTemplate(roi, template, scores, cv.TM_CCOEFF_NORMED);
    const data = scores.data32F;
    const sw = scores.cols;
    const sh = scores.rows;
    const stepX = Math.max(4, template.cols >> 1);
    const stepY = Math.max(4, template.rows >> 1);
    const raw: { x: number; y: number; score: number }[] = [];

    // Single-pass tiled maximum scan: O(W*H) once instead of O(maxPeaks * W * H).
    for (let by = 0; by < sh; by += stepY) {
      const yEnd = Math.min(sh, by + stepY);
      for (let bx = 0; bx < sw; bx += stepX) {
        const xEnd = Math.min(sw, bx + stepX);
        let bestV = threshold;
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
    for (const p of raw) {
      if (
        result.some(
          (r) =>
            Math.abs(r.at.x - (area.x + p.x)) < template.cols &&
            Math.abs(r.at.y - (area.y + p.y)) < template.rows,
        )
      ) {
        continue;
      }
      result.push({ at: { x: area.x + p.x, y: area.y + p.y }, score: p.score });
      if (result.length >= maxPeaks) break;
    }
  } finally {
    scores.delete();
    roi.delete();
  }
  return result;
}

type HeaderMats = {
  style: string;
  left: Mat;
  leftCoarse: Mat;
  right: Mat | null;
  rightLower: Mat | null;
};

type CachedUiAssets = {
  headers: HeaderMats[];
  close?: Mat;
  hints: Mat[];
  cancelLeft?: Mat;
  cancelRight?: Mat;
  cancelApart: number;
  invPieces: Record<
    UiMode,
    { name: string; mat: Mat; ox: number; oy: number }[]
  >;
};

const uiAssetCache = new Map<string, CachedUiAssets>();

function loadUiAssets(cv: CV, dir: string): CachedUiAssets {
  const cached = uiAssetCache.get(dir);
  if (cached) return cached;

  const uiDir = join(dir, "ui");
  const headers: HeaderMats[] = [];
  for (const h of HEADERS) {
    const leftTpl = loadGrayPng(join(uiDir, `tooltip-header-${h.left}-left.png`));
    if (!leftTpl) continue;
    const leftRaw = grayMatFromTemplate(cv, leftTpl);
    const leftScale = HEADER_SCALE / h.scale;
    const left = resizeGray(
      cv,
      leftRaw,
      Math.round(leftRaw.cols * leftScale),
      Math.round(leftRaw.rows * leftScale),
    );
    leftRaw.delete();

    const leftCoarse = resizeGray(
      cv,
      left,
      Math.round(left.cols * COARSE_SCALE),
      Math.round(left.rows * COARSE_SCALE),
    );

    let right: Mat | null = null;
    let rightLower: Mat | null = null;
    if (h.right) {
      const rightTpl = loadGrayPng(
        join(uiDir, `tooltip-header-${h.right}-right.png`),
      );
      if (rightTpl) {
        const rightRaw = grayMatFromTemplate(cv, rightTpl);
        right = resizeGray(
          cv,
          rightRaw,
          Math.round(rightRaw.cols * HEADER_SCALE),
          Math.round(rightRaw.rows * HEADER_SCALE),
        );
        rightRaw.delete();
        const halfY = Math.floor(right.rows / 2);
        const roi = right.roi(
          new cv.Rect(0, halfY, right.cols, right.rows - halfY),
        );
        rightLower = roi.clone();
        roi.delete();
      }
    }
    headers.push({ style: h.style, left, leftCoarse, right, rightLower });
  }

  const closeTpl = loadGrayPng(join(uiDir, "notification-close.png"));
  const close = closeTpl ? grayMatFromTemplate(cv, closeTpl) : undefined;

  const hints: Mat[] = [];
  for (const name of ["hint-alt.png", "hint-shift.png"]) {
    const tpl = loadGrayPng(join(uiDir, name));
    if (tpl) hints.push(grayMatFromTemplate(cv, tpl));
  }

  let cancelLeft: Mat | undefined;
  let cancelRight: Mat | undefined;
  let cancelApart = 0;
  const cancelTpl = loadGrayPng(join(uiDir, "dialog-cancel.png"));
  if (cancelTpl && cancelTpl.width > DIALOG_CAP * 2) {
    const full = grayMatFromTemplate(cv, cancelTpl);
    const lr = full.roi(new cv.Rect(0, 0, DIALOG_CAP, full.rows));
    const rr = full.roi(
      new cv.Rect(full.cols - DIALOG_CAP, 0, DIALOG_CAP, full.rows),
    );
    cancelLeft = lr.clone();
    cancelRight = rr.clone();
    cancelApart = full.cols - DIALOG_CAP;
    lr.delete();
    rr.delete();
    full.delete();
  }

  // Inventory panel pieces (InventoryPanel.cs).
  const pieceSpecs: {
    name: string;
    x: number;
    y: number;
    only: UiMode | null;
    native: boolean;
  }[] = [
    { name: "right-statue", x: 790, y: 420, only: null, native: false },
    { name: "left-statue", x: 0, y: 470, only: null, native: false },
    { name: "bottom-left", x: 60, y: 620, only: null, native: false },
    { name: "bottom-right", x: 760, y: 640, only: null, native: false },
    { name: "ctrl-top-right", x: 804, y: 39, only: "controller", native: true },
    { name: "ctrl-gold-wing", x: 280, y: 1096, only: "controller", native: true },
  ];

  const invPieces: Record<
    UiMode,
    { name: string; mat: Mat; ox: number; oy: number }[]
  > = { keyboard: [], controller: [] };

  const rawPieces = new Map<string, Mat>();
  for (const spec of pieceSpecs) {
    const tpl = loadGrayPng(join(uiDir, `inventory-${spec.name}.png`));
    if (tpl) rawPieces.set(spec.name, grayMatFromTemplate(cv, tpl));
  }
  for (const [mode, sx, sy] of [
    ["keyboard", 0.9, 0.9],
    ["controller", 0.935, 0.965],
  ] as const) {
    for (const spec of pieceSpecs) {
      if (spec.only && spec.only !== mode) continue;
      const raw = rawPieces.get(spec.name);
      if (!raw) continue;
      const mat = spec.native
        ? raw.clone()
        : resizeGray(
            cv,
            raw,
            Math.round(raw.cols * sx),
            Math.round(raw.rows * sy),
          );
      invPieces[mode].push({
        name: spec.name,
        mat,
        ox: spec.native ? spec.x : Math.round(spec.x * sx),
        oy: spec.native ? spec.y : Math.round(spec.y * sy),
      });
    }
  }
  for (const m of rawPieces.values()) m.delete();

  const assets: CachedUiAssets = {
    headers,
    close,
    hints,
    cancelLeft,
    cancelRight,
    cancelApart,
    invPieces,
  };
  uiAssetCache.set(dir, assets);
  return assets;
}

function meanGray(
  data: Uint8Array,
  width: number,
  columns: number[],
  fromY: number,
  toY: number,
): number {
  let sum = 0;
  for (let y = fromY; y < toY; y++) {
    const rowOff = y * width;
    for (let i = 0; i < columns.length; i++) sum += data[rowOff + columns[i]];
  }
  return sum / Math.max(1, columns.length * (toY - fromY));
}

function tooltipBottom(
  gray: Mat,
  left: number,
  right: number,
  top: number,
): number {
  const x0 = Math.min(gray.cols - 1, left + 20);
  const x1 = Math.max(x0 + 1, Math.min(gray.cols, right - 20));
  const data = gray.data;
  const w = gray.cols;
  const span = x1 - x0;
  const vals = new Uint8Array(span);
  const cols: number[] = [];

  for (let y = top + 80; y < gray.rows; y++) {
    let seen = 0;
    cols.length = 0;
    const rowOff = y * w;
    for (let x = x0; x < x1; x++) {
      const v = data[rowOff + x];
      if (v > 0) {
        vals[seen++] = v;
        cols.push(x);
      }
    }
    if (seen === 0 || seen < span * 0.5) continue;
    const slice = vals.subarray(0, seen).sort();
    const median = slice[seen >> 1];
    const p10 = slice[Math.floor(seen / 10)];
    if (median < 30 || p10 < 6) continue;
    if (y - 10 < 0 || y + 11 > gray.rows) continue;
    const above = meanGray(data, w, cols, y - 10, y - 3);
    const below = meanGray(data, w, cols, y + 4, y + 11);
    const undimmed = below >= 2 * Math.max(4, above);
    const darkBoth = above <= 8 && below <= 8 && p10 >= 12;
    if (undimmed || darkBoth) return y;
  }
  return gray.rows;
}

function findLeftEnds(
  cv: CV,
  gray: Mat,
  area: Box,
  headers: HeaderMats[],
): {
  style: string;
  x: number;
  y: number;
  score: number;
  titleHeight: number;
  right: Mat | null;
  rightLower: Mat | null;
}[] {
  if (!headers.length) return [];
  const coarse = resizeGray(
    cv,
    gray,
    Math.round(gray.cols * COARSE_SCALE),
    Math.round(gray.rows * COARSE_SCALE),
  );
  const all: {
    style: string;
    at: Point;
    score: number;
    leftW: number;
    leftH: number;
    right: Mat | null;
    rightLower: Mat | null;
  }[] = [];
  try {
    const within = clampRect(area.x, area.y, area.w, area.h, gray.cols, gray.rows);
    if (!within) return [];
    const small = clampRect(
      Math.floor(within.x * COARSE_SCALE),
      Math.floor(within.y * COARSE_SCALE),
      Math.ceil((within.x + within.w) * COARSE_SCALE) -
        Math.floor(within.x * COARSE_SCALE),
      Math.ceil((within.y + within.h) * COARSE_SCALE) -
        Math.floor(within.y * COARSE_SCALE),
      coarse.cols,
      coarse.rows,
    );
    if (!small) return [];
    for (const h of headers) {
      const coarseHits = peaks(
        cv,
        coarse,
        small,
        h.leftCoarse,
        CAP_THRESHOLD - COARSE_SLACK,
        8,
      );
      const ends: { at: Point; score: number }[] = [];
      for (const near of coarseHits) {
        const around = clampRect(
          Math.floor(near.at.x / COARSE_SCALE) - COARSE_MARGIN,
          Math.floor(near.at.y / COARSE_SCALE) - COARSE_MARGIN,
          h.left.cols + 2 * COARSE_MARGIN,
          h.left.rows + 2 * COARSE_MARGIN,
          within.x + within.w,
          within.y + within.h,
        );
        if (!around) continue;
        // Clamp left/top to within.x/within.y
        const ax = Math.max(within.x, around.x);
        const ay = Math.max(within.y, around.y);
        const aw = around.x + around.w - ax;
        const ah = around.y + around.h - ay;
        if (aw < h.left.cols || ah < h.left.rows) continue;
        const exact = peaks(
          cv,
          gray,
          { x: ax, y: ay, w: aw, h: ah },
          h.left,
          CAP_THRESHOLD,
          1,
        );
        if (
          exact.length &&
          !ends.some((e) => e.at.x === exact[0].at.x && e.at.y === exact[0].at.y)
        ) {
          ends.push(exact[0]);
        }
      }
      ends.sort((a, b) => b.score - a.score);
      for (const e of ends) {
        all.push({
          style: h.style,
          at: e.at,
          score: e.score,
          leftW: h.left.cols,
          leftH: h.left.rows,
          right: h.right,
          rightLower: h.rightLower,
        });
      }
    }
  } finally {
    coarse.delete();
  }

  return all
    .filter(
      (e) =>
        !all.some(
          (o) =>
            o.score > e.score &&
            Math.abs(o.at.x - e.at.x) < e.leftW &&
            Math.abs(o.at.y - e.at.y) < e.leftH,
        ),
    )
    .map((e) => ({
      style: e.style,
      x: e.at.x + HEADER_INSET,
      y: e.at.y + HEADER_INSET,
      score: e.score,
      titleHeight: e.leftH - HEADER_INSET,
      right: e.right,
      rightLower: e.rightLower,
    }));
}

function findRightEnd(
  cv: CV,
  gray: Mat,
  right: Mat | null,
  rightLower: Mat | null,
  x: number,
  y: number,
): number | undefined {
  if (!right || !rightLower) return undefined;
  const from = x + 120;
  const top = Math.max(0, y - 4);
  if (from + right.cols > gray.cols) return undefined;
  const band: Box = {
    x: from,
    y: top,
    w: gray.cols - from,
    h: Math.min(gray.rows - top, right.rows + 8),
  };
  let found = peaks(cv, gray, band, right, CAP_THRESHOLD, 4);
  if (!found.length) {
    const lower = top + right.rows - rightLower.rows;
    const lowerBand: Box = {
      x: from,
      y: lower,
      w: gray.cols - from,
      h: Math.min(gray.rows - lower, rightLower.rows + 8),
    };
    found = peaks(cv, gray, lowerBand, rightLower, CAP_THRESHOLD, 4);
  }
  if (!found.length) return undefined;
  const minX = Math.min(...found.map((p) => p.at.x));
  return minX + right.cols - HEADER_INSET;
}

function detectDialog(cv: CV, gray: Mat, assets: CachedUiAssets): Occluder | undefined {
  if (!assets.cancelLeft || !assets.cancelRight) return undefined;
  const left = assets.cancelLeft;
  const right = assets.cancelRight;
  const apart = assets.cancelApart;
  // Confirmation dialog always sits near the center of the game window.
  const search = clampRect(
    Math.floor(gray.cols * 0.18),
    Math.floor(gray.rows * 0.25),
    Math.ceil(gray.cols * 0.64),
    Math.ceil(gray.rows * 0.60),
    gray.cols,
    gray.rows,
  );
  if (!search || search.w < apart + 2 + left.cols || search.h < left.rows) {
    return undefined;
  }

  const roi = gray.roi(new cv.Rect(search.x, search.y, search.w, search.h));
  const ls = new cv.Mat();
  const rs = new cv.Mat();
  try {
    cv.matchTemplate(roi, left, ls, cv.TM_CCOEFF_NORMED);
    cv.matchTemplate(roi, right, rs, cv.TM_CCOEFF_NORMED);
    // Quick bailout if neither end even reaches threshold anywhere in the central band.
    if (
      minMaxLoc(cv, ls).maxVal < DIALOG_THRESHOLD ||
      minMaxLoc(cv, rs).maxVal < DIALOG_THRESHOLD
    ) {
      return undefined;
    }
    const lData = ls.data32F;
    const rData = rs.data32F;
    const sw = ls.cols;
    const sh = ls.rows;

    let bestScore = 0;
    let bestAt: Point = { x: 0, y: 0 };
    for (let d = apart - 2; d <= apart + 2; d++) {
      if (d <= 0 || d >= sw) continue;
      let dBest = -1;
      let dX = 0;
      let dY = 0;
      const limitX = sw - d;
      for (let y = 0; y < sh; y++) {
        const rowOff = y * sw;
        for (let x = 0; x < limitX; x++) {
          const lv = lData[rowOff + x];
          if (lv < DIALOG_THRESHOLD) continue;
          const rv = rData[rowOff + x + d];
          const v = lv < rv ? lv : rv;
          if (v > dBest) {
            dBest = v;
            dX = x;
            dY = y;
          }
        }
      }
      if (dBest < DIALOG_THRESHOLD) continue;
      // If both ACCEPT and CANCEL match on the same row, choose the rightmost button (CANCEL).
      const y0 = Math.max(0, dY - Math.floor(left.rows / 2));
      const y1 = Math.min(sh, y0 + left.rows);
      let otherBest = -1;
      let otherX = dX;
      let otherY = dY;
      for (let y = y0; y < y1; y++) {
        const rowOff = y * sw;
        for (let x = Math.min(limitX, dX + d); x < limitX; x++) {
          const lv = lData[rowOff + x];
          if (lv < DIALOG_THRESHOLD) continue;
          const rv = rData[rowOff + x + d];
          const v = lv < rv ? lv : rv;
          if (v > otherBest) {
            otherBest = v;
            otherX = x;
            otherY = y;
          }
        }
      }
      if (otherBest >= DIALOG_THRESHOLD && otherX > dX) {
        dX = otherX;
        dY = otherY;
      }
      if (dBest > bestScore) {
        bestScore = dBest;
        bestAt = { x: search.x + dX, y: search.y + dY };
      }
    }
    if (bestScore < DIALOG_THRESHOLD) return undefined;
    return {
      kind: "dialog",
      bounds: {
        x: bestAt.x - 600,
        y: bestAt.y - 160,
        w: 600 + 290,
        h: 160 + 90,
      },
      score: bestScore,
    };
  } finally {
    ls.delete();
    rs.delete();
    roi.delete();
  }
}

export function detectGridOccluders(
  cv: CV,
  gray: Mat,
  gridBox: Box,
  dir: string,
): Occluder[] {
  const assets = loadUiAssets(cv, dir);
  const found: Occluder[] = [];

  // 1. Item tooltips whose title bar sits above the bottom of the grid.
  const searchArea: Box = {
    x: 0,
    y: 0,
    w: gray.cols,
    h: Math.min(gray.rows, gridBox.y + gridBox.h),
  };
  for (const end of findLeftEnds(cv, gray, searchArea, assets.headers)) {
    const rightX =
      findRightEnd(cv, gray, end.right, end.rightLower, end.x, end.y) ??
      gridBox.x + gridBox.w;
    const bottom = tooltipBottom(gray, end.x, rightX, end.y);
    found.push({
      kind: `tooltip-${end.style}`,
      bounds: {
        x: end.x,
        y: end.y,
        w: Math.max(1, rightX - end.x),
        h: Math.max(end.titleHeight, bottom - end.y),
      },
      score: end.score,
      titleHeight: end.titleHeight,
    });
  }

  // 2. Game notifications next to/over the grid.
  if (assets.close) {
    const beside = clampRect(
      gridBox.x,
      gridBox.y,
      gray.cols - gridBox.x,
      gridBox.h,
      gray.cols,
      gray.rows,
    );
    if (beside) {
      for (const hit of peaks(cv, gray, beside, assets.close, CLOSE_THRESHOLD, 4)) {
        const cx = hit.at.x + Math.floor(assets.close.cols / 2);
        const cy = hit.at.y + Math.floor(assets.close.rows / 2);
        const x = Math.max(0, cx - 780);
        const y = Math.max(0, cy - 75);
        found.push({
          kind: "notification",
          bounds: { x, y, w: cx + assets.close.cols - x, h: cy + 75 - y },
          score: hit.score,
        });
      }
    }
  }

  // 3. Confirmation dialog ("Offer all remaining Tribute...").
  const dialog = detectDialog(cv, gray, assets);
  if (dialog) found.push(dialog);

  // 4. Keyboard hints ("ALT Inspect", "SHIFT Compare") inside the grid.
  const inside = clampRect(
    gridBox.x,
    gridBox.y,
    gridBox.w,
    gridBox.h,
    gray.cols,
    gray.rows,
  );
  if (inside) {
    for (const hint of assets.hints) {
      for (const hit of peaks(cv, gray, inside, hint, HINT_THRESHOLD, 4)) {
        found.push({
          kind: "hint",
          bounds: {
            x: hit.at.x + 10,
            y: hit.at.y - 5,
            w: 114 - 10,
            h: 5 + 21,
          },
          score: hit.score,
        });
      }
    }
  }

  return found;
}

// Detect dark rune tooltip plates inside an Expedition Runeshape list box (RemnantReader.RuneTooltips).
export function detectRuneTooltips(cv: CV, gray: Mat, listBox: Box): Box[] {
  const area = clampRect(
    listBox.x,
    listBox.y,
    listBox.w,
    listBox.h,
    gray.cols,
    gray.rows,
  );
  if (!area) return [];
  const cellPx = 10;
  const cw = Math.floor(area.w / cellPx);
  const ch = Math.floor(area.h / cellPx);
  if (cw < 2 || ch < 2) return [];

  const roi = gray.roi(new cv.Rect(area.x, area.y, area.w, area.h));
  const dark = new cv.Mat();
  const shares = new cv.Mat();
  try {
    cv.threshold(roi, dark, 84, 255, cv.THRESH_BINARY_INV);
    cv.resize(dark, shares, new cv.Size(cw, ch), 0, 0, cv.INTER_AREA);
    const sData = shares.data;
    const visited = new Uint8Array(cw * ch);
    const found: Box[] = [];
    const thresh = Math.floor(255 * 0.3);

    for (let y = 0; y < ch; y++) {
      for (let x = 0; x < cw; x++) {
        const idx = y * cw + x;
        if (visited[idx] || sData[idx] < thresh) continue;
        // 8-connected BFS
        const queue: number[] = [idx];
        visited[idx] = 1;
        let minX = x,
          maxX = x,
          minY = y,
          maxY = y;
        for (let q = 0; q < queue.length; q++) {
          const cur = queue[q];
          const cx = cur % cw;
          const cy = Math.floor(cur / cw);
          if (cx < minX) minX = cx;
          if (cx > maxX) maxX = cx;
          if (cy < minY) minY = cy;
          if (cy > maxY) maxY = cy;
          for (let dy = -1; dy <= 1; dy++) {
            const ny = cy + dy;
            if (ny < 0 || ny >= ch) continue;
            for (let dx = -1; dx <= 1; dx++) {
              const nx = cx + dx;
              if (nx < 0 || nx >= cw) continue;
              const ni = ny * cw + nx;
              if (!visited[ni] && sData[ni] >= thresh) {
                visited[ni] = 1;
                queue.push(ni);
              }
            }
          }
        }
        const bw = (maxX - minX + 1) * cellPx;
        const bh = (maxY - minY + 1) * cellPx;
        if (bw < 150 || bh < 60) continue;
        let sum = 0;
        for (let yy = minY; yy <= maxY; yy++) {
          for (let xx = minX; xx <= maxX; xx++) sum += sData[yy * cw + xx];
        }
        const mean = sum / ((maxX - minX + 1) * (maxY - minY + 1));
        if (mean < 255 * 0.55) continue;
        found.push({
          x: area.x + minX * cellPx,
          y: area.y + minY * cellPx,
          w: bw,
          h: bh,
        });
      }
    }
    return found;
  } finally {
    shares.delete();
    dark.delete();
    roi.delete();
  }
}

// Detect PoE 2 right-side inventory panel (present whenever inventory, stash, or any vendor is open).
export function locateInventoryPanel(
  cv: CV,
  gray: Mat,
  dir: string,
): InventoryWindow | undefined {
  const assets = loadUiAssets(cv, dir);
  const searchLeft = Math.floor(gray.cols * 0.45);
  const searchW = gray.cols - searchLeft;
  if (searchW < 200) return undefined;

  let best: InventoryWindow | undefined;
  for (const mode of ["keyboard", "controller"] as const) {
    const pieces = assets.invPieces[mode];
    if (pieces.length < 2) continue;
    const hits: { score: number; ox: number; oy: number }[] = [];
    for (const p of pieces) {
      const band = clampRect(
        searchLeft,
        p.oy + 60,
        searchW,
        200 - 60 + p.mat.rows,
        gray.cols,
        gray.rows,
      );
      if (!band || band.w < p.mat.cols || band.h < p.mat.rows) continue;
      const roi = gray.roi(new cv.Rect(band.x, band.y, band.w, band.h));
      const scores = new cv.Mat();
      try {
        cv.matchTemplate(roi, p.mat, scores, cv.TM_CCOEFF_NORMED);
        const mm = minMaxLoc(cv, scores);
        if (mm.maxVal >= 0.60) {
          hits.push({
            score: mm.maxVal,
            ox: band.x + mm.maxLoc.x - p.ox,
            oy: band.y + mm.maxLoc.y - p.oy,
          });
        }
      } finally {
        scores.delete();
        roi.delete();
      }
    }
    for (let i = 0; i < hits.length; i++) {
      for (let j = i + 1; j < hits.length; j++) {
        const a = hits[i].score >= hits[j].score ? hits[i] : hits[j];
        const b = hits[i].score >= hits[j].score ? hits[j] : hits[i];
        if (Math.abs(a.ox - b.ox) > 12 || Math.abs(a.oy - b.oy) > 12) continue;
        if (best && b.score <= best.score) continue;
        const sx = mode === "controller" ? 0.935 : 0.9;
        const sy = mode === "controller" ? 0.965 : 0.9;
        best = {
          mode,
          panel: {
            x: a.ox,
            y: a.oy,
            w: Math.round(970 * sx),
            h: Math.round(754 * sy),
          },
          score: b.score,
        };
      }
    }
  }
  return best;
}
