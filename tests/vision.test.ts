import { afterAll, test, expect } from "vitest";
import { PNG } from "pngjs";
import {
  catalog,
  closeOcrWorker,
  scan,
  cell,
  reward,
} from "../electron/vision";
import { readFileSync } from "node:fs";
import { defaults } from "../src/model";

const ref = catalog("data");

afterAll(async () => {
  await closeOcrWorker();
});

function scene(w = 2560, h = 1440) {
  const img = new PNG({ width: w, height: h });
  for (let i = 3; i < img.data.length; i += 4) img.data[i] = 255;
  return img;
}

// Reconstruct realistic RGB pixels from a v2 24x48 template (gray + chromaticity + alpha mask)
// onto PoE 2's dark-blue cell ground (14, 14, 55), optionally desaturated (greyed-out unaffordable).
function draw(
  img: PNG,
  name: string,
  x: number,
  y: number,
  scale = 1,
  greyed = false,
) {
  const t = ref.byName.get(name)!;
  expect(t, `template missing: ${name}`).toBeTruthy();
  const w = Math.round(cell * t.w * scale);
  const h = Math.round(cell * t.h * scale);
  const x0 = Math.round(x);
  const y0 = Math.round(y);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const a = ((y0 + j) * img.width + x0 + i) * 4;
      const sx = Math.min(23, Math.floor((i * 24) / w));
      const sy = Math.min(47, Math.floor((j * 48) / h));
      const p = sy * 24 + sx;
      const alpha = t.mask[p] / 255;
      const lum = t.gray[p];
      let r = lum;
      let g = lum;
      let b = lum;
      if (!greyed) {
        const cr = t.color[p * 3];
        const cg = t.color[p * 3 + 1];
        const cb = t.color[p * 3 + 2];
        const csum = cr + cg + cb;
        if (csum >= 128) {
          const lumDen = 0.299 * cr + 0.587 * cg + 0.114 * cb;
          const k = lumDen > 1 ? lum / lumDen : 1;
          r = Math.min(255, Math.round(cr * k));
          g = Math.min(255, Math.round(cg * k));
          b = Math.min(255, Math.round(cb * k));
        }
      }
      const bgR = greyed ? 22 : 14;
      const bgG = greyed ? 22 : 14;
      const bgB = greyed ? 26 : 55;
      img.data[a] = Math.round(r * alpha + bgR * (1 - alpha));
      img.data[a + 1] = Math.round(g * alpha + bgG * (1 - alpha));
      img.data[a + 2] = Math.round(b * alpha + bgB * (1 - alpha));
      img.data[a + 3] = 255;
    }
  }
}

function paste(img: PNG, path: string, x: number, y: number) {
  const a = PNG.sync.read(readFileSync(path));
  PNG.bitblt(a, img, 0, 0, a.width, a.height, Math.round(x), Math.round(y));
}

function corner(
  img: PNG,
  file: string,
  x: number,
  y: number,
  scale: number,
  right: boolean,
  dim = 1,
) {
  const art = PNG.sync.read(readFileSync(file));
  for (let i = 0; i < art.width; i++) {
    for (let j = 0; j < art.height; j++) {
      const src = (j * art.width + i) * 4;
      if (art.data[src + 3] < 100) continue;
      const px =
        Math.round(x) + Math.round((i - (right ? art.width : 0)) * 0.9 * scale);
      const py =
        Math.round(y) + Math.round((j - (right ? art.height : 0)) * 0.9 * scale);
      if (px < 0 || py < 0 || px >= img.width || py >= img.height) continue;
      const dst = (py * img.width + px) * 4;
      img.data[dst] = Math.round(art.data[src] * dim);
      img.data[dst + 1] = Math.round(art.data[src + 1] * dim);
      img.data[dst + 2] = Math.round(art.data[src + 2] * dim);
      img.data[dst + 3] = 255;
    }
  }
}

