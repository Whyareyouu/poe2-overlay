import { useCallback, useEffect, useRef, useState } from "react";
import {
  AlertTriangle,
  Award,
  Copy,
  Download,
  FileUp,
  FolderOpen,
  GitBranch,
  Plus,
  RefreshCw,
  RotateCcw,
  Save,
  Shield,
  Sparkles,
  Trash2,
  Upload,
  UserRound,
  Waypoints,
} from "lucide-react";
import {
  CURRENT_GAME_PATCH,
  emptySlots,
  type BuildDocument,
  type BuildEngineStatus,
  type BuildItem,
  type BuildSummary,
  type CalcResult,
  type EquipSlot,
  type PatchMigrationReport,
  type TryOnRequest,
} from "../build/schema.mts";
import {
  CAMPAIGN_REWARDS,
  POE2_CLASSES,
  findClass,
  findGem,
} from "../build/catalog.mts";
import {
  createScratchBuild,
  importFromAccount,
} from "../build/importers.mts";
import {
  cloneSetForActiveConfig,
  deleteSet,
  findConfigsUsingSet,
  isSharedSet,
  switchBaseClass,
  type SetKind,
} from "../build/sets.mts";
import type { Hero } from "./profile";
import { Heading, Modal } from "./shared";
import { BuildStatsPanel } from "./BuildStatsPanel";
import { BuildEquipmentTab } from "./BuildEquipmentTab";
import { BuildTreeTab } from "./BuildTreeTab";
import { BuildSkillsTab } from "./BuildSkillsTab";
import "./build.css";

type WorkspaceTab = "equipment" | "tree" | "skills" | "campaign";

type PendingSharedEdit = {
  kind: SetKind;
  setName: string;
  configNames: string[];
  apply: (doc: BuildDocument) => BuildDocument;
};

