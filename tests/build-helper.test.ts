import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gzipSync } from "node:zlib";
import { createHash } from "node:crypto";
import { calculateBuild, isTemporaryCombatMod } from "../src/build/calc.mts";
import {
  createScratchBuild,
  exportWraeclastFile,
  importFromAccount,
  importWraeclastFile,
  migrateBuildToCurrentPatch,
  parseClipboardItem,
} from "../src/build/importers.mts";
import { exportPobXml, parsePobXml } from "../src/build/pob.mts";
import {
  applyPendingRangesToItem,
  cloneSetForActiveConfig,
  deleteSet,
  isSharedSet,
  switchBaseClass,
} from "../src/build/sets.mts";
import { buildUniqueItem, UNIQUE_CATALOG } from "../src/build/catalog.mts";
import { parseHero } from "../src/dashboard/profile";
import { decodePobCode, encodePobCode } from "../electron/build";
import { BuildEngineUpdater } from "../electron/build-updater";

describe("Build Helper", () => {
  it("static model includes active auras and ignores temporary on-kill buffs", () => {
    expect(isTemporaryCombatMod("25% increased Damage on Kill")).toBe(true);
    expect(isTemporaryCombatMod("20% increased Spell Damage")).toBe(false);

    // Give enough attributes to equip skills & auras in this test
    const build = createScratchBuild({ classId: "sorceress", level: 70 });
    build.equipmentSets[0].slots.Amulet = parseClipboardItem(
      `Rarity: Rare\nStat Amulet\nJade Amulet\n--------\n+120 to all Attributes`,
    );
    const baseCalc = calculateBuild(build);
    expect(baseCalc.blocked).toBe(false);
    const baseDps = baseCalc.skills[0].totalDps;
    expect(baseDps).toBeGreaterThan(0);
    expect(baseCalc.diff).toBeUndefined(); // First calc has no delta

    // Add an item with an on-kill mod -> DPS must NOT change
    const eq = build.equipmentSets[0];
    eq.slots.Ring1 = parseClipboardItem(
      `Rarity: Rare\nKill Ring\nRuby Ring\n--------\nItem Level: 75\n--------\n40% increased Spell Damage on Kill`,
    );
    const afterKillMod = calculateBuild(build, baseCalc);
    expect(afterKillMod.skills[0].totalDps).toBe(baseDps);

    // Add active permanent aura (Herald of Thunder, 30 spirit; scratch build has 100 spirit from campaign)
    build.skillSets[0].groups.push({
      id: "sg-aura",
      label: "Herald of Thunder",
      enabled: true,
      includeInFullDps: false,
      mainGem: {
        id: "gem-hot",
        gemId: "herald_of_thunder",
        name: "Herald of Thunder",
        level: 10,
        quality: 0,
        enabled: true,
        isSupport: false,
      },
      supports: [],
    });
    const withAura = calculateBuild(build, baseCalc);
    expect(withAura.blocked).toBe(false);
    expect(withAura.skills[0].totalDps).toBeGreaterThan(baseDps);
    expect(withAura.diff?.skills[build.skillSets[0].groups[0].id]?.diff).toBeGreaterThan(0);
  });

  it("distinguishes missing fields from explicit empty arrays on account import", () => {
    // Passives missing, jewels explicitly empty []
    const heroPartial = parseHero({
      name: "TestHero",
      class: "Witch",
      level: 80,
      equipment: [],
      jewels: [],
      skills: [],
    });
    const build = importFromAccount(heroPartial);
    expect(build.missingData.passiveTree).toBe(true);
    expect(build.missingData.equipment).toBeUndefined();
    expect(build.missingData.skills).toBeUndefined();
    expect(build.missingData.jewels).toBeUndefined();

    const blocked = calculateBuild(build);
    expect(blocked.blocked).toBe(true);
    expect(blocked.stats).toBeUndefined();

    // Fill the missing passive tree -> first calculation runs without delta
    build.missingData.passiveTree = false;
    const firstValid = calculateBuild(build, blocked);
    expect(firstValid.blocked).toBe(false);
    expect(firstValid.stats).toBeDefined();
    expect(firstValid.diff).toBeUndefined();
  });

  it("round-trips PoB 2 XML and zlib code preserving multiple sets and active selection", () => {
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<PathOfBuilding>
  <Build level="85" className="Sorceress" ascendClassName="Stormweaver" mainSocketGroup="1"/>
  <Tree activeSpec="2">
    <Spec title="Leveling" treeVersion="0.3.0" classId="2" ascendClassId="1" nodes="300,3001"/>
    <Spec title="Endgame" treeVersion="0.3.0" classId="2" ascendClassId="1" nodes="300,3001,3003,9003">
      <Sockets>
        <Socket nodeId="9003" itemId="1"/>
      </Sockets>
    </Spec>
  </Tree>
  <Items activeItemSet="1">
    <Item id="1">
Rarity: RARE
Mind Prism
Sapphire Jewel
Implicits: 0
+15 to Intelligence
    </Item>
    <ItemSet id="1" title="Leveling Gear"/>
    <ItemSet id="2" title="Endgame Gear"/>
  </Items>
  <Skills activeSkillSet="2">
    <SkillSet id="1" title="Early Skills">
      <Skill enabled="true" includeInFullDPS="true" label="Spark">
        <Gem nameSpec="Spark" level="10" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
    <SkillSet id="2" title="Endgame Skills">
      <Skill enabled="true" includeInFullDPS="true" label="Comet">
        <Gem nameSpec="Comet" level="20" quality="20" enabled="true"/>
        <Gem nameSpec="Arcane Tempo" level="20" quality="0" enabled="true"/>
      </Skill>
    </SkillSet>
  </Skills>
  <Config/>
</PathOfBuilding>`;

    const code = encodePobCode(xml);
    const decodedXml = decodePobCode(code);
    const imported = parsePobXml(decodedXml, "PoB Import");

    expect(imported.trees).toHaveLength(2);
    expect(imported.equipmentSets).toHaveLength(2);
    expect(imported.skillSets).toHaveLength(2);
    // Opens author's active combination immediately: Tree #2 (Endgame), Gear #1 (Leveling), Skills #2 (Endgame)
    expect(imported.trees.find((t) => t.id === imported.activeTreeId)?.name).toBe("Endgame");
    expect(imported.equipmentSets.find((e) => e.id === imported.activeEquipmentId)?.name).toBe("Leveling Gear");
    expect(imported.skillSets.find((s) => s.id === imported.activeSkillSetId)?.name).toBe("Endgame Skills");
    expect(imported.trees[1].jewels["9003"]?.name).toBe("Mind Prism");

    // Export back to PoB XML
    const exported = exportPobXml(imported);
    expect(exported.xml).toContain('title="Endgame"');
    expect(exported.xml).toContain('includeInFullDPS="true"');
  });

  it("handles shared-set clone vs edit-all, deleting used sets, and WL file round-trip", () => {
    const build = createScratchBuild({ classId: "sorceress", level: 80 });
    const sharedSkillId = build.activeSkillSetId!;
    build.configs.push({
      id: "cfg-boss",
      name: "Боссы",
      treeId: build.activeTreeId,
      equipmentId: build.activeEquipmentId,
      skillSetId: sharedSkillId,
    });
    expect(isSharedSet(build, "skills", sharedSkillId)).toBe(true);

    // Wraeclast Lens export/import preserves shared-set link
    const wlFile = exportWraeclastFile(build);
    const restored = importWraeclastFile(wlFile);
    expect(isSharedSet(restored, "skills", restored.activeSkillSetId)).toBe(true);

    // Cloning for active config decouples only active config
    const cloned = cloneSetForActiveConfig(restored, "skills");
    expect(cloned.skillSets).toHaveLength(2);
    expect(cloned.configs[0].skillSetId).not.toBe(cloned.configs[1].skillSetId);

    // Deleting a shared set clears only that field in affected configs
    const afterDelete = deleteSet(build, "skills", sharedSkillId);
    expect(afterDelete.configs[0].skillSetId).toBeNull();
    expect(afterDelete.configs[1].skillSetId).toBeNull();
    expect(afterDelete.activeSkillSetId).toBeNull();
    expect(calculateBuild(afterDelete).blocked).toBe(true);
  });

  it("remembers last tree per base class while sharing gear, level, and gems", () => {
    const build = createScratchBuild({ classId: "witch", level: 75 });
    const witchTree = build.trees[0];
    witchTree.ascendancyId = "blood_mage";
    witchTree.allocatedNodeIds.push(4001);

    const asWarrior = switchBaseClass(build, "warrior");
    expect(asWarrior.classId).toBe("warrior");
    expect(asWarrior.level).toBe(75);
    expect(asWarrior.activeTreeId).not.toBe(witchTree.id);

    // Swap amulet on Warrior
    asWarrior.equipmentSets[0].slots.Amulet = parseClipboardItem(
      `Rarity: Rare\nShared Locket\nJade Amulet\n--------\n+20 to Strength`,
    );

    // Return to Witch -> Witch tree & ascendancy restored, new amulet kept!
    const backToWitch = switchBaseClass(asWarrior, "witch");
    expect(backToWitch.activeTreeId).toBe(witchTree.id);
    expect(
      backToWitch.trees.find((t) => t.id === backToWitch.activeTreeId)?.ascendancyId,
    ).toBe("blood_mage");
    expect(backToWitch.equipmentSets[0].slots.Amulet?.name).toBe("Shared Locket");
  });

  it("marks unmet item requirements inactive and auto-disables excess cumulative support gems", () => {
    const build = createScratchBuild({ classId: "sorceress", level: 70 });
    // Sorceress has 7 Str. Equip a 100 Str helmet -> marked inactive, excluded from stats.
    build.equipmentSets[0].slots.Helm = {
      id: "heavy-helm",
      name: "Heavy Plate Helm",
      baseName: "Heavy Plate Helm",
      rarity: "Rare",
      ilvl: 70,
      quality: 0,
      corrupted: false,
      sockets: 0,
      runes: [],
      implicits: [],
      explicits: [{ text: "+500 to maximum Life", kind: "explicit" }],
      enchants: [],
      fractured: [],
      properties: { armour: 300 },
      requirements: { str: 100 },
    };

    // Add 3 Strength supports (each costs 5 Str -> total 15 Str > 7 Str available!)
    build.skillSets[0].groups[0].supports.push(
      { id: "s1", gemId: "brutality", name: "Brutality", level: 1, quality: 0, enabled: true, isSupport: true },
      { id: "s2", gemId: "primal_armament", name: "Primal Armament", level: 1, quality: 0, enabled: true, isSupport: true },
      { id: "s3", gemId: "heft", name: "Heft", level: 1, quality: 0, enabled: true, isSupport: true },
    );

    const res = calculateBuild(build);
    expect(res.blocked).toBe(false);
    const helmIssue = res.requirementIssues.find((i) => i.targetId === "heavy-helm");
    expect(helmIssue).toBeDefined();
    expect(helmIssue?.deficits.str).toBe(93);
    // Armour from inactive helm must be excluded
    expect(res.stats?.armour).toBe(0);

    // Main skill stays active, but excess Strength supports are automatically disabled
    const mainSkill = res.skills[0];
    expect(mainSkill.active).toBe(true);
    expect(mainSkill.activeSupports).toHaveLength(1); // Only first 5-Str support fits in 7 Str
    expect(mainSkill.disabledSupports).toHaveLength(2);
    expect(res.supportAttributeDeficits.str).toBeGreaterThan(0);
  });

  it("blocks stats on Spirit deficit without auto-disabling auras and preserves comparison baseline", () => {
    const build = createScratchBuild({ classId: "sorceress", level: 70 });
    // Campaign gives 100 Spirit. Equip +20 Spirit chest & attributes -> 120 Spirit total.
    build.equipmentSets[0].slots.Amulet = parseClipboardItem(
      `Rarity: Rare\nStat Amulet\nJade Amulet\n--------\n+120 to all Attributes`,
    );
    build.equipmentSets[0].slots.BodyArmour = {
      id: "spirit-chest",
      name: "Spirit Robe",
      baseName: "Hexer's Robe",
      rarity: "Rare",
      ilvl: 70,
      quality: 0,
      corrupted: false,
      sockets: 0,
      runes: [],
      implicits: [],
      explicits: [{ text: "+20 to Spirit", kind: "explicit" }],
      enchants: [],
      fractured: [],
      properties: {},
      requirements: {},
    };
    // Add 3 auras: 30 + 60 + 30 = 120 Spirit
    build.skillSets[0].groups.push(
      {
        id: "aura-1",
        label: "Herald of Thunder",
        enabled: true,
        includeInFullDps: false,
        mainGem: { id: "g1", gemId: "herald_of_thunder", name: "Herald of Thunder", level: 1, quality: 0, enabled: true, isSupport: false },
        supports: [],
      },
      {
        id: "aura-2",
        label: "Blasphemy",
        enabled: true,
        includeInFullDps: false,
        mainGem: { id: "g2", gemId: "blasphemy", name: "Blasphemy", level: 1, quality: 0, enabled: true, isSupport: false },
        supports: [],
      },
      {
        id: "aura-3",
        label: "Grim Feast",
        enabled: true,
        includeInFullDps: false,
        mainGem: { id: "g3", gemId: "grim_feast", name: "Grim Feast", level: 1, quality: 0, enabled: true, isSupport: false },
        supports: [],
      },
    );

    const beforeSwap = calculateBuild(build);
    expect(beforeSwap.blocked).toBe(false);
    expect(beforeSwap.spirit.total).toBe(120);
    expect(beforeSwap.spirit.reserved).toBe(120);

    // Swap chest to one without Spirit -> only 100 Spirit available, 20 deficit!
    build.equipmentSets[0].slots.BodyArmour = null;
    const blockedRes = calculateBuild(build, beforeSwap);
    expect(blockedRes.blocked).toBe(true);
    expect(blockedRes.spirit.deficit).toBe(20);
    // Auras must NOT be auto-disabled
    expect(build.skillSets[0].groups.filter((g) => g.enabled)).toHaveLength(4);

    // Player disables one 30-spirit aura -> calculation resumes, compared directly against beforeSwap!
    build.skillSets[0].groups.find((g) => g.id === "aura-1")!.enabled = false;
    const afterFix = calculateBuild(build, beforeSwap);
    expect(afterFix.blocked).toBe(false);
    expect(afterFix.spirit.reserved).toBe(90);
    expect(afterFix.diff?.skills[build.skillSets[0].groups[0].id]?.diff).toBeLessThan(0);
  });

  it("computes Full DPS stacking rules and warns on time-incompatible manual skills", () => {
    const build = createScratchBuild({ classId: "sorceress", level: 75 });
    build.equipmentSets[0].slots.Amulet = parseClipboardItem(
      `Rarity: Rare\nStat Amulet\nJade Amulet\n--------\n+150 to all Attributes`,
    );
    build.skillSets[0].groups.push(
      {
        id: "sg-fireball",
        label: "Fireball",
        enabled: true,
        includeInFullDps: true,
        mainGem: { id: "gf", gemId: "fireball", name: "Fireball", level: 15, quality: 0, enabled: true, isSupport: false },
        supports: [],
      },
      {
        id: "sg-unearth",
        label: "Unearth",
        enabled: true,
        includeInFullDps: true,
        mainGem: { id: "gu", gemId: "unearth", name: "Unearth", level: 15, quality: 0, enabled: true, isSupport: false },
        supports: [],
      },
    );

    const res = calculateBuild(build);
    expect(res.blocked).toBe(false);
    expect(res.fullDps?.timeConflictWarning).toBeDefined();
    expect(res.fullDps?.totalDps).toBeGreaterThan(0);

    // Unchecking second manual skill (Fireball) removes the time-conflict warning
    build.skillSets[0].groups.find((g) => g.id === "sg-fireball")!.includeInFullDps = false;
    const res2 = calculateBuild(build, res);
    expect(res2.fullDps?.timeConflictWarning).toBeUndefined();
  });

  it("propagates approximate markers for known divergences and validates Craft Goal ranges", () => {
    const build = createScratchBuild({ classId: "sorceress", level: 80 });
    const ingenuity = UNIQUE_CATALOG.find((u) => u.id === "ingenuity")!;
    build.equipmentSets[0].slots.Belt = buildUniqueItem(ingenuity);
    const res = calculateBuild(build);
    expect(res.approximations.length).toBeGreaterThan(0);

    // Craft goal range validation
    const ring = parseClipboardItem(`Rarity: Rare\nGoal Ring\nRuby Ring\n--------\nItem Level: 80`);
    const badEmpty = applyPendingRangesToItem(ring, [
      { id: "r1", label: "Интеллект", template: "+{v} to Intelligence", min: 30, max: 35, value: undefined },
    ]);
    expect(badEmpty.ok).toBe(false);

    const badBounds = applyPendingRangesToItem(ring, [
      { id: "r1", label: "Интеллект", template: "+{v} to Intelligence", min: 30, max: 35, value: 40 },
    ]);
    expect(badBounds.ok).toBe(false);

    const good = applyPendingRangesToItem(ring, [
      { id: "r1", label: "Интеллект", template: "+{v} to Intelligence", min: 30, max: 35, value: 32 },
    ]);
    expect(good.ok).toBe(true);
    if (good.ok) {
      expect(good.item.explicits.some((m) => m.text === "+32 to Intelligence")).toBe(true);
    }
  });

  it("migrates older-patch builds into a separate copy leaving original intact", () => {
    const oldBuild = createScratchBuild({ classId: "sorceress", level: 80 });
    oldBuild.patchVersion = "0.2.0";
    oldBuild.trees[0].allocatedNodeIds.push(99991, 99992); // Obsolete nodes

    const { build: migrated, report } = migrateBuildToCurrentPatch(oldBuild);
    expect(migrated.id).not.toBe(oldBuild.id);
    expect(oldBuild.trees[0].allocatedNodeIds).toContain(99991);
    expect(migrated.trees[0].allocatedNodeIds).not.toContain(99991);
    expect(report.changes[0].refundedPoints).toBe(2);
  });

  it("checks engine updates without auto-installing, verifies checksum, and rolls back", async () => {
    const dir = mkdtempSync(join(tmpdir(), "wl-build-upd-"));
    const payload = gzipSync(Buffer.from(JSON.stringify({ patch: "0.3.1", ok: true })));
    const hash = createHash("sha256").update(payload).digest("hex");

    const mockFetch: typeof fetch = async (url) => {
      const s = String(url);
      if (s.endsWith("active.json")) {
        return new Response(
          JSON.stringify({ schema: 1, active: { patch: "0.3.1", sha256: hash } }),
          { status: 200 },
        );
      }
      return new Response(payload, { status: 200 });
    };

    const updater = new BuildEngineUpdater({
      userDir: dir,
      bundledDir: join(dir, "bundled"),
      baseUrl: "https://example.test/build-data/",
      fetchFn: mockFetch,
    });

    const checked = await updater.checkForUpdate();
    expect(checked.updateAvailable?.patch).toBe("0.3.1");
    expect(checked.currentPatch).toBe("0.3.0"); // Not auto-installed!

    const installed = await updater.installUpdate();
    expect(installed.installed).toBe(true);
    expect(installed.status.currentPatch).toBe("0.3.1");
    expect(installed.status.canRollback).toBe(true);

    const rolled = updater.rollback();
    expect(rolled.rolledBack).toBe(true);
    expect(rolled.status.currentPatch).toBe("0.3.0");
  });
});
