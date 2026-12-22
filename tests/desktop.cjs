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
}, 50000);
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
      craft: "Alt+C",
      currency: "Auto",
      tradeStatus: "available",
      ritual: true,
      warSpoils: true,
      seer: true,
      expedition: true,
      startup: false,
      floor: 0,
    };
    const w = new BrowserWindow({
      width: 720,
      height: 740,
      useContentSize: true,
      enableLargerThanScreen: true,
      show: false,
      frame: false,
      webPreferences: {
        backgroundThrottling: false,
        preload: join(root, "out/preload.cjs"),
        sandbox: true,
      },
    });
    const craftWin = new BrowserWindow({
      width: 410,
      height: 540,
      useContentSize: true,
      enableLargerThanScreen: true,
      show: false,
      frame: false,
      webPreferences: {
        backgroundThrottling: false,
        preload: join(root, "out/preload.cjs"),
        sandbox: true,
      },
    });
    let pinnedState = false;
    let smokeBook;
    const craftCtrl = require(join(root, "out/craft.cjs")).registerCraft(w, {
      getCraftWindow: () => craftWin,
      getBook: () => smokeBook,
      getSettings: () => settings,
      onPinChange: (pinned) => {
        pinnedState = pinned;
      },
    });
    const ready = once(ipcMain, "ready");
    w.webContents.on("console-message", (d) => {
      if (d.level === "error") console.error(d.message);
    });
    craftWin.webContents.on("console-message", (d) => {
      if (d.level === "error") console.error(d.message);
    });
    await w.loadFile(join(root, "dist/index.html"));
    await ready;
    const craftReady = once(ipcMain, "ready");
    await craftWin.loadFile(join(root, "dist/index.html"));
    await craftReady;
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
    ipcMain.handle("account", () => ({
      configured: false,
      linked: false,
      names: [],
    }));
    const book = {
      League: "Standard",
      Prices: {
        Cursecarver: 600,
        "Chaos Orb": 12,
        "Exalted Orb": 1,
        "Orb of Transmutation": 0.1,
        "Orb of Augmentation": 0.1,
        "Regal Orb": 1,
        "Orb of Alchemy": 1,
        "Orb of Annulment": 15,
      },
      UniqueCategories: { Cursecarver: "wand" },
      Rates: { exalted: 1, chaos: 12, divine: 300 },
      Leagues: ["Standard"],
      Updated: 1700000000,
      Stale: false,
    };
    smokeBook = book;
    let queries = 0,
      opened = 0,
      robes = 0;
    let lastStats, finishRequest;
    ipcMain.on("trade", () => opened++);
    ipcMain.handle("listings", (_, token, league, body) => {
      queries++;
      assert.equal(league, "Standard");
      lastStats = body.query.stats[0].filters;
      if (body.query.type === "Diamond")
        return { id: "diamond", at: Date.now(), listings: [] };
      if (token === 5 && finishRequest)
        return { id: "empty", at: Date.now(), listings: [] };
      if (token === 5)
        return new Promise((resolve) => {
          finishRequest = () =>
            resolve({ id: "empty", at: Date.now(), listings: [] });
        });
      if (
        body.query.type === "Vile Robe" ||
        body.query.filters.type_filters?.filters.category?.option ===
          "armour.chest"
      ) {
        robes++;
        const strict = token === 3 && body.query.stats[0].filters.length === 2;
        if (
          token === 8 &&
          body.query.filters.equipment_filters?.filters.es?.min >= 600
        ) {
          return { id: "soft-empty", at: Date.now(), listings: [] };
        }
        if (token === 7 && body.query.stats[0].filters.length === 2) {
          return {
            id: "partial",
            at: Date.now(),
            listings: [
              {
                item: {
                  extended: { es: 600 },
                  explicitMods: ["+90 to maximum Life"],
                },
                listing: { price: { amount: 1, currency: "exalted" } },
              },
            ],
          };
        }
        return {
          id: "robe",
          at: Date.now(),
          listings: strict
            ? []
            : Array.from({ length: token === 3 ? 3 : 10 }, (_, i) => ({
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
                  explicitMods:
                    token === 8
                      ? ["+90 to maximum Life", "+27% to Fire Resistance"]
                      : token !== 3 && token !== 7
                      ? [
                          "+46 to Spirit",
                          "+30% to Fire Resistance",
                          "+29% to Cold Resistance",
                        ]
                      : [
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
                  price: { amount: 20, currency: "exalted" },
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
    const allVisible = () =>
      w.webContents.executeJavaScript(`(() => {
      const el = document.querySelector('[aria-label="Свойства предмета"]');
      return el.scrollHeight <= el.clientHeight + 1;
    })()`);
    const capture = async (name) => {
      // A hidden window can still have the previous frame in its backing store.
      await w.webContents.capturePage();
      await w.webContents.executeJavaScript(
        "new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(() => resolve(true))))",
      );
      writeFileSync(
        join(dir, name + ".png"),
        (await w.webContents.capturePage()).toPNG(),
      );
    };
    await w.webContents.executeJavaScript("localStorage.clear()");
    for (const mode of ["settings", "item"]) {
      if (mode === "item") w.setContentSize(635, 820);
      else w.setContentSize(1280, 856);
      w.webContents.send("panel", {
        settings,
        mode,
        book,
        text: example,
        revision: 1,
      });
      await new Promise((resolve) => setTimeout(resolve, 450));
      if (mode === "settings") {
        const press = async (expr) => {
          await w.webContents.executeJavaScript(expr);
          await new Promise((resolve) => setTimeout(resolve, 80));
        };
        const page = (name) =>
          press(`document.querySelector('[data-page="${name}"]').click()`);
        const click = (label) =>
          press(
            `[...document.querySelectorAll("main button,dialog button")].find(b=>b.textContent.includes("${label}")&&b.offsetHeight).click()`,
          );
        const check = async (expr) =>
          assert.ok(await w.webContents.executeJavaScript(expr), expr);
        await check(
          'document.querySelectorAll("aside button").length===6&&!document.body.innerText.includes("Маркетплейс")',
        );
        await check('!!document.querySelector(".hero")');
        async function checkArt(id) {
          await check(`(async () => {
            const icon = document.querySelector(".medal img")
            const art = document.querySelector(".class-art")
            if (!icon || !art) return false
            await Promise.all([icon.decode(), art.decode()])
            return icon.src.endsWith("/classes/${id}.webp") && art.src.endsWith("/classes/${id}-bg.webp")
          })()`);
        }
        await checkArt("pathfinder");
        await capture("character");
        await click("Сменить персонажа");
        await click("Serapha");
        await checkArt("bloodmage");
        await capture("bloodmage");
        await click("Сменить персонажа");
        await click("Eldrin");
        await check(
          'document.querySelector(".hero").innerText.includes("Eldrin")',
        );
        await click("Сменить персонажа");
        await click("Vaelora");
        await click("Все слоты");
        await check('document.querySelectorAll(".item").length===8');
        await click("Сменить персонажа");
        await press(`(() => {
       const input=document.querySelector("dialog input[type=file]")
       const transfer=new DataTransfer()
       transfer.items.add(new File([JSON.stringify({name:"Imported",level:42,class:"Ranger",equipment:[{name:"Ember",baseType:"Ruby Ring",inventoryId:"Ring"}]})],"test.json"))
       input.files=transfer.files
       input.dispatchEvent(new Event("change",{bubbles:true}))
      })()`);
        await check(
          'document.body.innerText.includes("Imported")&&document.body.innerText.includes("Ember")',
        );
        await checkArt("ranger");
        await page("trades");
        await capture("trades");
        await click("Покупки");
        await check('!document.body.innerText.includes("Продажа")');
        await click("Добавить");
        await press(
          'document.querySelector("dialog input[name=item]").value="Smoke";document.querySelector("dialog input[name=player]").value="Test";document.querySelector("dialog form").requestSubmit()',
        );
        await check(
          'document.body.innerText.includes("Smoke")&&!document.querySelector("dialog")',
        );
        await page("campaign");
        await click("Акт 6");
        await check('document.body.innerText.includes("Corrupted Expanse")');
        await click("Акт 1");
        await click("Завершить этап");
        await check('document.querySelector(".step.done")!==null');
        await click("Завершить этап");
        await capture("campaign");
        await page("craft");
        const waitCraft = async (condition) => {
          for (let n = 0; n < 150; n++) {
            if (await w.webContents.executeJavaScript(condition)) return;
            await new Promise((resolve) => setTimeout(resolve, 80));
          }
          assert.fail(
            await w.webContents.executeJavaScript(
              "document.querySelector('.craft').innerText",
            ),
          );
        };
        await waitCraft('document.body.innerText.includes("Задайте цель")');
        const fill = (selector, value) =>
          press(`(() => {
          const el=document.querySelector(${JSON.stringify(selector)});
          Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el),"value").set.call(el,${JSON.stringify(value)});
          el.dispatchEvent(new Event(el.tagName==="SELECT"?"change":"input",{bubbles:true}));
        })()`);
        await click("Импорт предмета");
        await fill(
          "dialog textarea",
          readFileSync("tools/craft-bow.txt", "utf8"),
        );
        await click("Проверить и применить");
        await waitCraft(
          'document.querySelector(".craft dl")?.innerText.includes("70")',
        );
        await click("Добавить модификатор");
        await click("Итоговый показатель");
        await fill(".wl-cond-panel select", "pdps");
        await fill('.wl-cond-panel input[type="number"]', "70");
        await click("Добавить в цель");
        await waitCraft('document.body.innerText.includes("Цель достигнута")');
        // Stage 6-8: Plan on already-met item stops with 0 cost, then pin & test overlay sync!
        await click("Рассчитать маршруты");
        await waitCraft(
          'document.body.innerText.includes("Цель достигнута — можно остановиться")',
        );
        await click("Закрепить в игре");
        assert.equal(pinnedState, true);
        craftWin.webContents.send("panel", {
          settings,
          mode: "craft",
          book,
          text: "",
        });
        const waitCraftCard = async (condition) => {
          for (let n = 0; n < 120; n++) {
            if (await craftWin.webContents.executeJavaScript(condition)) return;
            await new Promise((resolve) => setTimeout(resolve, 60));
          }
          assert.fail(
            await craftWin.webContents.executeJavaScript("document.body.innerText"),
          );
        };
        await waitCraftCard(
          'document.body.innerText.includes("Цель достигнута — остановитесь")',
        );
        // Simulate craft hotkey update with a changed item -> confirm 3 orbs -> verify synced history!
        await craftCtrl.handleCraftHotkey(
          JSON.stringify({
            baseId: "Metadata/Items/Weapons/TwoHandWeapons/Bows/FourBow6",
            ilvl: 82,
            rarity: "Rare",
            quality: 20,
            affixes: [{ modId: "LocalAddedPhysicalDamage1", values: [2, 5] }],
            augments: [],
            sockets: 0,
          }),
        );
        await waitCraftCard(
          '!!document.querySelector(\'[data-testid="craft-proposal"]\')',
        );
        await waitCraft(
          '!!document.querySelector(\'[data-testid="dashboard-proposal"]\')',
        );
        // Confirm proposal directly from the pinned overlay card!
        await craftWin.webContents.executeJavaScript(
          `[...document.querySelectorAll("button")].find(b=>b.textContent.includes("Подтвердить")).click()`,
        );
        await waitCraftCard('document.body.innerText.includes("Шагов: 1")');
        await click("История и расходы");
        await waitCraft('document.body.innerText.includes("Шагов: 1")');
        await click("План крафта");
        await capture("craft-pinned");
        await click("Открепить карточку");
        assert.equal(pinnedState, false);
        // Re-import bow to test conflict check from Stage 4 as well.
        await click("Импорт предмета");
        await fill(
          "dialog textarea",
          readFileSync("tools/craft-bow.txt", "utf8"),
        );
        await click("Проверить и применить");
        await waitCraft(
          'document.querySelector(".craft dl")?.innerText.includes("70")',
        );
        await click("Добавить модификатор");
        await fill('.wl-cond-panel input[type="search"]', "LocalIncreasedAttackSpeed4");
        await press('document.querySelector(".craft-options button").click()');
        await capture("craft-condition");
        await click("Добавить в цель");
        await waitCraft(
          'document.body.innerText.includes("Есть противоречие")',
        );
        await capture("craft");
        await click("Выбрать базу");
        await click("Обувь");
        await click("К модификаторам");
        await waitCraft(
          'document.body.innerText.includes("Показатель недоступен")',
        );
        await page("build");
        await check('document.body.innerText.includes("В РАЗРАБОТКЕ")');
        await capture("build");
        await click("К персонажу");

        w.setContentSize(800, 600);
        for (const section of [
          "character",
          "trades",
          "campaign",
          "craft",
          "settings",
        ]) {
          await page(section);
          if (section === "craft")
            await waitCraft(
              'document.body.innerText.includes("Показатель недоступен")',
            );
          await check(
            'document.querySelector("main").scrollWidth<=document.querySelector("main").clientWidth+1',
          );
          await check(
            'document.querySelector("aside").scrollWidth<=document.querySelector("aside").clientWidth+1',
          );
          await capture("small-" + section);
        }
        w.setContentSize(1280, 856);
        await page("settings");
        await click("Привязать аккаунт");
        await check('!!document.querySelector("dialog input[type=file]")');
        await press('document.querySelector("dialog button").click()');
        await click("Оверлей");
        await check('document.body.innerText.includes("Распознавание наград")');
        await check(
          '[...document.querySelectorAll("label")].some(el => el.innerText.includes("War Spoils") && el.querySelector("input")?.checked)',
        );
        await click("Оценка");
        await check('document.body.innerText.includes("StashSage")');
        await check(
          "document.querySelectorAll('strong img[alt=\"Exalted Orb\"]').length===2",
        );
        await capture("rates");
        await click("Основные");
        await check(
          'document.querySelector("aside").scrollWidth<=document.querySelector("aside").clientWidth+1',
        );
        await press("localStorage.clear()");
      }
      const text = await w.webContents.executeJavaScript(
        "document.body.innerText",
      );
      assert.ok(
        text.includes(mode === "settings" ? "Сохранить" : "Cursecarver"),
        text,
      );
      await capture(mode);
      if (mode === "item") {
        assert.ok(
          await w.webContents.executeJavaScript(`(async () => {
          const value = document.querySelector('section strong img[alt="Divine Orb"]');
          const offer = document.querySelector('section button img[alt="Exalted Orb"]');
          await Promise.all([value.decode(), offer.decode()]);
          return value.naturalWidth > 0 && offer.naturalWidth > 0;
        })()`),
        );
        assert.ok(await allVisible(), "Cursecarver with listings should fit");
        await checkDismiss("header");
        const settingsClick = once(ipcMain, "settings");
        await w.webContents.executeJavaScript(
          "document.querySelector('header button').click()",
        );
        await settingsClick;
        const closeClick = once(ipcMain, "close");
        await w.webContents.executeJavaScript(
          "document.querySelector('header button[aria-label=Закрыть]').click()",
        );
        await closeClick;
        assert.equal(queries, 1);
        assert.ok(
          text.includes("Примерная стоимость") &&
            text.includes("Низкая") &&
            !text.includes("Загружено"),
          text,
        );
        const toggleEstimate = () =>
          w.webContents.executeJavaScript(
            "document.querySelector('[aria-live] summary').click()",
          );
        await toggleEstimate();
        const expanded = await w.webContents.executeJavaScript(
          "document.body.innerText",
        );
        assert.ok(
          text.includes("Example#0000") &&
            expanded.includes(
              "Найдено 80 · Загружено 10 · В расчёте 3 · Мало данных",
            ) &&
            expanded.includes("Нижняя цена неосквернённой версии") &&
            text.includes("2/3") &&
            text.includes("3/3"),
          expanded,
        );
        await toggleEstimate();
        await checkDismiss("section [aria-expanded]");
        await w.webContents.executeJavaScript(
          "[...document.querySelectorAll('section [aria-expanded]')].find(b => b.textContent.includes('Example#0000')).click()",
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
    const run = async (js) => {
      const result = await w.webContents.executeJavaScript(js);
      await new Promise((resolve) => setTimeout(resolve, 100));
      return result;
    };
    const toggle = (label) =>
      run(
        `[...document.querySelectorAll("article button")].find(b => b.textContent.includes("${label}")).click()`,
      );
    w.webContents.send("panel", {
      settings,
      mode: "item",
      book,
      revision: 9,
      text: `Item Class: Jewels
Rarity: Unique
Pale Sovereign's Demand
Diamond
--------
Limited to: 1
--------
Item Level: 82
--------
{ Unique Modifier }
Grants Lesser Assault Affinity(...) — Unscalable Value
{ Unique Modifier }
Grants Moderate Gelid Affinity(...) — Unscalable Value`,
    });
    await run("true");
    await toggle("Lesser Assault Affinity");
    await toggle("Moderate Gelid Affinity");
    assert.equal(
      await run('document.querySelectorAll("[data-kind=stat] input").length'),
      0,
    );
    await run("document.querySelector('footer button').click()");
    assert.deepEqual(
      lastStats.map((f) => f.id),
      ["explicit.stat_1867001943|15", "explicit.stat_3850797892|6"],
    );
    await capture("unique-affinities");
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
      if (scale === 1.5) {
        assert.ok(!(await allVisible()));
        await capture("scaled");
        for (
          let page = 0;
          page < 3 &&
          (await run('document.body.innerText.includes("Ещё свойства")'));
          page++
        )
          await toggle("Ещё свойства");
        assert.ok(
          await run(`(() => {
          const el = document.querySelector("[role=region]");
          return el.scrollTop + el.clientHeight >= el.scrollHeight - 1;
        })()`),
        );
        await toggle("В начало");
        assert.equal(
          await run('document.querySelector("[role=region]").scrollTop'),
          0,
        );
      }
    }
    w.setContentSize(635, 820);
    const robe = {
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
    };
    w.webContents.send("panel", robe);
    await new Promise((resolve) => setTimeout(resolve, 350));
    const robeText = await w.webContents.executeJavaScript(
      "document.body.innerText",
    );
    // Exact -> soft -10% -> wider stat drop (3 requests when even -10% is empty).
    assert.equal(robes, 3, robeText);
    assert.ok(
      (await w.webContents.executeJavaScript(
        'document.querySelector("header").textContent.includes("Поиск расширен")',
      )) &&
        robeText.includes("Снят при расширении") &&
        robeText.includes("≈ 25.9") &&
        !robeText.includes("Медиана без поправки") &&
        (await run(
          "document.querySelectorAll('section[aria-live] img[alt=\"Exalted Orb\"]').length === 4",
        )),
      robeText,
    );
    await capture("rare");
    await run("document.querySelector('[aria-live] summary').click()");
    assert.ok(
      await run('document.body.innerText.includes("Медиана без поправки 20")'),
    );
    // When exact thresholds return empty but -10% tolerance finds comparable
    // matches, stop at 2 requests and keep all defining stats intact.
    w.webContents.send("panel", { ...robe, revision: 8 });
    await new Promise((resolve) => setTimeout(resolve, 250));
    assert.equal(robes, 5);
    assert.ok(
      await run(
        'document.querySelector("header").textContent.includes("Допуск −10%") && !document.body.innerText.includes("Снят при расширении") && document.querySelector("footer input[value=broad]").checked',
      ),
    );
    // A non-empty page with no comparable items gets one automatic retry.
    // The user's subsequent manual search must keep the requested filters.
    w.webContents.send("panel", { ...robe, revision: 7 });
    await run("true");
    assert.equal(robes, 7);
    assert.ok(
      await run('document.body.innerText.includes("Снят при расширении")'),
    );
    await toggle("30% total Elemental Resistance");
    await run("document.querySelector('footer button').click()");
    assert.equal(robes, 8);
    assert.ok(await run('document.body.innerText.includes("В расчёте 0")'));
    const shroud = {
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
    };
    w.setContentSize(635, 1000);
    w.webContents.send("panel", {
      ...shroud,
      revision: 6,
      text: shroud.text.replace(
        "Item Level: 81",
        `Requirements:
Level: 65
Int: 95
--------
Sockets: S S
--------
Item Level: 81
--------
38% increased Armour, Evasion and Energy Shield (rune)`,
      ),
    });
    await new Promise((resolve) => setTimeout(resolve, 250));
    await capture("full");
    assert.equal(
      await run('document.querySelectorAll("section button").length'),
      10,
    );
    assert.ok(await allVisible(), "Vile Robe with listings should fit");
    assert.ok(
      await run(
        'document.body.innerText.includes("Rune Sockets") && document.body.innerText.includes("38% increased Armour")',
      ),
    );
    w.setContentSize(635, 740);
    w.webContents.send("panel", shroud);
    await new Promise((resolve) => setTimeout(resolve, 250));
    await capture("short");
    assert.equal(
      await run('document.querySelector("footer input[value=broad]").checked'),
      false,
    );
    assert.equal(
      lastStats.find((f) => f.id === "pseudo.pseudo_total_elemental_resistance")
        .value.min,
      58,
    );
    assert.ok(await allVisible(), "Vile Robe should still fit at 740px");
    const optionActive = (name) =>
      run(
        `[...document.querySelectorAll("article button")].find(b => b.textContent.includes("${name}")).ariaPressed`,
      );
    assert.equal(await optionActive("Класс"), "true");
    assert.equal(await optionActive("База"), "false");
    await toggle("База");
    assert.equal(await optionActive("База"), "true");
    assert.equal(await optionActive("Класс"), "false");
    w.setContentSize(635, 1000);
    const choose = (value) =>
      run(`document.querySelector("footer input[value=${value}]").click()`);
    assert.equal(
      await run('document.querySelectorAll("footer input").length'),
      2,
    );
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

    await toggle("6 total to Attributes");
    await choose("broad");
    assert.deepEqual(
      await run(
        `[...document.querySelectorAll('[data-kind=total][data-on=true] input:first-child')].map(e => e.valueAsNumber)`,
      ),
      [41.4, 5.4, 52.2],
    );
    await choose("exact");
    await capture("totals");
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
      mode: "item",
      book,
      text: example,
      revision: 5,
    });
    await run("true");
    assert.ok(
      await run(
        'document.querySelector("footer button").disabled && document.body.innerText.includes("Ищу аналоги")',
      ),
    );
    await capture("loading");
    finishRequest();
    await run("true");
    assert.ok(
      await run('document.body.innerText.includes("Нет предложений с ценой")'),
    );
    await capture("empty");
    // Exercise native input and keyboard focus without showing the test window.
    const keyboard = w.webContents.debugger;
    keyboard.attach();
    await keyboard.sendCommand("Emulation.setFocusEmulationEnabled", {
      enabled: true,
    });
    await run(
      `document.querySelector('input[aria-label="Item Level · 80 max"]').focus()`,
    );
    await keyboard.sendCommand("Input.insertText", { text: "10" });
    await run("document.querySelector('footer button').click()");
    assert.ok(
      await run(
        'document.querySelector("[role=alert]").textContent.includes("Минимум больше максимума")',
      ),
    );
    await capture("invalid");
    await run(
      '[...document.querySelectorAll("article input:not(:disabled)")].at(-1).focus()',
    );
    await keyboard.sendCommand("Input.dispatchKeyEvent", {
      type: "keyDown",
      key: "Tab",
      code: "Tab",
      windowsVirtualKeyCode: 9,
    });
    assert.ok(
      await run(
        'document.activeElement.matches("footer input:focus-visible") && getComputedStyle(document.activeElement).outlineStyle === "solid"',
      ),
    );
    await capture("focus");
    keyboard.detach();
    w.webContents.send("panel", {
      settings,
      mode: "scan",
      book,
      text: "Ritual Favours",
      hits: [
        { x: 0.4, y: 0.4, count: 1, name: "Cursecarver" },
        { x: 0.5, y: 0.4, count: 1, name: "Chaos Orb" },
        { x: 0.6, y: 0.4, count: 2, name: "Exalted Orb" },
        { x: 0.7, y: 0.4, count: 1, name: "Hoghunt" }, // Recognized, absent from the price book.
      ],
    });
    await new Promise((resolve) => setTimeout(resolve, 150));
    assert.deepEqual(
      await run(`(async () => {
      const tags = [...document.querySelectorAll('[data-best]')];
      await Promise.all(tags.map(el => el.querySelector("img")?.decode()));
      if (tags.some(el => el.querySelector("img")?.clientWidth < 16)) throw Error("Small currency icon");
      return tags.map(el => [el.innerText, el.querySelector("img")?.alt ?? "", el.dataset.best]);
    })()`),
      [
        ["2", "Divine Orb", "true"],
        ["1", "Chaos Orb", "false"],
        ["2", "Exalted Orb", "false"],
        ["?", "", "false"],
      ],
    );
    await capture("reward-icons");
    await checkDismiss("[data-best=true]");
    const worker = utilityProcess.fork(join(root, "out/scanner.cjs"));
    for (const [file, x, y, title] of [
      ["expedition.png", 563, 128, "Runeshape Combinations"],
      ["war-spoils.png", 420, 251, "War Spoils"],
    ]) {
      const scene = new PNG({ width: 2560, height: 1440 });
      const anchor = PNG.sync.read(readFileSync(join(root, "data", file)));
      PNG.bitblt(anchor, scene, 0, 0, anchor.width, anchor.height, x, y);
      const result = once(worker, "message");
      worker.postMessage({
        id: 1,
        dir: join(root, "data"),
        image: PNG.sync.write(scene).toString("base64"),
        settings,
      });
      const [response] = await result;
      console.log(response);
      assert.equal(response.title, title);
    }
    worker.kill();
    clearTimeout(timeout);
    app.exit(0);
  })
  .catch((e) => {
    console.error(e);
    app.exit(1);
  });