function drawRomanBars(
  img: PNG,
  cellX: number,
  cellY: number,
  count: 2 | 3,
) {
  // Draw crisp white-on-dark-outline vertical bars in bottom-right corner like PoE 2 "II" / "III".
  const barW = 2;
  const barH = 11;
  const gap = 3;
  const totalW = count * barW + (count - 1) * gap;
  const xStart = Math.round(cellX + cell - 6 - totalW);
  const yStart = Math.round(cellY + cell - 19);
  for (let y = yStart - 2; y < yStart + barH + 2; y++) {
    for (let x = xStart - 2; x < xStart + totalW + 2; x++) {
      const o = (y * img.width + x) * 4;
      img.data[o] = 12;
      img.data[o + 1] = 12;
      img.data[o + 2] = 18;
    }
  }
  for (let b = 0; b < count; b++) {
    const bx = xStart + b * (barW + gap);
    for (let y = yStart; y < yStart + barH; y++) {
      for (let x = bx; x < bx + barW; x++) {
        const o = (y * img.width + x) * 4;
        img.data[o] = 238;
        img.data[o + 1] = 238;
        img.data[o + 2] = 238;
      }
    }
  }
}

test("Ritual grid, stack counts, tiered currencies, greyed omens, controller mode, and disabled scan", async () => {
  const img = scene();
  paste(img, "data/ritual.png", 890, 1061);
  // (0,0) Divine Orb x3 with bright art nearby (verifies stack reader doesn't fail to count=0)
  draw(img, "Divine Orb", 860, 356);
  paste(img, "data/digits/3.png", 864, 359);
  // (1,0) Exalted Orb (base, no tier mark)
  draw(img, "Exalted Orb", 860 + cell, 356);
  // (2,0) Greater Exalted Orb ("II" mark)
  draw(img, "Exalted Orb", 860 + 2 * cell, 356);
  drawRomanBars(img, 860 + 2 * cell, 356, 2);
  // (3,0) Perfect Exalted Orb ("III" mark)
  draw(img, "Exalted Orb", 860 + 3 * cell, 356);
  drawRomanBars(img, 860 + 3 * cell, 356, 3);
  // (4,0) Colored shape-group Omen -> exact match
  draw(img, "Omen of Sinistral Exaltation", 860 + 4 * cell, 356, 1, false);
  // (5,0) Greyed-out shape-group Omen -> flagged "!" instead of wrong guess
  draw(img, "Omen of Sinistral Exaltation", 860 + 5 * cell, 356, 1, true);

  const buffer = PNG.sync.write(img);
  const { hits, title } = await scan(buffer, "data", defaults, ref);
  expect(title).toBe("Ritual Favours");

  const byCol = (c: number) =>
    hits.find((h) => Math.abs(h.x * 2560 - (860 + (c + 0.5) * cell)) < 12);

  expect(byCol(0)).toMatchObject({ name: "Divine Orb", count: 3 });
  expect(byCol(0)!.x).toBeCloseTo(895 / 2560, 3);
  expect(byCol(1)).toMatchObject({ name: "Exalted Orb", count: 1 });
  expect(byCol(2)).toMatchObject({ name: "Greater Exalted Orb", count: 1 });
  expect(byCol(3)).toMatchObject({ name: "Perfect Exalted Orb", count: 1 });
  expect(byCol(4)).toMatchObject({
    name: "Omen of Sinistral Exaltation",
    count: 1,
  });
  expect(byCol(5)).toMatchObject({ name: "", mark: "!" });

  expect(
    (await scan(buffer, "data", { ...defaults, ritual: false }, ref)).hits,
  ).toEqual([]);

  // Controller UI Ritual grid sits 55px lower (anchor y=1117, grid top y=411).
  const ctrl = scene();
  paste(ctrl, "data/ritual.png", 891, 1117);
  draw(ctrl, "Divine Orb", 860, 411);
  const ctrlRes = await scan(PNG.sync.write(ctrl), "data", defaults, ref);
  expect(ctrlRes.title).toBe("Ritual Favours");
  expect(ctrlRes.hits.map((h) => h.name)).toContain("Divine Orb");
});

