// Run with the extracted upstream data directory, see THIRD_PARTY.md.
const fs = require("node:fs"),
  path = require("node:path"),
  { PNG } = require("pngjs"),
  zlib = require("node:zlib");
const dir = process.argv[2];
const read = (f) => fs.readFileSync(path.join(dir, f));
const { items, version } = JSON.parse(read("catalog/catalog.json"));
const model = JSON.parse(read("catalog/recognition-model.json"));
if (model.catalogVersion !== version) throw Error("catalog mismatch");
const templates = [];
function add(item, rgb, trained = false) {
  templates.push({
    name: item.nameEn,
    w: item.width,
    h: item.height,
    unique: item.kind === "unique",
    stack: (item.maxStackSize ?? 0) > 1,
    rgb: rgb.toString("base64"),
    trained,
  });
}
for (const item of items) {
  if (item.width > 2 || item.height > 4) continue;
  const {
    width: w,
    height: h,
    data,
  } = PNG.sync.read(read("catalog/" + item.image));
  const ratio = item.width / item.height;
  const W = Math.max(w, h * ratio),
    H = Math.max(h, w / ratio);
  const rgb = Buffer.alloc(24 * 24 * 3);
  for (let y = 0; y < 24; y++)
    for (let x = 0; x < 24; x++)
      for (let k = 0; k < 3; k++) {
        let sum = 0;
        for (let dy = 0; dy < 4; dy++)
          for (let dx = 0; dx < 4; dx++) {
            const a = Math.floor(((x + (dx + 0.5) / 4) * W) / 24 - (W - w) / 2),
              b = Math.floor(((y + (dy + 0.5) / 4) * H) / 24 - (H - h) / 2);
            if (a >= 0 && a < w && b >= 0 && b < h)
              sum +=
                (data[(a + b * w) * 4 + k] * data[(a + b * w) * 4 + 3]) / 255;
          }
        rgb[(x + y * 24) * 3 + k] = Math.round(sum / 16);
      }
  add(item, rgb);
}
for (const p of model.prototypes) {
  const item = items.find((i) => i.id === p.catalogId);
  if (!item) continue;
  const rgb = Buffer.alloc(24 * 24 * 3);
  for (let i = 0; i < 576; i++)
    for (let k = 0; k < 3; k++)
      rgb[3 * i + k] =
        (p.gray[Math.floor(i / 24) * 48 + (i % 24)] +
          p.gray[Math.floor(i / 24) * 48 + (i % 24) + 24]) /
        2;
  add({ ...item, width: p.columns, height: p.rows }, rgb, true);
}
fs.writeFileSync("data/templates.gz", zlib.gzipSync(JSON.stringify(templates)));
console.log(templates.length);
