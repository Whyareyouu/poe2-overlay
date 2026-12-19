import { createWorker, OEM, PSM } from "tesseract.js";
import type { Mat } from "@techstark/opencv-js";
const cvModule: typeof import("@techstark/opencv-js") = require("@techstark/opencv-js");
import { PNG } from "pngjs";
import { readFileSync } from "node:fs";
import { gunzipSync } from "node:zlib";
import { join } from "node:path";
import type { Settings, Hit } from "../src/model";

type CV = typeof cvModule;
type Template = {
  name: string;
  w: number;
  h: number;
  unique: boolean;
  stack: boolean;
  trained: boolean;
  rgb: string;
};
type Sample = Omit<Template, "rgb"> & { pixels: Uint8Array };
export const cell = 70.18;
const size = 24;
const read = (file: string) => PNG.sync.read(readFileSync(file));
function mat(cv: CV, img: PNG) {
  return cv.matFromImageData({
    data: new Uint8ClampedArray(img.data),
    width: img.width,
    height: img.height,
  });
}
function anchor(
  cv: CV,
  gray: Mat,
  file: string,
  y: number,
  minScore: number,
  clip = 0,
) {
  const src = mat(cv, read(file)),
    ref = new cv.Mat(),
    scores = new cv.Mat();
  const top = y - 24;
  const band = gray.roi(new cv.Rect(0, top, gray.cols, src.rows + 48));
  try {
    cv.cvtColor(src, ref, cv.COLOR_RGBA2GRAY);
    const piece = clip ? ref.roi(new cv.Rect(0, 0, clip, ref.rows)) : ref;
    try {
      cv.matchTemplate(band, piece, scores, cv.TM_CCOEFF_NORMED);
    } finally {
      if (clip) piece.delete();
    }
    const best = (
      cv.minMaxLoc as unknown as (m: Mat) => {
        maxVal: number;
        maxLoc: { x: number; y: number };
      }
    )(scores);
    if (best.maxVal >= minScore)
      return { x: best.maxLoc.x, y: best.maxLoc.y + top };
  } finally {
    band.delete();
    scores.delete();
    ref.delete();
    src.delete();
  }
}
function occupied(rgb: Uint8Array) {
  let bright = 0,
    bg = 0;
  for (let y = 3; y < 21; y++)
    for (let x = 3; x < 21; x++) {
      const i = (y * 24 + x) * 3,
        r = rgb[i],
        g = rgb[i + 1],
        b = rgb[i + 2];
      if (Math.max(r, g, b) > 65) bright++;
      if (
        (b > r * 1.35 + 6 && b > g * 1.25 + 4) ||
        r > Math.max(g, b) * 1.45 + 7 ||
        g > Math.max(r, b) * 1.35 + 6
      )
        bg++;
    }
  return bright > 26 || bg > 46;
}
// Compare only the interior. Stack counts, borders and favour emblems cover the corners.
function similarity(t: Sample, s: Uint8Array) {
  let xx = 0,
    yy = 0,
    xy = 0,
    sx = 0,
    sy = 0,
    n = 0,
    color = 0;
  for (let y = 2; y < 22; y++)
    for (let x = 2; x < 22; x++) {
      if (
        t.w * t.h === 1 &&
        (y >= 17 || (x < 9 && y < 9) || (x > 15 && y < 8) || (x > 15 && y > 16))
      )
        continue;
      const i = (x + 24 * y) * 3,
        a = t.pixels;
      const l = (a[i] + 2 * a[i + 1] + a[i + 2]) * 0.25,
        r = (s[i] + 2 * s[i + 1] + s[i + 2]) * 0.25;
      if (!t.trained && l < 6) continue;
      sx += l;
      sy += r;
      xx += l * l;
      yy += r * r;
      xy += l * r;
      n++;
      color +=
        Math.abs(a[i] - a[i + 2] - s[i] + s[i + 2]) +
        Math.abs(a[i + 1] - a[i + 2] - s[i + 1] + s[i + 2]);
    }
  if (n < 35) return 0;
  return (
    (n * xy - sx * sy) /
      Math.sqrt(Math.max(1, (n * xx - sx * sx) * (n * yy - sy * sy))) -
    (t.trained ? 0.03 : color / n / 620)
  );
}
function sample(
  cv: CV,
  frame: Mat,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  const src = frame.roi(
    new cv.Rect(Math.round(x), Math.round(y), Math.round(w), Math.round(h)),
  );
  const small = new cv.Mat();
  try {
    cv.resize(src, small, new cv.Size(size, size), 0, 0, cv.INTER_AREA);
    const a = small.data,
      rgb = new Uint8Array(24 * 24 * 3);
    for (let i = 0; i < 576; i++) {
      rgb[i * 3] = a[i * 4];
      rgb[i * 3 + 1] = a[i * 4 + 1];
      rgb[i * 3 + 2] = a[i * 4 + 2];
    }
    return rgb;
  } finally {
    small.delete();
    src.delete();
  }
}
type Mask = boolean[][];
function trim(a: Mask) {
  const rows = a.filter((row) => row.some(Boolean));
  if (!rows.length) return [];
  const used = rows[0].map((_, i) => rows.some((row) => row[i]));
  return rows.map((row) => row.filter((_, i) => used[i]));
}
function digitScore(a: Mask, b: Mask) {
  if (!a.length || !b.length) return 0;
  let good = 0,
    total = 0;
  for (let y = 0; y < 16; y++)
    for (let x = 0; x < 10; x++) {
      const at = (m: Mask) =>
        m[Math.floor(((y + 0.5) * m.length) / 16)][
          Math.floor(((x + 0.5) * m[0].length) / 10)
        ];
      const p = at(a),
        q = at(b);
      if (p || q) total++;
      if (p && q) good++;
    }
  return good / total;
}
function countStack(frame: Mat, x: number, y: number, digits: Mask[]) {
  const rgba = frame.data;
  const mask = Array.from({ length: 18 }, (_, j) =>
    Array.from({ length: 26 }, (_, k) => {
      const off =
        ((Math.round(y) + 3 + j) * frame.cols + Math.round(x) + 3 + k) * 4;
      return Math.min(rgba[off], rgba[off + 1], rgba[off + 2]) > 174;
    }),
  );
  let value = "";
  for (let i = 0; i < 26;) {
    if (!mask.some((row) => row[i])) {
      i++;
      continue;
    }
    const start = i;
    while (i < 26 && mask.some((row) => row[i])) i++;
    const a = trim(mask.map((row) => row.slice(start, i)));
    if (a.length < 9 || i - start < 3) continue;
    if (start > 6 && !value) break;
    const scores = digits
      .map((b, d) => ({ d, v: digitScore(a, b) }))
      .sort((a, b) => b.v - a.v);
    if (scores[0].v < 0.5 || scores[0].v - scores[1].v < 0.035) return 0;
    value += scores[0].d;
  }
  return value ? Number(value) : 1;
}
export function catalog(dir: string) {
  const raw: Template[] = JSON.parse(
    gunzipSync(readFileSync(join(dir, "templates.gz"))).toString(),
  );
  const groups = new Map<string, Sample[]>();
  for (const { rgb, ...t } of raw) {
    const k = t.w + "x" + t.h;
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push({ ...t, pixels: Buffer.from(rgb, "base64") });
  }
  const digits = Array.from({ length: 10 }, (_, i) => {
    const img = read(join(dir, "digits", i + ".png"));
    return trim(
      Array.from({ length: img.height }, (_, y) =>
        Array.from(
          { length: img.width },
          (_, x) => img.data[(y * img.width + x) * 4] > 128,
        ),
      ),
    );
  });
  return { groups, digits };
}
type References = ReturnType<typeof catalog>;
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
) {
  if (
    left < 0 ||
    top < 0 ||
    left + step * cols > frame.cols - 1 ||
    top + step * rows > frame.rows - 1
  )
    return [];
  const boxes = Array.from({ length: cols * rows }, (_, i) => {
    const x = left + (i % cols) * step,
      y = top + Math.floor(i / cols) * step;
    const rgb = sample(cv, frame, x, y, step, step);
    return { x, y, rgb, on: occupied(rgb) };
  });
  const proposals: { ids: number[]; score: number; hit: Hit }[] = [];
  boxes.forEach(({ x, y, rgb, on }, i) => {
    if (!on) return;
    for (const templates of ref.groups.values()) {
      const { w, h } = templates[0];
      if ((i % cols) + w > cols || Math.floor(i / cols) + h > rows) continue;
      const ids = Array.from(
        { length: w * h },
        (_, k) => i + (k % w) + Math.floor(k / w) * cols,
      );
      if (!ids.every((j) => boxes[j].on)) continue;
      const pixels =
        w * h === 1 ? rgb : sample(cv, frame, x, y, step * w, step * h);
      const variants =
        w * h === 1
          ? [
              [-2, 0],
              [-2, -2],
              [0, -2],
              [2, 0],
              [0, 2],
            ]
              .filter(
                ([dx, dy]) =>
                  x + dx >= 0 &&
                  y + dy >= 0 &&
                  x + dx + step < frame.cols &&
                  y + dy + step < frame.rows,
              )
              .map(([dx, dy]) => sample(cv, frame, x + dx, y + dy, step, step))
          : [];
      const best = new Map<string, { t: Sample; score: number }>();
      for (const t of templates) {
        if (unique && !t.unique) continue;
        let score = similarity(t, pixels);
        if (w * h === 1 && score > 0.24) {
          for (const shifted of variants)
            score = Math.max(score, similarity(t, shifted));
        }
        if (score > 0.34 && score > (best.get(t.name)?.score ?? 0))
          best.set(t.name, { t, score });
      }
      const [a, b] = [...best.values()].sort((a, b) => b.score - a.score);
      if (!a || a.score < 0.53 || a.score - (b?.score ?? 0) < 0.055) continue;
      const count = a.t.stack ? countStack(frame, x, y, ref.digits) : 1;
      proposals.push({
        ids,
        score: a.score,
        hit: {
          name: a.t.name,
          x: (x + (step * w) / 2) / frame.cols,
          y: (y + step * 0.16) / frame.rows,
          count,
        },
      });
    }
  });
  const hits: Hit[] = [];
  for (const p of proposals.sort((a, b) => b.score - a.score)) {
    if (p.ids.some((i) => !boxes[i].on)) continue;
    for (const i of p.ids) boxes[i].on = false;
    hits.push(p.hit);
  }
  for (const box of boxes)
    if (box.on)
      hits.push({
        x: (box.x + step / 2) / frame.cols,
        y: (box.y + step * 0.16) / frame.rows,
        count: 0,
        name: "",
      });
  return hits;
}
// The opposite orange corners bound an entire unique, even when it occupies several slots.
function ornament(file: string, opposite: boolean) {
  const img = read(file);
  const points: { x: number; y: number; v: number }[] = [];
  for (let j = 0; j < img.height; j += 2)
    for (let i = 0; i < img.width; i += 2) {
      const n = (j * img.width + i) * 4;
      if (img.data[n + 3] < 120) continue;
      points.push({
        x: Math.round((i - (opposite ? img.width : 0)) * 0.9),
        y: Math.round((j - (opposite ? img.height : 0)) * 0.9),
        v: img.data[n],
      });
    }
  const mean = points.reduce((s, p) => s + p.v, 0) / points.length;
  let norm = 0;
  for (const p of points) {
    p.v -= mean;
    norm += p.v * p.v;
  }
  return (data: Uint8Array, width: number, x: number, y: number) => {
    let sum = 0,
      sq = 0,
      dot = 0;
    for (const p of points) {
      const v = data[4 * ((y + p.y) * width + x + p.x)];
      sum += v;
      sq += v * v;
      dot += p.v * v;
    }
    return (
      dot / Math.sqrt(norm * Math.max(1, sq - (sum * sum) / points.length))
    );
  };
}
function seer(cv: CV, frame: Mat, dir: string, ref: References) {
  const left = ornament(join(dir, "left.png"), false),
    right = ornament(join(dir, "right.png"), true);
  const rgba = frame.data,
    width = frame.cols;
  const found: { x: number; y: number; w: number; h: number; score: number }[] =
    [];
  for (let y = 40; y < frame.rows - 70; y++)
    for (let x = 5; x < width - 70; x++) {
      const i = 4 * (y * width + x);
      if (
        rgba[i] < 110 ||
        rgba[i] < rgba[i + 1] * 1.3 ||
        rgba[i + 1] < rgba[i + 2] * 1.25 ||
        rgba[i + 4] < 85 ||
        rgba[i + width * 4] < 85
      )
        continue;
      const a = left(rgba, width, x, y);
      if (a < 0.63) continue;
      for (let w = 1; w <= 2; w++)
        for (let h = 1; h <= 4; h++) {
          const endX = Math.round(x + w * cell),
            endY = Math.round(y + h * cell);
          if (endX >= width - 6 || endY >= frame.rows - 6) continue;
          let b = 0;
          for (let dx = -4; dx <= 4; dx++)
            for (let dy = -4; dy <= 4; dy++)
              b = Math.max(b, right(rgba, width, endX + dx, endY + dy));
          if (b > 0.6) found.push({ x, y, w, h, score: a + b });
        }
    }
  // Reject isolated inventory items and corners belonging to different grids.
  const aligned = (v: number) => Math.abs(v - Math.round(v / cell) * cell) < 5;
  const accepted: typeof found = [];
  for (const f of found.sort((a, b) => b.score - a.score)) {
    if (
      accepted.some((g) => Math.abs(g.x - f.x) < 32 && Math.abs(g.y - f.y) < 32)
    )
      continue;
    if (
      !found.some(
        (g) =>
          aligned(g.x - f.x) &&
          aligned(g.y - f.y) &&
          Math.hypot(g.x - f.x, g.y - f.y) > 50 &&
          Math.abs(g.x - f.x) < cell * 12 &&
          Math.abs(g.y - f.y) < cell * 10,
      )
    )
      continue;
    accepted.push(f);
  }
  return accepted.map(({ x, y, w, h }) => {
    const result = grid(cv, frame, ref, x, y, w, h, true);
    const hit = result.find(
      (r) =>
        r.name &&
        Math.abs(r.x * width - (x + (cell * w) / 2)) < 5 &&
        Math.abs(r.y * frame.rows - y) < 25,
    );
    return (
      hit ?? {
        name: "",
        count: 0,
        x: (x + (w * cell) / 2) / width,
        y: (y + 12) / frame.rows,
      }
    );
  });
}
export function reward(line: string, names: Map<string, string>) {
  const raw = line.trim().replace(/^[|:._\s]+/, "");
  if (/skill level|grants skill/i.test(raw)) return;
  const match = /^([0-9Il]+)\s*[x×]\s*(.+)$/i.exec(raw);
  const label = (match ? match[2] : raw)
    .toLowerCase()
    .replace(/[^a-z0-9]/g, "");
  const name = names.get(label) ?? names.get(label.replace(/aloy$/, "alloy"));
  if (
    !name &&
    !match &&
    (!/^[A-Za-z][A-Za-z ']+$/.test(raw) || label.length < 5)
  )
    return;
  return {
    name: name ?? "",
    count: match ? Number(match[1].replace(/[Il]/g, "1")) : 1,
  };
}
async function expedition(frame: Mat, ref: References, x: number, y: number) {
  const names = new Map<string, string>();
  for (const group of ref.groups.values())
    for (const item of group)
      names.set(item.name.toLowerCase().replace(/[^a-z0-9]/g, ""), item.name);
  const width = 670,
    height = 724,
    start = x - 493,
    top = y + 62;
  if (start < 0 || start + width > frame.cols) return [];
  const img = new PNG({ width, height });
  const data = frame.data;
  for (let j = 0; j < height; j++)
    for (let i = 0; i < width; i++) {
      const a = ((j + top) * frame.cols + start + i) * 4,
        b = (i + j * width) * 4;
      const black = data[a] < 110 && data[a + 1] < 110 && data[a + 2] < 110;
      img.data.fill(black ? 0 : 255, b, b + 3);
      img.data[b + 3] = 255;
    }
  const unpack = (p: string) =>
    p.replace(/app\.asar([\\/])/, "app.asar.unpacked$1");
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
  try {
    await worker.setParameters({ tessedit_pageseg_mode: PSM.SPARSE_TEXT });
    const { data: result } = await worker.recognize(
      PNG.sync.write(img),
      {},
      { blocks: true },
    );
    const hits: Hit[] = [];
    for (const block of result.blocks ?? [])
      for (const para of block.paragraphs)
        for (const line of para.lines) {
          const { x1, y0, y1 } = line.bbox;
          if (x1 < width - 85 || y0 < 1 || y1 >= height) continue;
          const item = reward(line.text, names);
          if (item)
            hits.push({
              ...item,
              x: Math.min(0.96, (x + 265) / frame.cols),
              y: (top + (y0 + y1) / 2) / frame.rows,
            });
        }
    return hits;
  } finally {
    await worker.terminate();
  }
}
export async function scan(
  image: Buffer,
  dir: string,
  settings: Settings,
  ref: References,
) {
  const cv = await cvModule;
  const src = mat(cv, PNG.sync.read(image)),
    frame = new cv.Mat(),
    gray = new cv.Mat();
  try {
    cv.resize(
      src,
      frame,
      new cv.Size(Math.round((src.cols * 1440) / src.rows), 1440),
      0,
      0,
      cv.INTER_LINEAR,
    );
    cv.cvtColor(frame, gray, cv.COLOR_RGBA2GRAY);
    if (settings.ritual || settings.seer) {
      const a = anchor(cv, gray, join(dir, "ritual.png"), 1061, 0.69);
      if (a && !settings.ritual) return { title: "", hits: [] as Hit[] };
      if (a)
        return {
          title: "Ritual Favours",
          hits: grid(cv, frame, ref, a.x - 30, a.y - 705, 12, 10),
        };
    }
    if (settings.expedition) {
      const a =
        anchor(cv, gray, join(dir, "expedition.png"), 128, 0.63) ??
        anchor(cv, gray, join(dir, "expedition.png"), 128, 0.73, 75) ??
        anchor(cv, gray, join(dir, "expedition.png"), 280, 0.65);
      if (a)
        return {
          title: "Runeshape Combinations",
          hits: await expedition(frame, ref, a.x, a.y),
        };
    }
    if (settings.seer) {
      const hits = seer(cv, frame, dir, ref);
      if (hits.length >= 2) return { title: "Nameless Seer", hits };
    }
    return { title: "", hits: [] as Hit[] };
  } finally {
    src.delete();
    frame.delete();
    gray.delete();
  }
}