test("War Spoils scans all 12 rows and keeps separate prices for identical weapons", async () => {
  const img = scene();
  // Off-centre panel, with the supplied screenshot's title and grid offsets.
  paste(img, "data/war-spoils.png", 420, 251);
  const left = 71;
  const top = 307;
  draw(img, "Hoghunt", left, top);
  draw(img, "Hoghunt", left, top + 4 * cell);
  draw(img, "Chober Chaber", left + 2 * cell, top + 8 * cell);
  draw(img, "Divine Orb", left + 11 * cell, top + 11 * cell);
  draw(img, "Chaos Orb", left + 12 * cell, top);
  const buffer = PNG.sync.write(img);
  const result = await scan(
    buffer,
    "data",
    { ...defaults, ritual: false, seer: false },
    ref,
  );
  expect(result.title).toBe("War Spoils");
  expect(result.hits.map((h) => h.name)).toEqual([
    "Hoghunt",
    "Hoghunt",
    "Chober Chaber",
    "Divine Orb",
  ]);
  expect(result.hits[0].y * img.height).toBeCloseTo(top + Math.round(4 * cell) - 15);
  expect(result.hits[1].y * img.height).toBeCloseTo(top + Math.round(8 * cell) - 15);
  expect(result.hits[2].x).toBeCloseTo((left + 3 * cell) / img.width, 3);
  expect(result.hits[2].y).toBeCloseTo((top + 12 * cell - 15) / img.height, 3);

  const disabled = await scan(
    buffer,
    "data",
    { ...defaults, warSpoils: false },
    ref,
  );
  expect(disabled).toEqual({ title: "", hits: [] });
});

test("Ritual occluder hides items covered by tooltip without phantom matches", async () => {
  const img = scene();
  paste(img, "data/ritual.png", 890, 1061);
  draw(img, "Divine Orb", 860, 356);
  draw(img, "Chaos Orb", 860 + 4 * cell, 356);
  // Draw a currency tooltip header right over cell (0,0) covering Divine Orb.
  const tipLeft = PNG.sync.read(
    readFileSync("data/ui/tooltip-header-currency-left.png"),
  );
  const tipRight = PNG.sync.read(
    readFileSync("data/ui/tooltip-header-currency-right.png"),
  );
  // Scale tooltip caps by 0.90 to match PoE 2 rendering at 1440p.
  const drawScaled = (src: PNG, dx: number, dy: number, s = 0.9) => {
    const w = Math.round(src.width * s);
    const h = Math.round(src.height * s);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const sx = Math.min(src.width - 1, Math.floor(x / s));
        const sy = Math.min(src.height - 1, Math.floor(y / s));
        const so = (sy * src.width + sx) * 4;
        const dst = ((dy + y) * img.width + (dx + x)) * 4;
        img.data[dst] = src.data[so];
        img.data[dst + 1] = src.data[so + 1];
        img.data[dst + 2] = src.data[so + 2];
        img.data[dst + 3] = 255;
      }
    }
  };
  drawScaled(tipLeft, 820, 320);
  drawScaled(tipRight, 1020, 320);
  // Dark tooltip body covering cell (0,0) and (1,0), ending with bright bottom border at y=470.
  for (let y = 365; y < 470; y++) {
    for (let x = 821; x < 1055; x++) {
      const o = (y * img.width + x) * 4;
      img.data[o] = 4;
      img.data[o + 1] = 4;
      img.data[o + 2] = 4;
    }
  }
  for (let x = 821; x < 1055; x++) {
    const o = (470 * img.width + x) * 4;
    img.data[o] = 80;
    img.data[o + 1] = 80;
    img.data[o + 2] = 80;
  }

  const res = await scan(PNG.sync.write(img), "data", defaults, ref);
  expect(res.title).toBe("Ritual Favours");
  expect(res.hits.map((h) => h.name)).toContain("Chaos Orb");
  expect(res.hits.map((h) => h.name)).not.toContain("Divine Orb");
});