type PendingSetDelete = {
  kind: SetKind;
  setId: string;
  setName: string;
  configNames: string[];
};

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function BuildHelper({
  hero,
  pendingTryOn,
  onClearTryOn,
}: {
  hero?: Hero;
  pendingTryOn: TryOnRequest | null;
  onClearTryOn: () => void;
}) {
  const [library, setLibrary] = useState<BuildSummary[]>([]);
  const [build, setBuild] = useState<BuildDocument | null>(null);
  const [hasDraft, setHasDraft] = useState(false);
  const [calc, setCalc] = useState<CalcResult | undefined>(undefined);
  const lastValidCalcRef = useRef<CalcResult | undefined>(undefined);

  const [tab, setTab] = useState<WorkspaceTab>("equipment");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [engineStatus, setEngineStatus] = useState<BuildEngineStatus>({
    currentPatch: CURRENT_GAME_PATCH,
    engineKind: "builtin-static",
    canRollback: false,
  });

  // Undo last equipment swap
  const [lastSwap, setLastSwap] = useState<{
    equipmentId: string;
    slot: EquipSlot;
    prevItem: BuildItem | null;
  } | null>(null);

  // Modals
  const [showLibrary, setShowLibrary] = useState(false);
  const [showPobImport, setShowPobImport] = useState(false);
  const [pobInput, setPobInput] = useState("");
  const [pobName, setPobName] = useState("");
  const [showExport, setShowExport] = useState(false);
  const [exportCode, setExportCode] = useState("");
  const [exportWarnings, setExportWarnings] = useState<string[]>([]);
  const [sharedPrompt, setSharedPrompt] = useState<PendingSharedEdit | null>(
    null,
  );
  const [deletePrompt, setDeletePrompt] = useState<PendingSetDelete | null>(
    null,
  );
  const [migrationReport, setMigrationReport] =
    useState<PatchMigrationReport | null>(null);

  const runCalc = useCallback(
    async (doc: BuildDocument, resetBaseline = false) => {
      if (resetBaseline) {
        lastValidCalcRef.current = undefined;
      }
      try {
        const res = await window.lens.build<CalcResult>({
          kind: "calculate",
          build: doc,
          previousValid: lastValidCalcRef.current,
        });
        setCalc(res);
        // Only update baseline when calculation is valid (not blocked)!
        if (!res.blocked && res.stats) {
          lastValidCalcRef.current = res;
        }
      } catch (e) {
        setError(String(e));
      }
    },
    [],
  );

  const refreshLibrary = useCallback(async () => {
    try {
      const list = await window.lens.build<BuildSummary[]>({ kind: "list" });
      setLibrary(list);
      return list;
    } catch (e) {
      setError(String(e));
      return [];
    }
  }, []);

  const openBuildById = useCallback(
    async (buildId: string) => {
      try {
        const loaded = await window.lens.build<{
          id: string;
          hasDraft: boolean;
          saved: BuildDocument;
          active: BuildDocument;
        }>({ kind: "load", buildId });
        setBuild(loaded.active);
        setHasDraft(loaded.hasDraft);
        setLastSwap(null);
        setError("");
        await runCalc(loaded.active, true);
      } catch (e) {
        setError(String(e));
      }
    },
    [runCalc],
  );

  useEffect(() => {
    void (async () => {
      try {
        const st = await window.lens.build<BuildEngineStatus>({
          kind: "engine-status",
        });
        setEngineStatus(st);
      } catch {
        // Ignore if offline or unsupported
      }
      const list = await refreshLibrary();
      if (list.length > 0) {
        await openBuildById(list[0].id);
      }
    })();
  }, [openBuildById, refreshLibrary]);

  useEffect(() => {
    if (pendingTryOn) {
      setTab("equipment");
    }
  }, [pendingTryOn]);

  const mutateBuild = useCallback(
    async (next: BuildDocument) => {
      const stamped = { ...next, updatedAt: Date.now() };
      setBuild(stamped);
      setHasDraft(true);
      try {
        await window.lens.build({ kind: "save-draft", build: stamped });
        await refreshLibrary();
      } catch (e) {
        setError(String(e));
      }
      await runCalc(stamped, false);
    },
    [refreshLibrary, runCalc],
  );

  function guardedSetEdit(
    kind: SetKind,
    apply: (doc: BuildDocument) => BuildDocument,
  ) {
    if (!build) return;
    const setId =
      kind === "tree"
        ? build.activeTreeId
        : kind === "equipment"
          ? build.activeEquipmentId
          : build.activeSkillSetId;
    if (isSharedSet(build, kind, setId)) {
      const cfgs = findConfigsUsingSet(build, kind, setId);
      const setName =
        kind === "tree"
          ? (build.trees.find((t) => t.id === setId)?.name ?? "Дерево")
          : kind === "equipment"
            ? (build.equipmentSets.find((e) => e.id === setId)?.name ??
              "Экипировка")
            : (build.skillSets.find((s) => s.id === setId)?.name ?? "Камни");
      setSharedPrompt({
        kind,
        setName,
        configNames: cfgs.map((c) => c.name),
        apply,
      });
      return;
    }
    void mutateBuild(apply(build));
  }

  async function createNewBuild(doc: BuildDocument) {
    try {
      const created = await window.lens.build<{
        id: string;
        hasDraft: boolean;
        saved: BuildDocument;
        active: BuildDocument;
      }>({ kind: "create", build: doc });
      setBuild(created.active);
      setHasDraft(false);
      setLastSwap(null);
      setError("");
      await refreshLibrary();
      await runCalc(created.active, true);
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleCommitBuild() {
    if (!build) return;
    try {
      const committed = await window.lens.build<{
        active: BuildDocument;
        hasDraft: boolean;
      }>({ kind: "commit", build });
      setBuild(committed.active);
      setHasDraft(false);
      setNotice("Билд сохранён.");
      await refreshLibrary();
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleDiscardDraft() {
    if (!build) return;
    try {
      const restored = await window.lens.build<{
        active: BuildDocument;
        hasDraft: boolean;
      }>({ kind: "discard-draft", buildId: build.id });
      setBuild(restored.active);
      setHasDraft(false);
      setLastSwap(null);
      setNotice("Черновик отброшен. Восстановлена последняя сохранённая версия.");
      await refreshLibrary();
      await runCalc(restored.active, true);
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleImportPob() {
    setError("");
    const text = pobInput.trim();
    if (!text) return;
    try {
      const imported = text.startsWith("<")
        ? await window.lens.build<BuildDocument>({
            kind: "import-pob-xml",
            xml: text,
            name: pobName || undefined,
          })
        : await window.lens.build<BuildDocument>({
            kind: "import-pob-code",
            code: text,
            name: pobName || undefined,
          });
      await createNewBuild(imported);
      setShowPobImport(false);
      setPobInput("");
      setPobName("");
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleImportFile() {
    try {
      const res = await window.lens.build<{
        canceled: boolean;
        build?: BuildDocument;
      }>({ kind: "import-file-dialog" });
      if (!res.canceled && res.build) {
        await createNewBuild(res.build);
        setShowLibrary(false);
      }
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleOpenExport() {
    if (!build) return;
    try {
      const res = await window.lens.build<{
        code: string;
        xml: string;
        warnings: string[];
      }>({ kind: "export-pob-code", build });
      setExportCode(res.code);
      setExportWarnings(res.warnings);
      setShowExport(true);
    } catch (e) {
      setError(String(e));
    }
  }

  async function handleMigratePatch() {
    if (!build) return;
    try {
      const res = await window.lens.build<{
        build: BuildDocument;
        report: PatchMigrationReport;
      }>({ kind: "migrate-patch", build });
      setMigrationReport(res.report);
      setBuild(res.build);
      setHasDraft(false);
      await refreshLibrary();
      await runCalc(res.build, true);
    } catch (e) {
      setError(String(e));
    }
  }

  const activeTree =
    build?.trees.find((t) => t.id === build.activeTreeId) ?? null;
  const activeEquipment =
    build?.equipmentSets.find((e) => e.id === build.activeEquipmentId) ?? null;
  const activeSkillSet =
    build?.skillSets.find((s) => s.id === build.activeSkillSetId) ?? null;

  const needsPatchMigration =
    Boolean(build) &&
    build!.patchVersion !== engineStatus.currentPatch;

  return (
    <div className="bh-root">
      <Heading title="Build Helper">
        <button className="btn bh-btn-sm" onClick={() => setShowLibrary(true)}>
          <FolderOpen size={15} />
          Библиотека ({library.length})
        </button>
        <button
          className="btn bh-btn-sm"
          onClick={() => createNewBuild(createScratchBuild())}
        >
          <Plus size={15} />С нуля
        </button>
        {hero && (
          <button
            className="btn bh-btn-sm"
            onClick={() => createNewBuild(importFromAccount(hero))}
          >
            <UserRound size={15} />
            Из аккаунта ({hero.name})
          </button>
        )}
        <button
          className="btn bh-btn-sm"
          onClick={() => setShowPobImport(true)}
        >
          <FileUp size={15} />
          Импорт PoB 2
        </button>
        {build && (
          <button className="btn bh-btn-sm" onClick={handleOpenExport}>
            <Download size={15} />
            Экспорт
          </button>
        )}
      </Heading>

      {/* Engine update / rollback banner */}
      {engineStatus.updateAvailable && (
        <div className="bh-banner info">
          <span>
            Доступно обновление движка и данных PoE 2 до версии{" "}
            <strong>{engineStatus.updateAvailable.patch}</strong>. Расчёты
            продолжаются на версии {engineStatus.currentPatch} до вашего
            подтверждения.
          </span>
          <div className="bh-row">
            <button
              className="btn main bh-btn-sm"
              onClick={async () => {
                const res = await window.lens.build<{
                  installed: boolean;
                  status: BuildEngineStatus;
                  error?: string;
                }>({ kind: "engine-install-update" });
                setEngineStatus(res.status);
                if (res.error) setError(res.error);
                else setNotice("Движок и данные обновлены.");
              }}
            >
              Установить обновление
            </button>
          </div>
        </div>
      )}

      {error && (
        <div className="bh-banner danger">
          <span>{error}</span>
          <button className="btn bh-btn-sm" onClick={() => setError("")}>
            Скрыть
          </button>
        </div>
      )}

      {notice && (
        <div className="bh-banner info">
          <span>{notice}</span>
          <button className="btn bh-btn-sm" onClick={() => setNotice("")}>
            OK
          </button>
        </div>
      )}

      {!build ? (
        <div className="bh-panel" style={{ padding: 24, alignItems: "center" }}>
          <Waypoints size={40} className="gold" />
          <h3>Начните работу с билдом</h3>
          <p className="muted small">
            Создайте сборку с нуля, скопируйте персонажа из аккаунта или
            импортируйте код / XML из Path of Building 2.
          </p>
          <div className="bh-row">
            <button
              className="btn main"
              onClick={() => createNewBuild(createScratchBuild())}
            >
              <Plus size={16} />
              Создать с нуля
            </button>
            {hero && (
              <button
                className="btn"
                onClick={() => createNewBuild(importFromAccount(hero))}
              >
                <UserRound size={16} />
                Из аккаунта ({hero.name})
              </button>
            )}
            <button className="btn" onClick={() => setShowPobImport(true)}>
              <FileUp size={16} />
              Код / XML PoB 2
            </button>
            <button className="btn" onClick={handleImportFile}>
              <Upload size={16} />
              Открыть файл
            </button>
          </div>
        </div>
      ) : (
        <>
          {/* Build Header & Draft Controls */}
          <div className="bh-topbar">
            <input
              aria-label="Название билда"
              value={build.name}
              style={{ fontWeight: 600, minWidth: 180 }}
              onChange={(e) =>
                void mutateBuild({ ...build, name: e.target.value })
              }
            />
            <select
              aria-label="Класс персонажа"
              value={build.classId}
              onChange={(e) =>
                void mutateBuild(switchBaseClass(build, e.target.value))
              }
            >
              {POE2_CLASSES.map((c) => (
                <option key={c.id} value={c.id}>
                  {c.ruName} ({c.name})
                </option>
              ))}
            </select>
            <label className="small muted">Ур.</label>
            <input
              type="number"
              min={1}
              max={100}
              value={build.level}
              style={{ width: 58 }}
              onChange={(e) =>
                void mutateBuild({
                  ...build,
                  level: Math.max(
                    1,
                    Math.min(100, Number(e.target.value) || 1),
                  ),
                })
              }
            />
            <span className="bh-badge">Патч {build.patchVersion}</span>
            {hasDraft && (
              <span className="bh-badge draft">Черновик (автосохранение)</span>
            )}
            <div style={{ marginLeft: "auto" }} className="bh-row">
              {hasDraft && (
                <>
                  <button
                    className="btn main bh-btn-sm"
                    onClick={handleCommitBuild}
                  >
                    <Save size={14} />
                    Сохранить билд
                  </button>
                  <button
                    className="btn bh-btn-sm"
                    onClick={handleDiscardDraft}
                  >
                    <RotateCcw size={14} />
                    Отбросить черновик
                  </button>
                </>
              )}
              {engineStatus.canRollback && (
                <button
                  className="btn bh-btn-sm"
                  onClick={async () => {
                    const res = await window.lens.build<{
                      rolledBack: boolean;
                      status: BuildEngineStatus;
                      error?: string;
                    }>({ kind: "engine-rollback" });
                    setEngineStatus(res.status);
                    if (res.error) setError(res.error);
                    else setNotice("Выполнен откат движка на предыдущую версию.");
                  }}
                >
                  Откат ({engineStatus.previousPatch})
                </button>
              )}
              <button
                className="btn bh-btn-sm"
                title="Проверить обновления движка и данных"
                onClick={async () => {
                  const st = await window.lens.build<BuildEngineStatus>({
                    kind: "engine-check-update",
                  });
                  setEngineStatus(st);
                  if (!st.updateAvailable) {
                    setNotice(
                      `Установлена актуальная версия данных (${st.currentPatch}).`,
                    );
                  }
                }}
              >
                <RefreshCw size={13} />
              </button>
            </div>
          </div>

          {/* Patch Migration Offer */}
          {needsPatchMigration && (
            <div className="bh-banner">
              <span>
                Этот билд создан для патча <strong>{build.patchVersion}</strong>{" "}
                (текущий патч: <strong>{engineStatus.currentPatch}</strong>).
                Перенести сборку в отдельную копию? Исходный билд останется без
                изменений.
              </span>
              <button
                className="btn main bh-btn-sm"
                onClick={handleMigratePatch}
              >
                Перенести в копию
              </button>
            </div>
          )}

          {/* Named Configs & Independent Set Selectors */}
          <div className="bh-bar">
            <div className="bh-set-group">
              <label>Конфигурация:</label>
              <select
                value={build.activeConfigId ?? ""}
                onChange={(e) => {
                  const cfg = build.configs.find(
                    (c) => c.id === e.target.value,
                  );
                  if (!cfg) return;
                  const tree = build.trees.find((t) => t.id === cfg.treeId);
                  void mutateBuild({
                    ...build,
                    activeConfigId: cfg.id,
                    activeTreeId: cfg.treeId,
                    activeEquipmentId: cfg.equipmentId,
                    activeSkillSetId: cfg.skillSetId,
                    classId: tree?.classId ?? build.classId,
                  });
                }}
              >
                {build.configs.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
              <button
                className="btn bh-btn-sm"
                title="Сохранить текущее сочетание как новую конфигурацию"
                onClick={() => {
                  const id = uid("cfg");
                  const nextCfg = {
                    id,
                    name: `Конфигурация ${build.configs.length + 1}`,
                    treeId: build.activeTreeId,
                    equipmentId: build.activeEquipmentId,
                    skillSetId: build.activeSkillSetId,
                  };
                  void mutateBuild({
                    ...build,
                    configs: [...build.configs, nextCfg],
                    activeConfigId: id,
                  });
                }}
              >
                <Plus size={13} />
              </button>
            </div>

            {/* Tree selector */}
            <div className="bh-set-group">
              <label>Дерево:</label>
              <select
                value={build.activeTreeId ?? ""}
                onChange={(e) => {
                  const tId = e.target.value || null;
                  const t = build.trees.find((x) => x.id === tId);
                  const next = structuredClone(build);
                  next.activeTreeId = tId;
                  if (t) {
                    next.classId = t.classId;
                    next.lastTreeByClass[t.classId] = t.id;
                  }
                  const cfg = next.configs.find(
                    (c) => c.id === next.activeConfigId,
                  );
                  if (cfg) cfg.treeId = tId;
                  void mutateBuild(next);
                }}
              >
                {!build.activeTreeId && (
                  <option value="">Выберите дерево…</option>
                )}
                {build.trees.map((t) => (
                  <option key={t.id} value={t.id}>
                    {t.name} ({findClass(t.classId).ruName})
                  </option>
                ))}
              </select>
              <button
                className="btn bh-btn-sm"
                title="Дублировать дерево"
                disabled={!activeTree}
                onClick={() => {
                  if (!activeTree) return;
                  const copy = structuredClone(activeTree);
                  copy.id = uid("tree");
                  copy.name = `${activeTree.name} (копия)`;
                  const next = structuredClone(build);
                  next.trees.push(copy);
                  next.activeTreeId = copy.id;
                  next.lastTreeByClass[copy.classId] = copy.id;
                  const cfg = next.configs.find(
                    (c) => c.id === next.activeConfigId,
                  );
                  if (cfg) cfg.treeId = copy.id;
                  void mutateBuild(next);
                }}
              >
                <Copy size={12} />
              </button>
              <button
                className="btn bh-btn-sm"
                title="Удалить дерево"
                disabled={!activeTree}
                onClick={() => {
                  if (!activeTree) return;
                  const affected = findConfigsUsingSet(
                    build,
                    "tree",
                    activeTree.id,
                  );
                  setDeletePrompt({
                    kind: "tree",
                    setId: activeTree.id,
                    setName: activeTree.name,
                    configNames: affected.map((c) => c.name),
                  });
                }}
              >
                <Trash2 size={12} />
              </button>
            </div>

            {/* Equipment set selector */}
            <div className="bh-set-group">
              <label>Экипировка:</label>
              <select
                value={build.activeEquipmentId ?? ""}
                onChange={(e) => {
                  const eId = e.target.value || null;
                  const next = structuredClone(build);
                  next.activeEquipmentId = eId;
                  const cfg = next.configs.find(
                    (c) => c.id === next.activeConfigId,
                  );
                  if (cfg) cfg.equipmentId = eId;
                  void mutateBuild(next);
                }}
              >
                {!build.activeEquipmentId && (
                  <option value="">Выберите комплект экипировки…</option>
                )}
                {build.equipmentSets.map((eq) => (
                  <option key={eq.id} value={eq.id}>
                    {eq.name}
                  </option>
                ))}
              </select>
              <button
                className="btn bh-btn-sm"
                title="Дублировать комплект экипировки"
                disabled={!activeEquipment}
                onClick={() => {
                  if (!activeEquipment) return;
                  const copy = structuredClone(activeEquipment);
                  copy.id = uid("eq");
                  copy.name = `${activeEquipment.name} (копия)`;
                  const next = structuredClone(build);
                  next.equipmentSets.push(copy);
                  next.activeEquipmentId = copy.id;
                  const cfg = next.configs.find(
                    (c) => c.id === next.activeConfigId,
                  );
                  if (cfg) cfg.equipmentId = copy.id;
                  void mutateBuild(next);
                }}
              >
                <Copy size={12} />
              </button>
              <button
                className="btn bh-btn-sm"
                title="Удалить комплект экипировки"
                disabled={!activeEquipment}
                onClick={() => {
                  if (!activeEquipment) return;
                  const affected = findConfigsUsingSet(
                    build,
                    "equipment",
                    activeEquipment.id,
                  );
                  setDeletePrompt({
                    kind: "equipment",
                    setId: activeEquipment.id,
                    setName: activeEquipment.name,
                    configNames: affected.map((c) => c.name),
                  });
                }}
              >
                <Trash2 size={12} />
              </button>
            </div>

            {/* Skill set selector */}
            <div className="bh-set-group">
              <label>Камни:</label>
              <select
                value={build.activeSkillSetId ?? ""}
                onChange={(e) => {
                  const sId = e.target.value || null;
                  const next = structuredClone(build);
                  next.activeSkillSetId = sId;
                  const cfg = next.configs.find(
                    (c) => c.id === next.activeConfigId,
                  );
                  if (cfg) cfg.skillSetId = sId;
                  void mutateBuild(next);
                }}
              >
                {!build.activeSkillSetId && (
                  <option value="">Выберите набор камней…</option>
                )}
                {build.skillSets.map((ss) => (
                  <option key={ss.id} value={ss.id}>
                    {ss.name}
                  </option>
                ))}
              </select>
              <button
                className="btn bh-btn-sm"
                title="Дублировать набор камней"
                disabled={!activeSkillSet}
                onClick={() => {
                  if (!activeSkillSet) return;
                  const copy = structuredClone(activeSkillSet);
                  copy.id = uid("sk");
                  copy.name = `${activeSkillSet.name} (копия)`;
                  const next = structuredClone(build);
                  next.skillSets.push(copy);
                  next.activeSkillSetId = copy.id;
                  const cfg = next.configs.find(
                    (c) => c.id === next.activeConfigId,
                  );
                  if (cfg) cfg.skillSetId = copy.id;
                  void mutateBuild(next);
                }}
              >
                <Copy size={12} />
              </button>
              <button
                className="btn bh-btn-sm"
                title="Удалить набор камней"
                disabled={!activeSkillSet}
                onClick={() => {
                  if (!activeSkillSet) return;
                  const affected = findConfigsUsingSet(
                    build,
                    "skills",
                    activeSkillSet.id,
                  );
                  setDeletePrompt({
                    kind: "skills",
                    setId: activeSkillSet.id,
                    setName: activeSkillSet.name,
                    configNames: affected.map((c) => c.name),
                  });
                }}
              >
                <Trash2 size={12} />
              </button>
            </div>
          </div>

          {/* Incomplete Account Data Banner */}
          {(build.missingData.passiveTree ||
            build.missingData.equipment ||
            build.missingData.skills ||
            build.missingData.jewels) && (
            <div className="bh-banner">
              <div>
                <strong>Неполные данные из аккаунта.</strong> Редактор доступен
                сразу, но итоговый расчёт начнётся после заполнения пропусков:
                <div className="bh-row" style={{ marginTop: 6 }}>
                  {build.missingData.passiveTree && (
                    <button
                      className="btn bh-btn-sm"
                      onClick={() => {
                        setTab("tree");
                        void mutateBuild({
                          ...build,
                          missingData: {
                            ...build.missingData,
                            passiveTree: false,
                          },
                        });
                      }}
                    >
                      Подтвердить дерево пассивных навыков
                    </button>
                  )}
                  {build.missingData.equipment && (
                    <button
                      className="btn bh-btn-sm"
                      onClick={() => {
                        setTab("equipment");
                        void mutateBuild({
                          ...build,
                          missingData: {
                            ...build.missingData,
                            equipment: false,
                          },
                        });
                      }}
                    >
                      Подтвердить экипировку
                    </button>
                  )}
                  {build.missingData.skills && (
                    <button
                      className="btn bh-btn-sm"
                      onClick={() => {
                        setTab("skills");
                        void mutateBuild({
                          ...build,
                          missingData: { ...build.missingData, skills: false },
                        });
                      }}
                    >
                      Подтвердить умения и камни
                    </button>
                  )}
                  {build.missingData.jewels && (
                    <button
                      className="btn bh-btn-sm"
                      onClick={() => {
                        void mutateBuild({
                          ...build,
                          missingData: { ...build.missingData, jewels: false },
                        });
                      }}
                    >
                      Подтвердить отсутствие самоцветов
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {/* Spirit Deficit Banner (Player chooses what to disable!) */}
          {calc && calc.spirit.deficit > 0 && (
            <div className="bh-banner danger">
              <div style={{ flex: 1 }}>
                <strong>
                  <AlertTriangle
                    size={15}
                    style={{ verticalAlign: "middle" }}
                  />{" "}
                  Не хватает {calc.spirit.deficit} духа
                </strong>{" "}
                (доступно {calc.spirit.total}, зарезервировано{" "}
                {calc.spirit.reserved}). Выберите, какие умения отключить:
                <div className="bh-row" style={{ marginTop: 6 }}>
                  {calc.spirit.entries
                    .filter((e) => e.enabled)
                    .map((entry) => (
                      <button
                        key={entry.groupId}
                        className="btn bh-btn-sm"
                        onClick={() =>
                          guardedSetEdit("skills", (doc) => {
                            const next = structuredClone(doc);
                            const ss = next.skillSets.find(
                              (s) => s.id === next.activeSkillSetId,
                            );
                            const grp = ss?.groups.find(
                              (g) => g.id === entry.groupId,
                            );
                            if (grp) grp.enabled = false;
                            return next;
                          })
                        }
                      >
                        Отключить «{entry.skillName}» (−{entry.cost} духа)
                      </button>
                    ))}
                </div>
              </div>
            </div>
          )}

          {/* Main 2-Column Layout */}
          <div className="bh-layout">
            <BuildStatsPanel
              calc={calc}
              selectedSkillGroupId={build.selectedSkillGroupId}
              onSelectSkill={(groupId) =>
                setBuild((prev) =>
                  prev ? { ...prev, selectedSkillGroupId: groupId } : prev,
                )
              }
              onToggleFullDps={(groupId, include) =>
                guardedSetEdit("skills", (doc) => {
                  const next = structuredClone(doc);
                  const ss = next.skillSets.find(
                    (s) => s.id === next.activeSkillSetId,
                  );
                  const grp = ss?.groups.find((g) => g.id === groupId);
                  if (grp) grp.includeInFullDps = include;
                  return next;
                })
              }
            />

            <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div className="bh-tabs">
                <button
                  className={
                    "bh-tab" + (tab === "equipment" ? " active" : "")
                  }
                  onClick={() => setTab("equipment")}
                >
                  <Shield size={15} />
                  Экипировка
                </button>
                <button
                  className={"bh-tab" + (tab === "tree" ? " active" : "")}
                  onClick={() => setTab("tree")}
                >
                  <GitBranch size={15} />
                  Дерево пассивных навыков
                </button>
                <button
                  className={"bh-tab" + (tab === "skills" ? " active" : "")}
                  onClick={() => setTab("skills")}
                >
                  <Sparkles size={15} />
                  Камни умений
                </button>
                <button
                  className={
                    "bh-tab" + (tab === "campaign" ? " active" : "")
                  }
                  onClick={() => setTab("campaign")}
                >
                  <Award size={15} />
                  Награды кампании
                </button>
              </div>

              {tab === "equipment" && (
                <BuildEquipmentTab
                  equipment={activeEquipment}
                  issues={calc?.requirementIssues ?? []}
                  canUndoSwap={
                    Boolean(lastSwap) &&
                    lastSwap?.equipmentId === build.activeEquipmentId
                  }
                  onUndoSwap={() => {
                    if (!lastSwap) return;
                    const { slot, prevItem } = lastSwap;
                    guardedSetEdit("equipment", (doc) => {
                      const next = structuredClone(doc);
                      const eq = next.equipmentSets.find(
                        (e) => e.id === next.activeEquipmentId,
                      );
                      if (eq) eq.slots[slot] = prevItem;
                      return next;
                    });
                    setLastSwap(null);
                  }}
                  onEquipItem={(slot, item) => {
                    const prevItem = activeEquipment?.slots[slot] ?? null;
                    guardedSetEdit("equipment", (doc) => {
                      const next = structuredClone(doc);
                      const eq = next.equipmentSets.find(
                        (e) => e.id === next.activeEquipmentId,
                      );
                      if (eq) {
                        eq.slots[slot] = item;
                        setLastSwap({
                          equipmentId: eq.id,
                          slot,
                          prevItem,
                        });
                      }
                      return next;
                    });
                  }}
                  onRemoveItem={(slot) => {
                    const prevItem = activeEquipment?.slots[slot] ?? null;
                    guardedSetEdit("equipment", (doc) => {
                      const next = structuredClone(doc);
                      const eq = next.equipmentSets.find(
                        (e) => e.id === next.activeEquipmentId,
                      );
                      if (eq) {
                        eq.slots[slot] = null;
                        setLastSwap({
                          equipmentId: eq.id,
                          slot,
                          prevItem,
                        });
                      }
                      return next;
                    });
                  }}
                  onSwitchWeaponSet={(setNum) =>
                    guardedSetEdit("equipment", (doc) => {
                      const next = structuredClone(doc);
                      const eq = next.equipmentSets.find(
                        (e) => e.id === next.activeEquipmentId,
                      );
                      if (eq) eq.activeWeaponSet = setNum;
                      return next;
                    })
                  }
                  pendingTryOn={pendingTryOn}
                  onClearTryOn={onClearTryOn}
                />
              )}

              {tab === "tree" && (
                <BuildTreeTab
                  tree={activeTree}
                  pointsUsed={calc?.stats?.passivePointsUsed ?? 0}
                  pointsTotal={calc?.stats?.passivePointsTotal ?? build.level + 23}
                  onToggleNode={(nodeId) =>
                    guardedSetEdit("tree", (doc) => {
                      const next = structuredClone(doc);
                      const t = next.trees.find(
                        (x) => x.id === next.activeTreeId,
                      );
                      if (!t) return next;
                      const exists = t.allocatedNodeIds.includes(nodeId);
                      t.allocatedNodeIds = exists
                        ? t.allocatedNodeIds.filter((id) => id !== nodeId)
                        : [...t.allocatedNodeIds, nodeId];
                      return next;
                    })
                  }
                  onChangeAscendancy={(ascId) =>
                    guardedSetEdit("tree", (doc) => {
                      const next = structuredClone(doc);
                      const t = next.trees.find(
                        (x) => x.id === next.activeTreeId,
                      );
                      if (t) t.ascendancyId = ascId;
                      return next;
                    })
                  }
                  onSetJewel={(nodeId, jewel) =>
                    guardedSetEdit("tree", (doc) => {
                      const next = structuredClone(doc);
                      const t = next.trees.find(
                        (x) => x.id === next.activeTreeId,
                      );
                      if (!t) return next;
                      if (jewel) {
                        t.jewels[String(nodeId)] = jewel;
                        if (!t.allocatedNodeIds.includes(nodeId)) {
                          t.allocatedNodeIds.push(nodeId);
                        }
                      } else {
                        delete t.jewels[String(nodeId)];
                      }
                      return next;
                    })
                  }
                />
              )}

              {tab === "skills" && (
                <BuildSkillsTab
                  skillSet={activeSkillSet}
                  calc={calc}
                  onAddGroup={(gemId) => {
                    const cat = findGem(gemId);
                    if (!cat) return;
                    guardedSetEdit("skills", (doc) => {
                      const next = structuredClone(doc);
                      const ss = next.skillSets.find(
                        (s) => s.id === next.activeSkillSetId,
                      );
                      if (!ss) return next;
                      const grpId = uid("sg");
                      ss.groups.push({
                        id: grpId,
                        label: cat.ruName,
                        enabled: true,
                        includeInFullDps: !cat.isAura,
                        mainGem: {
                          id: uid("gem"),
                          gemId: cat.id,
                          name: cat.name,
                          level: Math.min(20, Math.max(1, Math.floor(doc.level / 4))),
                          quality: 0,
                          enabled: true,
                          isSupport: false,
                        },
                        supports: [],
                      });
                      next.selectedSkillGroupId = grpId;
                      return next;
                    });
                  }}
                  onRemoveGroup={(groupId) =>
                    guardedSetEdit("skills", (doc) => {
                      const next = structuredClone(doc);
                      const ss = next.skillSets.find(
                        (s) => s.id === next.activeSkillSetId,
                      );
                      if (ss) {
                        ss.groups = ss.groups.filter((g) => g.id !== groupId);
                      }
                      return next;
                    })
                  }
                  onUpdateGroup={(groupId, patch) =>
                    guardedSetEdit("skills", (doc) => {
                      const next = structuredClone(doc);
                      const ss = next.skillSets.find(
                        (s) => s.id === next.activeSkillSetId,
                      );
                      const grp = ss?.groups.find((g) => g.id === groupId);
                      if (grp) Object.assign(grp, patch);
                      return next;
                    })
                  }
                  onAddSupport={(groupId, gemId) => {
                    const cat = findGem(gemId);
                    if (!cat) return;
                    guardedSetEdit("skills", (doc) => {
                      const next = structuredClone(doc);
                      const ss = next.skillSets.find(
                        (s) => s.id === next.activeSkillSetId,
                      );
                      const grp = ss?.groups.find((g) => g.id === groupId);
                      if (grp) {
                        grp.supports.push({
                          id: uid("sup"),
                          gemId: cat.id,
                          name: cat.name,
                          level: 20,
                          quality: 0,
                          enabled: true,
                          isSupport: true,
                        });
                      }
                      return next;
                    });
                  }}
                  onRemoveSupport={(groupId, supportId) =>
                    guardedSetEdit("skills", (doc) => {
                      const next = structuredClone(doc);
                      const ss = next.skillSets.find(
                        (s) => s.id === next.activeSkillSetId,
                      );
                      const grp = ss?.groups.find((g) => g.id === groupId);
                      if (grp) {
                        grp.supports = grp.supports.filter(
                          (s) => s.id !== supportId,
                        );
                      }
                      return next;
                    })
                  }
                />
              )}

              {tab === "campaign" && (
                <div className="bh-panel">
                  <h3>Награды кампании Path of Exile 2</h3>
                  <p className="small muted">
                    Постоянные бонусы кампании общие для всех классов внутри
                    билда.
                  </p>
                  {CAMPAIGN_REWARDS.map((r) => {
                    const active = build.campaignRewards.includes(r.id);
                    return (
                      <label
                        key={r.id}
                        className="bh-stat-row"
                        style={{ cursor: "pointer" }}
                      >
                        <span className="bh-row">
                          <input
                            type="checkbox"
                            checked={active}
                            onChange={() => {
                              let nextRewards = active
                                ? build.campaignRewards.filter(
                                    (x) => x !== r.id,
                                  )
                                : [...build.campaignRewards, r.id];
                              if (!active && r.exclusiveGroup) {
                                const sameGroup = new Set(
                                  CAMPAIGN_REWARDS.filter(
                                    (x) =>
                                      x.exclusiveGroup === r.exclusiveGroup &&
                                      x.id !== r.id,
                                  ).map((x) => x.id),
                                );
                                nextRewards = nextRewards.filter(
                                  (x) => !sameGroup.has(x),
                                );
                              }
                              void mutateBuild({
                                ...build,
                                campaignRewards: nextRewards,
                              });
                            }}
                          />
                          <span>
                            <strong>{r.act}:</strong> {r.label}
                          </span>
                        </span>
                      </label>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </>
      )}

      {/* Local Library Modal */}
      {showLibrary && (
        <Modal
          title="Локальная библиотека билдов"
          close={() => setShowLibrary(false)}
        >
          <div className="bh-row">
            <button className="btn bh-btn-sm" onClick={handleImportFile}>
              <Upload size={14} />
              Импорт файла (.wlbuild.json / .xml)
            </button>
            <button
              className="btn bh-btn-sm"
              onClick={() => {
                setShowLibrary(false);
                setShowPobImport(true);
              }}
            >
              <FileUp size={14} />
              Код PoB 2
            </button>
          </div>
          <div className="bh-modal-list">
            {library.length === 0 && (
              <p className="muted small">Библиотека пуста.</p>
            )}
            {library.map((item) => (
              <div key={item.id} className="bh-skill-row">
                <div
                  style={{ flex: 1 }}
                  onClick={() => {
                    void openBuildById(item.id);
                    setShowLibrary(false);
                  }}
                >
                  <strong>{item.name}</strong>
                  <div className="small muted">
                    {findClass(item.classId).ruName} · Ур. {item.level} · Патч{" "}
                    {item.patchVersion}
                    {item.hasDraft ? " · Есть черновик" : ""}
                  </div>
                </div>
                <button
                  className="btn bh-btn-sm"
                  title="Дублировать"
                  onClick={async () => {
                    const loaded = await window.lens.build<{
                      active: BuildDocument;
                    }>({ kind: "load", buildId: item.id });
                    const copy = structuredClone(loaded.active);
                    copy.id = uid("build");
                    copy.name = `${copy.name} (копия)`;
                    await createNewBuild(copy);
                    setShowLibrary(false);
                  }}
                >
                  <Copy size={13} />
                </button>
                <button
                  className="btn bh-btn-sm"
                  title="Удалить"
                  onClick={async () => {
                    await window.lens.build({
                      kind: "delete",
                      buildId: item.id,
                    });
                    const list = await refreshLibrary();
                    if (build?.id === item.id) {
                      if (list.length > 0) await openBuildById(list[0].id);
                      else {
                        setBuild(null);
                        setCalc(undefined);
                      }
                    }
                  }}
                >
                  <Trash2 size={13} />
                </button>
              </div>
            ))}
          </div>
        </Modal>
      )}

      {/* PoB 2 Import Modal */}
      {showPobImport && (
        <Modal
          title="Импорт из Path of Building 2"
          close={() => setShowPobImport(false)}
        >
          <div className="bh-field">
            <label>Название билда (необязательно)</label>
            <input
              placeholder="Например, Spark Stormweaver"
              value={pobName}
              onChange={(e) => setPobName(e.target.value)}
            />
          </div>
          <div className="bh-field">
            <label>Код билда PoB 2 или содержимое XML</label>
            <textarea
              rows={8}
              placeholder="Вставьте сжатый код PoB 2 или XML…"
              value={pobInput}
              onChange={(e) => setPobInput(e.target.value)}
            />
          </div>
          <div className="bh-row" style={{ justifyContent: "flex-end" }}>
            <button className="btn" onClick={handleImportFile}>
              Выбрать XML-файл
            </button>
            <button className="btn main" onClick={handleImportPob}>
              Импортировать
            </button>
          </div>
        </Modal>
      )}

      {/* Export Modal */}
      {showExport && build && (
        <Modal title="Экспорт билда" close={() => setShowExport(false)}>
          <div className="bh-row">
            <button
              className="btn main"
              onClick={async () => {
                const res = await window.lens.build<{ canceled: boolean }>({
                  kind: "export-wl-file",
                  build,
                });
                if (!res.canceled) setNotice("Файл Wraeclast Lens сохранён.");
              }}
            >
              <Download size={14} />
              Файл Wraeclast Lens (.wlbuild.json)
            </button>
            <button
              className="btn"
              onClick={async () => {
                const res = await window.lens.build<{ canceled: boolean }>({
                  kind: "export-pob-xml-file",
                  build,
                });
                if (!res.canceled) setNotice("XML-файл PoB 2 сохранён.");
              }}
            >
              <Download size={14} />
              XML-файл PoB 2
            </button>
          </div>

          {exportWarnings.length > 0 && (
            <div className="bh-banner">
              <div>
                <strong>Предупреждения при экспорте в PoB 2:</strong>
                <ul style={{ margin: "4px 0 0 18px", padding: 0 }}>
                  {exportWarnings.map((w, i) => (
                    <li key={i}>{w}</li>
                  ))}
                </ul>
              </div>
            </div>
          )}

          <div className="bh-field">
            <label>Текстовый код Path of Building 2</label>
            <textarea rows={4} readOnly value={exportCode} />
            <button
              className="btn bh-btn-sm"
              style={{ alignSelf: "flex-start" }}
              onClick={() => {
                void navigator.clipboard.writeText(exportCode);
                setNotice("Код PoB 2 скопирован в буфер обмена.");
              }}
            >
              <Copy size={13} />
              Копировать код PoB 2
            </button>
          </div>
        </Modal>
      )}

      {/* Shared-Set Edit Confirmation Modal */}
      {sharedPrompt && build && (
        <Modal
          title="Редактирование общего набора"
          close={() => setSharedPrompt(null)}
        >
          <p>
            Набор <strong>«{sharedPrompt.setName}»</strong> используется в
            нескольких конфигурациях:{" "}
            <strong>{sharedPrompt.configNames.join(", ")}</strong>.
          </p>
          <p className="small muted">
            Изменить набор во всех связанных конфигурациях или создать отдельную
            копию для текущей?
          </p>
          <div className="bh-row" style={{ justifyContent: "flex-end" }}>
            <button className="btn" onClick={() => setSharedPrompt(null)}>
              Отмена
            </button>
            <button
              className="btn"
              onClick={() => {
                const cloned = cloneSetForActiveConfig(
                  build,
                  sharedPrompt.kind,
                );
                const next = sharedPrompt.apply(cloned);
                setSharedPrompt(null);
                void mutateBuild(next);
              }}
            >
              Создать копию
            </button>
            <button
              className="btn main"
              onClick={() => {
                const next = sharedPrompt.apply(build);
                setSharedPrompt(null);
                void mutateBuild(next);
              }}
            >
              Изменить везде
            </button>
          </div>
        </Modal>
      )}

      {/* Delete Used Set Warning Modal */}
      {deletePrompt && build && (
        <Modal
          title="Удаление набора"
          close={() => setDeletePrompt(null)}
        >
          <p>
            Удалить набор <strong>«{deletePrompt.setName}»</strong>?
          </p>
          {deletePrompt.configNames.length > 0 && (
            <div className="bh-banner">
              Затронутые конфигурации:{" "}
              <strong>{deletePrompt.configNames.join(", ")}</strong>. Поле этого
              набора в них будет очищено (другой набор автоматически не
              подставится).
            </div>
          )}
          <div className="bh-row" style={{ justifyContent: "flex-end" }}>
            <button className="btn" onClick={() => setDeletePrompt(null)}>
              Отмена
            </button>
            <button
              className="btn main"
              onClick={() => {
                const next = deleteSet(
                  build,
                  deletePrompt.kind,
                  deletePrompt.setId,
                );
                setDeletePrompt(null);
                void mutateBuild(next);
              }}
            >
              Удалить набор
            </button>
          </div>
        </Modal>
      )}

      {/* Patch Migration Report Modal */}
      {migrationReport && (
        <Modal
          title={`Перенос на патч ${migrationReport.toPatch}`}
          close={() => setMigrationReport(null)}
        >
          <p>
            Создана отдельная копия билда для патча{" "}
            <strong>{migrationReport.toPatch}</strong>. Исходный билд патча{" "}
            {migrationReport.fromPatch} остался без изменений.
          </p>
          {migrationReport.changes.length === 0 ? (
            <p className="small muted">
              Все пассивные узлы и связи полностью совместимы.
            </p>
          ) : (
            <div className="bh-modal-list">
              {migrationReport.changes.map((c) => (
                <div key={c.treeId} className="bh-skill-card">
                  <strong>Дерево «{c.treeName}»</strong>
                  <div className="small">
                    Удалено устаревших узлов: {c.removedNodeIds.length} (возвращено
                    очков: {c.refundedPoints}).
                  </div>
                  {c.affectedConfigs.length > 0 && (
                    <div className="small muted">
                      Затронутые конфигурации: {c.affectedConfigs.join(", ")}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}
          <div className="bh-row" style={{ justifyContent: "flex-end" }}>
            <button
              className="btn main"
              onClick={() => setMigrationReport(null)}
            >
              Понятно
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
