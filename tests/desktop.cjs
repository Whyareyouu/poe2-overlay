// Exercise the packaged files with an isolated, hidden Electron window.
const { app, BrowserWindow, utilityProcess, ipcMain } = require("electron");
const { join, resolve } = require("node:path");
const { mkdirSync, writeFileSync, readFileSync } = require("node:fs");
const { PNG } = require("pngjs");
const assert = require("node:assert/strict");
const { once } = require("node:events");
const root = resolve(process.argv.includes("--local") ? "." : "release/win-unpacked/resources/app.asar");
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
        `(() => { const r = document.querySelector("${selector}").getBoundingClientRect(); return [r.left + 3, r.top + 3] })()`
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
      Rates: { exalted: 1, chaos: 12, divine: 300 },
      Leagues: ["Standard"],
      Updated: 1700000000,
      Stale: false,
    };
    for (const mode of ["settings", "item"]) {
      if (mode === "item") w.setContentSize(635, 820);
      w.webContents.send("panel", { settings, mode, book, text: example });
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
        const invocation = once(ipcMain, "trade");
        await w.webContents.executeJavaScript(
          "document.querySelector('footer button').click()",
        );
        const [, url] = await invocation;
        assert.ok(
          JSON.parse(new URL(url).searchParams.get("q")).query.type ===
            "Acrid Wand",
        );
      }
    }
    for (const scale of [1, 1.25, 1.5]) {
      w.setContentSize(Math.round(635 * scale), 740);
      w.webContents.send("panel", {
        settings: { ...settings, scale },
        mode: "item",
        book,
        text: example,
      });
      await new Promise((resolve) => setTimeout(resolve, 150));
      const fits = await w.webContents.executeJavaScript(
        "document.querySelector('footer').getBoundingClientRect().bottom<=innerHeight+1 && document.body.scrollWidth<=innerWidth+1",
      );
      assert.ok(fits, "card overflow at scale " + scale);
      await checkDismiss("footer button");
    }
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