test.each([1, 0.75])(
  "unique shop (Nameless Seer) at %s scale including dimmed uniques",
  async (scale) => {
    const img = scene(Math.round(2560 * scale), Math.round(1440 * scale));
    for (const [name, x, w, h, dim] of [
      ["Doomgate", 200, 2, 4, 1],
      ["Dusk Vigil", 340, 1, 4, 0.65],
      ["Headhunter", 480, 2, 1, 1],
    ] as const) {
      draw(img, name, x * scale, 300 * scale, scale, dim < 1);
      corner(img, "data/left.png", x * scale, 300 * scale, scale, false, dim);
      corner(
        img,
        "data/right.png",
        Math.round((x + w * cell) * scale),
        Math.round((300 + h * cell) * scale),
        scale,
        true,
        dim,
      );
    }
    const r = await scan(PNG.sync.write(img), "data", defaults, ref);
    expect(r.title).toBe("Nameless Seer");
    const names = r.hits.map((h) => h.name);
    expect(names).toContain("Doomgate");
    expect(names).toContain("Dusk Vigil");
    expect(names).toContain("Headhunter");
  },
);

test("ultrawide 32:9 back-projects Ritual coordinates to full client width", async () => {
  const img = scene(5120, 1440);
  // Centered 2.4:1 game viewport (width 3456) starts at x = (5120 - 3456) / 2 = 832.
  const cropX = Math.floor((5120 - Math.round(1440 * 2.4)) / 2);
  paste(img, "data/ritual.png", cropX + 890, 1061);
  draw(img, "Divine Orb", cropX + 860, 356);
  const res = await scan(PNG.sync.write(img), "data", defaults, ref);
  expect(res.title).toBe("Ritual Favours");
  expect(res.hits[0].name).toBe("Divine Orb");
  expect(res.hits[0].x).toBeCloseTo((cropX + 860 + cell / 2) / 5120, 3);
});

test("expedition rows fuzzy-match OCR typos, keep counts, guard levels, and surface fixed notes", () => {
  const names = new Map([
    ["celestialalloy", "Celestial Alloy"],
    ["sovereignalloy", "Sovereign Alloy"],
    ["uncutskillgemlevel19", "Uncut Skill Gem (Level 19)"],
    ["uncutskillgemlevel20", "Uncut Skill Gem (Level 20)"],
  ]);
  expect(reward("3x Celestial Alloy", names)).toEqual({
    count: 3,
    name: "Celestial Alloy",
  });
  expect(reward("1x Celestial A loy", names)?.name).toBe("Celestial Alloy");
  expect(reward("lx Sovereign Allov", names)).toEqual({
    count: 1,
    name: "Sovereign Alloy",
  });
  expect(reward("lOx Celestial A1loy", names)).toEqual({
    count: 10,
    name: "Celestial Alloy",
  });
  // Level mismatch must NOT fuzzy-match another level!
  expect(reward("1x Uncut Skill Gem (Level 18)", names)?.name).toBe("");
  expect(reward("1x Uncut Skill Gem (Level 20)", names)?.name).toBe(
    "Uncut Skill Gem (Level 20)",
  );
  expect(reward("Unique Belt", names)).toEqual({
    count: 1,
    name: "",
    note: "Headhunter!",
  });
  expect(reward("5x Random Currency", names)).toEqual({
    count: 5,
    name: "",
    note: "5 Mirrors",
  });
  expect(reward("2x Mystery", names)?.name).toBe("");
  expect(reward("Skill Level 20: Fire", names)).toBeUndefined();
});

