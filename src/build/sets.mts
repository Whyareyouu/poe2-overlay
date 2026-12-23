import {
  CURRENT_GAME_PATCH,
  type BuildConfig,
  type BuildDocument,
  type BuildItem,
  type PendingRangeField,
} from "./schema.mts";
import { findClass } from "./catalog.mts";

export type SetKind = "tree" | "equipment" | "skills";

function uid(prefix: string): string {
  return `${prefix}-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`;
}

export function findConfigsUsingSet(
  build: BuildDocument,
  kind: SetKind,
  setId: string | null,
): BuildConfig[] {
  if (!setId) return [];
  return build.configs.filter((c) =>
    kind === "tree"
      ? c.treeId === setId
      : kind === "equipment"
        ? c.equipmentId === setId
        : c.skillSetId === setId,
  );
}

export function isSharedSet(
  build: BuildDocument,
  kind: SetKind,
  setId: string | null,
): boolean {
  return findConfigsUsingSet(build, kind, setId).length > 1;
}

/**
 * Duplicates the currently active set of `kind` and rebinds only the active configuration
 * (and active set pointer) to the newly created copy.
 */
export function cloneSetForActiveConfig(
  build: BuildDocument,
  kind: SetKind,
): BuildDocument {
  const next = structuredClone(build);
  const activeCfg = next.configs.find((c) => c.id === next.activeConfigId);

  if (kind === "tree" && next.activeTreeId) {
    const src = next.trees.find((t) => t.id === next.activeTreeId);
    if (!src) return next;
    const copy = structuredClone(src);
    copy.id = uid("tree");
    copy.name = `${src.name} (копия)`;
    next.trees.push(copy);
    next.activeTreeId = copy.id;
    next.lastTreeByClass[copy.classId] = copy.id;
    if (activeCfg) activeCfg.treeId = copy.id;
  } else if (kind === "equipment" && next.activeEquipmentId) {
    const src = next.equipmentSets.find((e) => e.id === next.activeEquipmentId);
    if (!src) return next;
    const copy = structuredClone(src);
    copy.id = uid("eq");
    copy.name = `${src.name} (копия)`;
    next.equipmentSets.push(copy);
    next.activeEquipmentId = copy.id;
    if (activeCfg) activeCfg.equipmentId = copy.id;
  } else if (kind === "skills" && next.activeSkillSetId) {
    const src = next.skillSets.find((s) => s.id === next.activeSkillSetId);
    if (!src) return next;
    const copy = structuredClone(src);
    copy.id = uid("sk");
    copy.name = `${src.name} (копия)`;
    next.skillSets.push(copy);
    next.activeSkillSetId = copy.id;
    if (activeCfg) activeCfg.skillSetId = copy.id;
  }

  next.updatedAt = Date.now();
  return next;
}

/**
 * Deletes a set and clears ONLY that set field in affected configurations
 * without substituting another set.
 */
export function deleteSet(
  build: BuildDocument,
  kind: SetKind,
  setId: string,
): BuildDocument {
  const next = structuredClone(build);
  if (kind === "tree") {
    next.trees = next.trees.filter((t) => t.id !== setId);
    for (const c of next.configs) {
      if (c.treeId === setId) c.treeId = null;
    }
    if (next.activeTreeId === setId) next.activeTreeId = null;
    for (const [clsId, tId] of Object.entries(next.lastTreeByClass)) {
      if (tId === setId) delete next.lastTreeByClass[clsId];
    }
  } else if (kind === "equipment") {
    next.equipmentSets = next.equipmentSets.filter((e) => e.id !== setId);
    for (const c of next.configs) {
      if (c.equipmentId === setId) c.equipmentId = null;
    }
    if (next.activeEquipmentId === setId) next.activeEquipmentId = null;
  } else {
    next.skillSets = next.skillSets.filter((s) => s.id !== setId);
    for (const c of next.configs) {
      if (c.skillSetId === setId) c.skillSetId = null;
    }
    if (next.activeSkillSetId === setId) next.activeSkillSetId = null;
  }
  next.updatedAt = Date.now();
  return next;
}

/**
 * Switches base class while remembering the last selected tree per class.
 * Level, campaign rewards, equipment sets, and skill sets remain shared across classes.
 */
export function switchBaseClass(
  build: BuildDocument,
  newClassId: string,
): BuildDocument {
  const next = structuredClone(build);
  const cls = findClass(newClassId);
  if (next.activeTreeId) {
    next.lastTreeByClass[next.classId] = next.activeTreeId;
  }
  next.classId = cls.id;

  const rememberedTreeId = next.lastTreeByClass[cls.id];
  const existing =
    (rememberedTreeId
      ? next.trees.find((t) => t.id === rememberedTreeId)
      : undefined) ?? next.trees.find((t) => t.classId === cls.id);

  if (existing) {
    next.activeTreeId = existing.id;
    next.lastTreeByClass[cls.id] = existing.id;
  } else {
    const newTreeId = uid("tree");
    next.trees.push({
      id: newTreeId,
      name: `Дерево (${cls.ruName})`,
      classId: cls.id,
      ascendancyId: "",
      allocatedNodeIds: [cls.startNodeId],
      jewels: {},
      treeVersion: CURRENT_GAME_PATCH,
    });
    next.activeTreeId = newTreeId;
    next.lastTreeByClass[cls.id] = newTreeId;
  }

  const activeCfg = next.configs.find((c) => c.id === next.activeConfigId);
  if (activeCfg) activeCfg.treeId = next.activeTreeId;
  next.updatedAt = Date.now();
  return next;
}

/**
 * Validates and applies user-entered values for Craft Goal range fields.
 * Returns an error string if any field is empty or out of bounds.
 */
export function applyPendingRangesToItem(
  item: BuildItem,
  ranges: PendingRangeField[],
): { ok: true; item: BuildItem } | { ok: false; error: string } {
  for (const r of ranges) {
    if (r.value == null || !Number.isFinite(r.value)) {
      return {
        ok: false,
        error: `Заполните значение для «${r.label}» (от ${r.min} до ${r.max}).`,
      };
    }
    if (r.value < r.min || r.value > r.max) {
      return {
        ok: false,
        error: `Значение «${r.label}» должно быть от ${r.min} до ${r.max}.`,
      };
    }
  }
  const copy = structuredClone(item);
  for (const r of ranges) {
    copy.explicits.push({
      text: r.template.replace("{v}", String(r.value)),
      value: r.value,
      min: r.min,
      max: r.max,
      kind: "explicit",
    });
  }
  return { ok: true, item: copy };
}
