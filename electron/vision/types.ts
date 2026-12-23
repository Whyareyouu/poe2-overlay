import type { Mat } from "@techstark/opencv-js";
import type { Hit } from "../../src/model";

export type CV = typeof import("@techstark/opencv-js");

export type Box = {
  x: number;
  y: number;
  w: number;
  h: number;
};

export type Point = {
  x: number;
  y: number;
};

export type UiMode = "keyboard" | "controller";

export type Occluder = {
  kind: string;
  bounds: Box;
  score: number;
  titleHeight?: number;
};

export type InventoryWindow = {
  mode: UiMode;
  panel: Box;
  score: number;
};

export type TemplateMeta = {
  id: string;
  name: string;
  w: number;
  h: number;
  unique: boolean;
  stack: boolean;
  trained: boolean;
  img: number;
  offset: number;
  omenGroup?: string;
  tierFamily?: string;
  tier?: 1 | 2 | 3;
};

export type CompiledBlob = {
  index: number;
  offset: number;
  sumW: number;
  invNormG: number;
  invNormE: number;
  activeIdx: Uint16Array;
  activeW: Float32Array;
  centeredG: Float32Array;
  centeredE: Float32Array;
  colorIdx: Uint16Array;
  colorR: Uint8Array;
  colorG: Uint8Array;
  colorB: Uint8Array;
};

export type Sample = TemplateMeta & {
  blob: CompiledBlob;
  // Raw 24x48 grayscale kept for synthetic test rendering compatibility if needed.
  gray: Uint8Array;
  color: Uint8Array;
  mask: Uint8Array;
};

export type DigitTemplate = {
  digit: number;
  mask: boolean[][];
  width: number;
  height: number;
  gray: Float32Array;
  norm: number;
};

export type CornerPiece = {
  points: { x: number; y: number; v: number }[];
  length: number;
  w: number;
  h: number;
  inX: number;
  inY: number;
  wholeW: number;
  wholeH: number;
  templateData: Uint8Array;
};

export type References = {
  dir: string;
  groups: Map<string, Sample[]>;
  blobCount: number;
  byId: Map<string, Sample>;
  byName: Map<string, Sample>;
  omenGroups: Map<string, Sample[]>;
  tieredFamilies: Map<string, { tier1?: Sample; tier2?: Sample; tier3?: Sample }>;
  allNames: string[];
  digits: DigitTemplate[];
  topLeftCorner: CornerPiece;
  bottomRightCorner: CornerPiece;
};

export type ScanOptions = {
  pointer?: Point;
  knownNames?: string[];
  mode?: "rewards" | "inventory";
};

export type ScanResult = {
  title: string;
  hits: Hit[];
  occluded?: number;
};

export type GridBounds = {
  mode: UiMode;
  left: number;
  top: number;
  cols: number;
  rows: number;
  step: number;
};

export function overlaps(a: Box, b: Box, margin = 1): boolean {
  const ox = Math.min(a.x + a.w, b.x + b.w) - Math.max(a.x, b.x);
  const oy = Math.min(a.y + a.h, b.y + b.h) - Math.max(a.y, b.y);
  return ox >= margin && oy >= margin;
}

export function intersects(a: Box, b: Box): boolean {
  return a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;
}

export function holds(b: Box, x: number, y: number): boolean {
  return x >= b.x && x < b.x + b.w && y >= b.y && y < b.y + b.h;
}

export function clampRect(
  x: number,
  y: number,
  w: number,
  h: number,
  maxW: number,
  maxH: number,
): Box | undefined {
  const x0 = Math.max(0, Math.floor(x));
  const y0 = Math.max(0, Math.floor(y));
  const x1 = Math.min(maxW, Math.ceil(x + w));
  const y1 = Math.min(maxH, Math.ceil(y + h));
  if (x1 <= x0 || y1 <= y0) return undefined;
  return { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
}

export function minMaxLoc(cv: CV, scores: Mat): { maxVal: number; maxLoc: Point } {
  return (
    cv.minMaxLoc as unknown as (m: Mat) => {
      maxVal: number;
      maxLoc: Point;
    }
  )(scores);
}
