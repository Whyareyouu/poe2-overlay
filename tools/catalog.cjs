// Run with the extracted upstream data directory, see THIRD_PARTY.md.
// Generates a compact binary+JSON gzipped template catalog (version 2)
// with 24x48 grayscale, Sobel edge, alpha mask, and normalized RGB chromaticity
// features, scale/shift variants for omens and currency, learned prototypes,
// omen shape groups, shared-image keys, and tiered-currency metadata.
const fs = require("node:fs");
const path = require("node:path");
const { PNG } = require("pngjs");
const zlib = require("node:zlib");
const cvModule = require("@techstark/opencv-js");

const W = 24;
const H = 48;
const PIXELS = W * H; // 1152
const ALPHA_VISIBLE = 80;
const DARK_SUM = 100;
const EDGE_SCALE = 6; // maps |gx|+|gy| in [0..1530] into [0..255]

const OMEN_VARIANTS = [
  [1.0, 0.0, 0.0],
  [0.96, -0.025, 0.0],
  [0.96, -0.025, -0.025],
  [0.78, 0.0, 0.0],
];
const CURRENCY_VARIANTS = [
  [1.0, 0.0, 0.0],
  [0.78, 0.0, 0.0],
];

// Tiered currencies sharing identical base artwork in PoE 2, distinguished in-game
// by bottom-right Roman numeral marks: base (none, tier 1), Greater ("II", tier 2),
// Perfect ("III", tier 3).
const TIERED_BASES = new Set([
  "Exalted Orb",
  "Chaos Orb",
  "Regal Orb",
  "Orb of Augmentation",
  "Orb of Transmutation",
]);

function tieredMeta(name) {
  if (TIERED_BASES.has(name)) return { tierFamily: name, tier: 1 };
  if (name.startsWith("Greater ")) {
    const base = name.slice("Greater ".length);
    if (TIERED_BASES.has(base)) return { tierFamily: base, tier: 2 };
  }
  if (name.startsWith("Perfect ")) {
    const base = name.slice("Perfect ".length);
    if (TIERED_BASES.has(base)) return { tierFamily: base, tier: 3 };
  }
  return {};
}

function cornerOfOneCell(w, h, x, y) {
  return w === 1 && h === 1 && ((x < 8 && y < 15) || (x > 15 && y > 31));
}

function fitToSlot(cv, rgba, slotW, slotH) {
  const slot = slotW / slotH;
  const art = rgba.cols / rgba.rows;
  let width = rgba.cols;
  let height = rgba.rows;
  if (art < slot * 0.9) width = Math.round(rgba.rows * slot);
  else if (art > slot * 1.1) height = Math.round(rgba.cols / slot);
  const canvas = new cv.Mat(height, width, cv.CV_8UC4, new cv.Scalar(0, 0, 0, 0));
  const ox = Math.floor((width - rgba.cols) / 2);
  const oy = Math.floor((height - rgba.rows) / 2);
  const roi = canvas.roi(new cv.Rect(ox, oy, rgba.cols, rgba.rows));
  rgba.copyTo(roi);
  roi.delete();
  return canvas;
}

function describeRgba(cv, rgba, slotW, slotH) {
  // Premultiply RGB by alpha on the canvas before resizing, matching Recognizer.cs.
  const premul = new cv.Mat(rgba.rows, rgba.cols, cv.CV_8UC4);
  const srcData = rgba.data;
  const dstData = premul.data;
  for (let i = 0; i < srcData.length; i += 4) {
    const a = srcData[i + 3];
    const op = a / 255;
    dstData[i] = Math.floor(srcData[i] * op);
    dstData[i + 1] = Math.floor(srcData[i + 1] * op);
    dstData[i + 2] = Math.floor(srcData[i + 2] * op);
    dstData[i + 3] = a;
  }

  const resized = new cv.Mat();
  const grayMat = new cv.Mat();
  const gx = new cv.Mat();
  const gy = new cv.Mat();
  try {
    cv.resize(premul, resized, new cv.Size(W, H), 0, 0, cv.INTER_AREA);
    cv.cvtColor(resized, grayMat, cv.COLOR_RGBA2GRAY);
    cv.Sobel(grayMat, gx, cv.CV_32F, 1, 0, 3);
    cv.Sobel(grayMat, gy, cv.CV_32F, 0, 1, 3);

    const gray = Buffer.allocUnsafe(PIXELS);
    const edge = Buffer.allocUnsafe(PIXELS);
    const mask = Buffer.allocUnsafe(PIXELS);
    const color = Buffer.alloc(PIXELS * 3);

    const gData = grayMat.data;
    const gxData = gx.data32F;
    const gyData = gy.data32F;
    const rData = resized.data;

    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        const i = y * W + x;
        gray[i] = gData[i];
        const eVal = Math.abs(gxData[i]) + Math.abs(gyData[i]);
        edge[i] = Math.min(255, Math.round(eVal / EDGE_SCALE));

        const off = i * 4;
        const a = rData[off + 3];
        mask[i] =
          a > ALPHA_VISIBLE &&
          x > 1 &&
          x < W - 2 &&
          y > 1 &&
          y < H - 2 &&
          !cornerOfOneCell(slotW, slotH, x, y)
            ? a
            : 0;

        const r = rData[off];
        const g = rData[off + 1];
        const b = rData[off + 2];
        const sum = r + g + b;
        if (sum >= DARK_SUM) {
          color[i * 3] = Math.round((r / sum) * 255);
          color[i * 3 + 1] = Math.round((g / sum) * 255);
          color[i * 3 + 2] = Math.round((b / sum) * 255);
        }
      }
    }
    return { gray, edge, mask, color };
  } finally {
    gy.delete();
    gx.delete();
    grayMat.delete();
    resized.delete();
    premul.delete();
  }
}

