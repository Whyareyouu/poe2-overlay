import { test, expect } from "vitest";
import { PNG } from "pngjs";
import { catalog, scan, cell, reward } from "../electron/vision";
import { readFileSync } from "node:fs";
import { defaults } from "../src/model";
const ref = catalog("data");
function scene(w = 2560, h = 1440) {
  const img = new PNG({ width: w, height: h });
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
  return img;
}
function draw(img: PNG, name: string, x: number, y: number, scale = 1) {
  const t = [...ref.groups.values()].flat().find((t) => t.name === name)!;
  const w = Math.round(cell * t.w * scale),
    h = Math.round(cell * t.h * scale);
  for (let j = 0; j < h; j++)
    for (let i = 0; i < w; i++) {
      const a = ((y + j) * img.width + x + i) * 4;
      const b = (Math.floor((j * 24) / h) * 24 + Math.floor((i * 24) / w)) * 3;
      for (let k = 0; k < 3; k++)
        img.data[a + k] = t.pixels[b + k] || (k === 2 ? 53 : 8);
    }
}
function paste(img: PNG, path: string, x: number, y: number) {
  const a = PNG.sync.read(readFileSync(path));
  PNG.bitblt(a, img, 0, 0, a.width, a.height, x, y);
}
test("Ritual grid, stack, disabled scan and click positions", async () => {
  const img = scene();
  paste(img, "data/ritual.png", 890, 1061);
  draw(img, "Divine Orb", 860, 356);
  draw(img, "Exalted Orb", 930, 356);
  paste(img, "data/digits/3.png", 864, 359);
  const buffer = PNG.sync.write(img);
  const { hits, title } = await scan(buffer, "data", defaults, ref);
  expect(title).toBe("Ritual Favours");
  expect(hits[0].name).toBe("Divine Orb");
  expect(hits[1].name).toBe("");
  expect(hits[0].count).toBe(3);
  expect(hits[0].x).toBeCloseTo(895 / 2560, 3);
  expect(
    (await scan(buffer, "data", { ...defaults, ritual: false }, ref)).hits,
  ).toEqual([]);
});
function corner(
  img: PNG,
  file: string,
  x: number,
  y: number,
  scale: number,
  right: boolean,
) {
  const art = PNG.sync.read(readFileSync(file));
  for (let i = 0; i < art.width; i++)
    for (let j = 0; j < art.height; j++) {
      const src = (j * art.width + i) * 4;
      if (art.data[src + 3] < 100) continue;
      const px = x + Math.round((i - (right ? art.width : 0)) * 0.9 * scale),
        py = y + Math.round((j - (right ? art.height : 0)) * 0.9 * scale);
      img.data.set(art.data.subarray(src, src + 4), (py * img.width + px) * 4);
    }
}
test.each([1, 0.75])("unique shop at %s scale", async (scale) => {
  const img = scene(2560 * scale, 1440 * scale);
  for (const [name, x, w, h] of [
    ["Doomgate", 200, 2, 4],
    ["Dusk Vigil", 340, 1, 4],
    ["Headhunter", 480, 2, 1],
  ] as const) {
    draw(img, name, x * scale, 300 * scale, scale);
    corner(img, "data/left.png", x * scale, 300 * scale, scale, false);
    corner(
      img,
      "data/right.png",
      Math.round((x + w * cell) * scale),
      Math.round((300 + h * cell) * scale),
      scale,
      true,
    );
  }
  const r = await scan(PNG.sync.write(img), "data", defaults, ref);
  expect(r.title).toBe("Nameless Seer");
  expect(r.hits.map((h) => h.name)).toContain("Doomgate");
});
test("expedition rows keep counts, reject skills and unknown rewards", () => {
  const names = new Map([["celestialalloy", "Celestial Alloy"]]);
  expect(reward("3x Celestial Alloy", names)).toEqual({
    count: 3,
    name: "Celestial Alloy",
  });
  expect(reward("1x Celestial A loy", names)?.name).toBe("Celestial Alloy");
  expect(reward("2x Mystery", names)?.name).toBe("");
  expect(reward("Skill Level 20: Fire", names)).toBeUndefined();
});
test("expedition anchor and local OCR", async () => {
  const img = scene();
  paste(img, "data/expedition.png", 563, 128);
  const r = await scan(PNG.sync.write(img), "data", defaults, ref);
  expect(r.title).toBe("Runeshape Combinations");
  expect(r.hits).toEqual([]);
});
test("unrelated window has no results", async () => {
  expect(
    (await scan(PNG.sync.write(scene(1920, 1080)), "data", defaults, ref)).hits,
  ).toEqual([]);
});
