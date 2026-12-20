// Exercise the packaged files with an isolated, hidden Electron window.
const { app, BrowserWindow, utilityProcess, ipcMain } = require("electron");
const { join, resolve } = require("node:path");
const { mkdirSync, writeFileSync, readFileSync } = require("node:fs");
const { PNG } = require("pngjs");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const root = resolve(
  process.argv.includes("--local")
    ? "."
    : "release/win-unpacked/resources/app.asar",
);
const dir = resolve(".tmp/smoke");
mkdirSync(dir, { recursive: true });
app.setPath("userData", dir);
app.disableHardwareAcceleration();
const timeout = setTimeout(() => {
  console.error("Smoke test timed out");
  app.exit(1);
}, 30000);
app
  .whenReady()
  .then(async () => {
    const { example } = require(join(root, "out/config.cjs"));
    const settings = {
      scale: 1,
      opacity: 1,
      league: "Standard",
      item: "Alt+E",
      advancedCopy: true,
      scan: "Alt+R",
      currency: "Auto",
      ritual: true,
      seer: true,
      expedition: true,
      startup: false,
      floor: 0,
    };
    const w = new BrowserWindow({
      width: 720,
      height: 740,
      useContentSize: true,
      show: false,
      frame: false,
      webPreferences: {
        backgroundThrottling: false,
        preload: join(root, "out/preload.cjs"),
        sandbox: true,
      },
    });
    const ready = once(ipcMain, "ready");
    w.webContents.on("console-message", (_, d) => {
      if (d.level === "error") console.error(d.message);
    });
    await w.loadFile(join(root, "dist/index.html"));
    await ready;
    async function checkDismiss(selector) {
      const [x, y] = await w.webContents.executeJavaScript(
        `(() => { const r = document.querySelector("${selector}").getBoundingClientRect(); return [r.left + 3, r.top + 3] })()`,
      );
      let closes = 0;
      const count = () => closes++;
      ipcMain.on("close", count);
      w.webContents.send("overlay-click", x, y);
      await w.webContents.executeJavaScript("true");
      assert.equal(closes, 0);
      const closed = once(ipcMain, "close");
      w.webContents.send("overlay-click", 0, 0);
      await closed;
      assert.equal(closes, 1);
      ipcMain.off("close", count);
    }
    const book = {
      League: "Standard",
      Prices: { Cursecarver: 600 },
      UniqueCategories: { Cursecarver: "wand" },
      Rates: { exalted: 1, chaos: 12, divine: 300 },
      Leagues: ["Standard"],
      Updated: 1700000000,
      Stale: false,
    };
    let queries = 0,
      opened = 0,
      robes = 0;
    let lastStats;
    ipcMain.on("trade", () => opened++);
    ipcMain.handle("listings", (_, token, league, body) => {
      queries++;
      assert.equal(league, "Standard");
      lastStats = body.query.stats[0].filters;
      if (token === 4) return { id: "totals", at: Date.now(), listings: [] };
      if (body.query.type === "Vile Robe") {
        robes++;
        const strict = body.query.stats[0].filters.length === 2;
        return {
          id: "robe",
          at: Date.now(),
          listings: strict
            ? []
            : [20, 20, 20].map((amount, i) => ({
                item: {
                  name: "Test Shroud",
                  typeLine: "Vile Robe",
                  ilvl: 81 + i,
                  properties: [
                    { name: "Quality", values: [["+20%", 1]] },
                    {
                      name: "Energy Shield",
                      values: [[String(540 + 12 * i), 1]],
                    },
                  ],
                  explicitMods: [
                    {
                      hash: "stat.explicit.stat_3299347043",
                      description: "+90 to maximum Life",
                    },
                  ],
                },
                listing: {
                  account: { name: "Example#000" + i },
                  indexed: new Date(
                    Date.now() - 3600000 * (i + 1),
                  ).toISOString(),
                  price: { amount, currency: "exalted" },
                },
              })),
        };
      }
      assert.equal(body.query.type, "Acrid Wand");
      return {
        id: "demo",
        total: 80,
        at: Date.now(),
        listings: Array.from({ length: 10 }, (_, i) => ({
          item: {
            name: "Cursecarver",
            typeLine: "Acrid Wand",
            ilvl: 75 + i,
            explicitMods: [
              {
                description: "16% increased Cast Speed",
                mods: [{ tier: "S3" }],
              },
              "38% more Spell Damage",
              ...(i >= 7 ? ["49% increased Mana Regeneration Rate"] : []),
            ],
          },
          listing: {
            account: { name: "Example#000" + i },
            indexed: new Date(Date.now() - 3600000 * (i + 1)).toISOString(),
            price: { amount: 450 + i * 10, currency: "exalted" },
          },
        })),
      };
    });
    for (const mode of ["settings", "item"]) {
      if (mode === "item") w.setContentSize(635, 820);
      w.webContents.send("panel", {
        settings,
        mode,
        book,
        text: example,
        revision: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 450));
      const text = await w.webContents.executeJavaScript(
        "document.body.innerText",
      );
      assert.ok(
        text.includes(mode === "settings" ? "Сохранить" : "Cursecarver"),
        text,
      );
      const image = await w.webContents.capturePage();
      writeFileSync(join(dir, mode + ".png"), image.toPNG());
      if (mode === "item") {
        await checkDismiss("header");
        const settingsClick = once(ipcMain, "settings");
        await w.webContents.executeJavaScript(
          "document.querySelector('header button').click()",
        );
        await settingsClick;
        assert.equal(queries, 1);
        assert.ok(
          text.includes("Example#0000") &&
            text.includes(
              "Найдено 80 · Загружено 10 · В расчёте 3 · Мало данных",
            ) &&
            text.includes("Нижняя цена неосквернённой версии") &&
            text.includes("2/3") &&
            text.includes("3/3"),
          text,
        );
        await checkDismiss("section [aria-expanded]");
        await w.webContents.executeJavaScript(
          "document.querySelector('section [aria-expanded]').click()",
        );
        await new Promise((resolve) => setTimeout(resolve, 80));
        assert.equal(
          await w.webContents.executeJavaScript(
            "document.querySelector('section [data-side=S]').innerText",
          ),
          "S3",
        );
        assert.ok(
          await w.webContents.executeJavaScript(
            "document.body.innerText.includes('Cursecarver Acrid Wand') && document.body.innerText.includes('Вне расчёта · Не удалось сравнить 49% increased Mana Regeneration Rate')",
          ),
        );
        await w.webContents.executeJavaScript(
          "document.querySelector('article button').click()",
        );
        await new Promise((resolve) => setTimeout(resolve, 80));
        assert.ok(
          !(await w.webContents.executeJavaScript(
            "document.body.innerText.includes('Example#0000')",
          )),
        );
        await w.webContents.executeJavaScript(
          "document.querySelector('footer button').click()",
        );
        await new Promise((resolve) => setTimeout(resolve, 120));
        assert.equal(queries, 2);
        assert.equal(opened, 0);
        const invocation = once(ipcMain, "trade");
        await w.webContents.executeJavaScript(
          "document.querySelector('footer button:last-child').click()",
        );
        const [, url] = await invocation;
        assert.equal(
          url,
          "https://www.pathofexile.com/trade2/search/poe2/Standard/demo",
        );
        assert.equal(opened, 1);
      }
    }
    for (const scale of [1, 1.25, 1.5]) {
      w.setContentSize(Math.round(635 * scale), 740);
      w.webContents.send("panel", {
        settings: { ...settings, scale },
        mode: "item",
        revision: 2,
        book,
        text: example,
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      const fits = await w.webContents.executeJavaScript(
        "document.querySelector('footer').getBoundingClientRect().bottom<=innerHeight+1 && document.body.scrollWidth<=innerWidth+1",
      );
      assert.ok(fits, "card overflow at scale " + scale);
      const regions = await w.webContents.executeJavaScript(
        `["header", "header button", "article input", "footer button"].map(
          selector => getComputedStyle(document.querySelector(selector)).getPropertyValue("app-region")
        )`,
      );
      assert.deepEqual(regions, ["drag", "no-drag", "none", "none"]);
      await checkDismiss("footer button");
    }
    w.setContentSize(635, 820);
    w.webContents.send("panel", {
      settings: { ...settings, currency: "Exalted" },
      mode: "item",
      book,
      revision: 3,
      text: `Item Class: Body Armours
Rarity: Rare
Dream Shroud
Vile Robe
--------
Quality: +20% (augmented)
Energy Shield: 600 (augmented)
--------
Item Level: 81
--------
+100 to maximum Life
+30% to Fire Resistance
+25 to Intelligence`,
    });
    await new Promise((resolve) => setTimeout(resolve, 300));
    const robeText = await w.webContents.executeJavaScript(
      "document.body.innerText",
    );
    assert.equal(robes, 2, robeText);
    assert.ok(
      robeText.includes("Поиск расширен") &&
        robeText.includes("Снят при расширении") &&
        robeText.includes("≈ 25.9 ex") &&
        robeText.includes("Медиана без поправки 20 ex"),
      robeText,
    );
    writeFileSync(
      join(dir, "rare.png"),
      (await w.webContents.capturePage()).toPNG(),
    );
    w.setContentSize(635, 1000);
    w.webContents.send("panel", {
      settings,
      mode: "item",
      book,
      revision: 4,
      text: `Item Class: Body Armours
Rarity: Rare
Dream Shroud
Vile Robe
--------
Quality: +20% (augmented)
Energy Shield: 603 (augmented)
--------
Item Level: 81
--------
{ Prefix Modifier "Pure" (Tier: 1) }
108(101-110)% increased Energy Shield
{ Prefix Modifier "Spirited" (Tier: 1) }
+46(45-50) to Spirit
{ Suffix Modifier "of the Pupil" (Tier: 8) }
+6(5-8) to Intelligence
{ Suffix Modifier "of Fire" (Tier: 4) }
+27% to Fire Resistance
{ Suffix Modifier "of Cold" (Tier: 3) }
+31% to Cold Resistance
{ Crafted Prefix Modifier "Hybrid" (Tier: 4) }
+15 to maximum Energy Shield
24% increased Energy Shield`,
    });
    const run = async (js) => {
      const result = await w.webContents.executeJavaScript(js);
      await new Promise((resolve) => setTimeout(resolve, 100));
      return result;
    };
    await new Promise((resolve) => setTimeout(resolve, 250));
    const toggle = (label) =>
      run(
        `[...document.querySelectorAll("article button")].find(b => b.textContent.includes("${label}")).click()`,
      );
    await toggle("Exact Match");
    assert.deepEqual(
      await run(`[...document.querySelectorAll('[data-kind=stat]')]
        .filter(row => row.textContent.includes("increased Energy Shield"))
        .map(row => [
          row.querySelector('input[aria-label="132% increased Energy Shield min"]')?.value,
          ...[...row.querySelectorAll("[data-side]")].map(t => t.textContent)
        ])`),
      [["132", "P1", "P4"]],
    );
    assert.equal(
      await run('document.querySelector("[data-side=S]").textContent'),
      "S8",
    );
    assert.ok(
      await run(
        `!!document.querySelector('input[aria-label="Σ 46 to Spirit min"]')`,
      ),
    );
    await toggle("58% total Elemental Resistance");
    await toggle("6 total to Attributes");
    await w.webContents.capturePage();
    await run(
      "new Promise(resolve => requestAnimationFrame(() => resolve(true)))",
    );
    writeFileSync(
      join(dir, "totals.png"),
      (await w.webContents.capturePage()).toPNG(),
    );
    await toggle("Суммарные фильтры");
    assert.equal(
      await run('document.querySelectorAll("[data-kind=total]").length'),
      3,
    );
    await toggle("Суммарные фильтры");
    assert.equal(
      await run('document.querySelectorAll("[data-kind=total]").length'),
      8,
    );
    await run("document.querySelector('footer button').click()");
    assert.deepEqual(
      lastStats
        .filter((f) => f.id.startsWith("pseudo."))
        .map((f) => [f.id, f.value.min]),
      [
        ["pseudo.pseudo_total_attributes", 6],
        ["pseudo.pseudo_total_elemental_resistance", 58],
      ],
    );
    assert.ok(
      !lastStats.some((f) =>
        [
          "explicit.stat_3372524247",
          "explicit.stat_4220027924",
          "explicit.stat_328541901",
        ].includes(f.id),
      ),
    );
    await toggle("27% to Fire Resistance");
    await run("document.querySelector('footer button').click()");
    assert.ok(lastStats.some((f) => f.id === "explicit.stat_3372524247"));
    assert.ok(
      !lastStats.some(
        (f) => f.id === "pseudo.pseudo_total_elemental_resistance",
      ),
    );
    w.setContentSize(635, 820);
    w.webContents.send("panel", {
      settings,
      mode: "scan",
      book,
      text: "Ritual Favours",
      hits: [
        { x: 0.4, y: 0.4, count: 1, name: "Cursecarver" },
        { x: 0.5, y: 0.4, count: 0, name: "" },
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.equal(
      await w.webContents.executeJavaScript(
        "document.querySelector('[data-best=true]').innerText",
      ),
      "2d",
    );
    await checkDismiss("[data-best=true]");
    const worker = utilityProcess.fork(join(root, "out/scanner.cjs"));
    const scene = new PNG({ width: 2560, height: 1440 });
    const anchor = PNG.sync.read(
      readFileSync(join(root, "data/expedition.png")),
    );
    PNG.bitblt(anchor, scene, 0, 0, anchor.width, anchor.height, 563, 128);
    const result = once(worker, "message");
    worker.postMessage({
      id: 1,
      dir: join(root, "data"),
      image: PNG.sync.write(scene).toString("base64"),
      settings,
    });
    const [response] = await result;
    console.log(response);
    worker.kill();
    assert.equal(response.title, "Runeshape Combinations");
    clearTimeout(timeout);
    app.exit(0);
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