async function main() {
  const dir = process.argv[2];
  if (!dir) {
    console.error("Usage: node tools/catalog.cjs <path-to-poe2pricer-data>");
    process.exit(1);
  }
  const cv = await cvModule;
  const read = (f) => fs.readFileSync(path.join(dir, f));
  const { items, version } = JSON.parse(read("catalog/catalog.json"));
  const model = JSON.parse(read("catalog/recognition-model.json"));
  if (model.catalogVersion !== version) throw Error("catalog mismatch");

  // Compute omen shape groups from art paths (e.g. VoodooOmens1..4 with >1 member).
  const omenCounts = new Map();
  const omenTagOf = (art) => {
    const m = /\/(VoodooOmens\d+)[A-Za-z]*$/.exec(art || "");
    return m ? m[1] : undefined;
  };
  for (const item of items) {
    const tag = omenTagOf(item.art);
    if (tag) omenCounts.set(tag, (omenCounts.get(tag) ?? 0) + 1);
  }

  // Assign short numeric image IDs to preserve identical-artwork grouping compactly.
  const imgIds = new Map();
  const imgIdOf = (img) => {
    if (!imgIds.has(img)) imgIds.set(img, imgIds.size + 1);
    return imgIds.get(img);
  };

  const entries = [];
  const chunks = [];
  const blobOffset = new Map();
  let byteOffset = 0;

  function pushTemplate(meta, gray, edge, color, mask, blobKey) {
    let offset = blobKey ? blobOffset.get(blobKey) : undefined;
    if (offset === undefined) {
      offset = byteOffset;
      if (blobKey) blobOffset.set(blobKey, offset);
      chunks.push(gray, edge, color);
      byteOffset += gray.length + edge.length + color.length;
      if (mask) {
        chunks.push(mask);
        byteOffset += mask.length;
      }
    }
    entries.push({ ...meta, offset });
  }

  const byId = new Map(items.map((i) => [i.id, i]));

  for (const item of items) {
    if (item.width > 2 || item.height > 4) continue;
    const omenTag = omenTagOf(item.art);
    const omenGroup =
      omenTag && (omenCounts.get(omenTag) ?? 0) > 1 ? omenTag : undefined;
    const tiered = tieredMeta(item.nameEn);
    const imgId = imgIdOf(item.image);

    const variants = item.id.startsWith("Omen_")
      ? OMEN_VARIANTS
      : item.kind === "currency" && item.width === 1 && item.height === 1
        ? CURRENCY_VARIANTS
        : [[1.0, 0.0, 0.0]];

    let fitted = null;
    for (let vi = 0; vi < variants.length; vi++) {
      const [scale, shiftX, shiftY] = variants[vi];
      const blobKey = `${imgId}:${item.width}x${item.height}:${scale}:${shiftX}:${shiftY}`;
      if (blobOffset.has(blobKey)) {
        pushTemplate(
          {
            id: item.id,
            name: item.nameEn,
            w: item.width,
            h: item.height,
            unique: item.kind === "unique",
            stack: (item.maxStackSize ?? 0) > 1,
            trained: false,
            img: imgId,
            ...(omenGroup ? { omenGroup } : {}),
            ...tiered,
          },
          null,
          null,
          null,
          null,
          blobKey,
        );
        continue;
      }
      if (!fitted) {
        const png = PNG.sync.read(read("catalog/" + item.image));
        const loaded = cv.matFromImageData({
          data: new Uint8ClampedArray(png.data),
          width: png.width,
          height: png.height,
        });
        fitted = fitToSlot(cv, loaded, item.width, item.height);
        loaded.delete();
      }
      let target = fitted;
      let warped = null;
      if (scale !== 1.0 || shiftX !== 0.0 || shiftY !== 0.0) {
        warped = new cv.Mat(
          fitted.rows,
          fitted.cols,
          cv.CV_8UC4,
          new cv.Scalar(0, 0, 0, 0),
        );
        const affine = cv.matFromArray(2, 3, cv.CV_64F, [
          scale,
          0,
          fitted.cols * ((1 - scale) / 2 + shiftX),
          0,
          scale,
          fitted.rows * ((1 - scale) / 2 + shiftY),
        ]);
        cv.warpAffine(
          fitted,
          warped,
          affine,
          new cv.Size(fitted.cols, fitted.rows),
          cv.INTER_LINEAR,
          cv.BORDER_CONSTANT,
          new cv.Scalar(0, 0, 0, 0),
        );
        affine.delete();
        target = warped;
      }
      const { gray, edge, mask, color } = describeRgba(
        cv,
        target,
        item.width,
        item.height,
      );
      if (warped) warped.delete();
      pushTemplate(
        {
          id: item.id,
          name: item.nameEn,
          w: item.width,
          h: item.height,
          unique: item.kind === "unique",
          stack: (item.maxStackSize ?? 0) > 1,
          trained: false,
          img: imgId,
          ...(omenGroup ? { omenGroup } : {}),
          ...tiered,
        },
        gray,
        edge,
        color,
        mask,
        blobKey,
      );
    }
    if (fitted) fitted.delete();
  }

  for (const p of model.prototypes) {
    const item = byId.get(p.catalogId);
    if (!item || p.columns > 2 || p.rows > 4) continue;
    const omenTag = omenTagOf(item.art);
    const omenGroup =
      omenTag && (omenCounts.get(omenTag) ?? 0) > 1 ? omenTag : undefined;
    const tiered = tieredMeta(item.nameEn);
    const imgId = imgIdOf(item.image);

    const gray = Buffer.allocUnsafe(PIXELS);
    const edge = Buffer.allocUnsafe(PIXELS);
    const color = Buffer.alloc(PIXELS * 3);
    for (let i = 0; i < PIXELS; i++) {
      gray[i] = Math.max(0, Math.min(255, Math.round(p.gray[i])));
      edge[i] = Math.max(0, Math.min(255, Math.round(p.edge[i] / EDGE_SCALE)));
      // Prototype color in recognition-model.json is stored in OpenCV BGR order; convert to RGB.
      const b = p.color[i * 3];
      const g = p.color[i * 3 + 1];
      const r = p.color[i * 3 + 2];
      if (b + g + r >= 0.5) {
        color[i * 3] = Math.max(0, Math.min(255, Math.round(r * 255)));
        color[i * 3 + 1] = Math.max(0, Math.min(255, Math.round(g * 255)));
        color[i * 3 + 2] = Math.max(0, Math.min(255, Math.round(b * 255)));
      }
    }
    pushTemplate(
      {
        id: item.id,
        name: item.nameEn,
        w: p.columns,
        h: p.rows,
        unique: item.kind === "unique",
        stack: (item.maxStackSize ?? 0) > 1,
        trained: true,
        img: imgId,
        ...(omenGroup ? { omenGroup } : {}),
        ...tiered,
      },
      gray,
      edge,
      color,
      null,
    );
  }

  const headerBuf = Buffer.from(
    JSON.stringify({
      version: 2,
      w: W,
      h: H,
      edgeScale: EDGE_SCALE,
      entries,
    }),
    "utf8",
  );
  const magic = Buffer.from("WLTM");
  const lenBuf = Buffer.allocUnsafe(4);
  lenBuf.writeUInt32LE(headerBuf.length, 0);
  const payload = Buffer.concat([magic, lenBuf, headerBuf, ...chunks]);
  const compressed = zlib.gzipSync(payload, { level: 9 });
  fs.writeFileSync("data/templates.gz", compressed);
  console.log(
    `Generated data/templates.gz: ${entries.length} templates (${model.prototypes.length} trained), raw ${(payload.length / 1024 / 1024).toFixed(2)} MB, gzip ${(compressed.length / 1024 / 1024).toFixed(2)} MB`,
  );
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