test("expedition anchor supports both keyboard and controller layouts", async () => {
  const kb = scene();
  paste(kb, "data/expedition.png", 563, 128);
  const rKb = await scan(PNG.sync.write(kb), "data", defaults, ref);
  expect(rKb.title).toBe("Runeshape Combinations");
  expect(rKb.hits).toEqual([]);

  const ctrl = scene();
  paste(ctrl, "data/expedition.png", 560, 280);
  const rCtrl = await scan(PNG.sync.write(ctrl), "data", defaults, ref);
  expect(rCtrl.title).toBe("Runeshape Combinations");
  expect(rCtrl.hits).toEqual([]);
});

test("general vendor with InventoryPanel scans mixed currency/uniques on left and ignores right inventory", async () => {
  const img = scene();
  // Paste two keyboard InventoryPanel art pieces at origin (1620, 94) scaled by 0.90.
  const pasteScaled = (file: string, dx: number, dy: number, s = 0.9) => {
    const src = PNG.sync.read(readFileSync(file));
    const w = Math.round(src.width * s);
    const h = Math.round(src.height * s);
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        const sx = Math.min(src.width - 1, Math.floor(x / s));
        const sy = Math.min(src.height - 1, Math.floor(y / s));
        const so = (sy * src.width + sx) * 4;
        const dst = ((dy + y) * img.width + (dx + x)) * 4;
        img.data[dst] = src.data[so];
        img.data[dst + 1] = src.data[so + 1];
        img.data[dst + 2] = src.data[so + 2];
        img.data[dst + 3] = 255;
      }
    }
  };
  const invX = 1620;
  const invY = 94;
  pasteScaled("data/ui/inventory-left-statue.png", invX, invY + Math.round(470 * 0.9));
  pasteScaled(
    "data/ui/inventory-right-statue.png",
    invX + Math.round(790 * 0.9),
    invY + Math.round(420 * 0.9),
  );

  // Vendor grid on the left side: 1 unique + 2 currency items (like Tujen/Dannig/NPC vendor).
  const gx = 120;
  const gy = 260;
  draw(img, "Headhunter", gx, gy);
  corner(img, "data/left.png", gx, gy, 1, false);
  corner(img, "data/right.png", gx + 2 * cell, gy + cell, 1, true);
  draw(img, "Divine Orb", gx + 2 * cell, gy);
  draw(img, "Omen of Whittling", gx + 3 * cell, gy);

  // Put a unique inside the player's own right-side inventory (must be ignored!).
  draw(img, "Doomgate", invX + 80, invY + 600);
  corner(img, "data/left.png", invX + 80, invY + 600, 1, false);
  corner(img, "data/right.png", invX + 80 + 2 * cell, invY + 600 + 4 * cell, 1, true);

  const res = await scan(PNG.sync.write(img), "data", defaults, ref);
  expect(res.title).toBe("Торговец");
  const names = res.hits.map((h) => h.name);
  expect(names).toContain("Headhunter");
  expect(names).toContain("Divine Orb");
  expect(names).toContain("Omen of Whittling");
  expect(names).not.toContain("Doomgate");
});

test("RarityCorners rejects false 1x1 currency matches inside a unique corner ornament", async () => {
  const img = scene();
  paste(img, "data/ritual.png", 890, 1061);
  // Draw Divine Orb but stamp a unique top-left corner ornament onto that cell (simulating
  // the corner of an unrecognized multi-cell unique staff/armour).
  draw(img, "Divine Orb", 860, 356);
  corner(img, "data/left.png", 860, 356, 1, false);
  // Also draw a real clean Chaos Orb in another cell so scan still has a valid hit.
  draw(img, "Chaos Orb", 860 + 2 * cell, 356);
  const res = await scan(PNG.sync.write(img), "data", defaults, ref);
  expect(res.hits.map((h) => h.name)).toContain("Chaos Orb");
  expect(res.hits.map((h) => h.name)).not.toContain("Divine Orb");
});

test("unrelated window has no results", async () => {
  expect(
    (await scan(PNG.sync.write(scene(1920, 1080)), "data", defaults, ref)).hits,
  ).toEqual([]);
});
