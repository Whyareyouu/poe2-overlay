import { useEffect, useState } from "react";
import {
  ClipboardPaste,
  Hammer,
  Plus,
  RotateCcw,
  Sparkles,
  Trash2,
} from "lucide-react";
import {
  EQUIP_SLOTS,
  SLOT_LABELS,
  type BuildItem,
  type EquipSlot,
  type EquipmentSet,
  type ItemRarity,
  type PendingRangeField,
  type RequirementIssue,
  type TryOnRequest,
} from "../build/schema.mts";
import {
  BASE_ITEMS_CATALOG,
  CONSTRUCTOR_MOD_TEMPLATES,
  RUNE_CATALOG,
  UNIQUE_CATALOG,
  buildUniqueItem,
  candidateSlotsForItem,
} from "../build/catalog.mts";
import { parseClipboardItem } from "../build/importers.mts";
import { applyPendingRangesToItem } from "../build/sets.mts";
import { Modal } from "./shared";

export function BuildEquipmentTab({
  equipment,
  issues,
  canUndoSwap,
  onUndoSwap,
  onEquipItem,
  onRemoveItem,
  onSwitchWeaponSet,
  pendingTryOn,
  onClearTryOn,
}: {
  equipment: EquipmentSet | null;
  issues: RequirementIssue[];
  canUndoSwap: boolean;
  onUndoSwap: () => void;
  onEquipItem: (slot: EquipSlot, item: BuildItem) => void;
  onRemoveItem: (slot: EquipSlot) => void;
  onSwitchWeaponSet: (set: 1 | 2) => void;
  pendingTryOn: TryOnRequest | null;
  onClearTryOn: () => void;
}) {
  const [modal, setModal] = useState<
    null | "constructor" | "unique" | "clipboard"
  >(null);
  const [targetSlot, setTargetSlot] = useState<EquipSlot | null>(null);

  // Constructor state
  const [cBase, setCBase] = useState(BASE_ITEMS_CATALOG[0].baseName);
  const [cName, setCName] = useState("Редкий предмет");
  const [cRarity, setCRarity] = useState<ItemRarity>("Rare");
  const [cIlvl, setCIlvl] = useState(82);
  const [cQuality, setCQuality] = useState(20);
  const [cSockets, setCSockets] = useState(2);
  const [cCorrupted, setCCorrupted] = useState(false);
  const [cRunes, setCRunes] = useState<string[]>([]);
  const [cMods, setCMods] = useState<
    { templateId: string; tier: number; value: number }[]
  >([{ templateId: "life", tier: 1, value: 115 }]);

  // Unique catalog state
  const [uQuery, setUQuery] = useState("");
  const [selectedUniqueId, setSelectedUniqueId] = useState(
    UNIQUE_CATALOG[0].id,
  );
  const [uRolls, setURolls] = useState<Record<number, number>>({});

  // Clipboard state
  const [clipText, setClipText] = useState("");
  const [clipError, setClipError] = useState("");

  // Try-on modal state (also used for multi-slot selection)
  const [tryOn, setTryOn] = useState<TryOnRequest | null>(null);
  const [tryOnSlot, setTryOnSlot] = useState<EquipSlot>("Ring1");
  const [tryOnRanges, setTryOnRanges] = useState<PendingRangeField[]>([]);
  const [tryOnError, setTryOnError] = useState("");

  useEffect(() => {
    if (pendingTryOn) {
      setTryOn(pendingTryOn);
      setTryOnSlot(pendingTryOn.candidateSlots[0] ?? "Ring1");
      setTryOnRanges(
        (pendingTryOn.pendingRanges ?? []).map((r) => ({ ...r })),
      );
      setTryOnError("");
    }
  }, [pendingTryOn]);

  if (!equipment) {
    return (
      <div className="bh-panel">
        <p className="muted">
          Комплект экипировки не выбран. Выберите существующий или создайте
          новый в верхней панели.
        </p>
      </div>
    );
  }

  const issueBySlot = new Map<EquipSlot, RequirementIssue>();
  for (const iss of issues) {
    if (iss.targetType === "item" && iss.slot) issueBySlot.set(iss.slot, iss);
  }

  function startEquipFlow(item: BuildItem) {
    if (targetSlot) {
      onEquipItem(targetSlot, item);
      setTargetSlot(null);
      setModal(null);
      return;
    }
    const candidates = candidateSlotsForItem(item);
    if (candidates.length === 1) {
      onEquipItem(candidates[0], item);
      setModal(null);
    } else {
      setModal(null);
      setTryOn({ item, source: "clipboard", candidateSlots: candidates });
      setTryOnSlot(candidates[0]);
      setTryOnRanges([]);
      setTryOnError("");
    }
  }

  function applyConstructor() {
    const base =
      BASE_ITEMS_CATALOG.find((b) => b.baseName === cBase) ??
      BASE_ITEMS_CATALOG[0];
    const explicits = cMods.map((m) => {
      const tpl =
        CONSTRUCTOR_MOD_TEMPLATES.find((t) => t.id === m.templateId) ??
        CONSTRUCTOR_MOD_TEMPLATES[0];
      return {
        text: tpl.template.replace("{v}", String(m.value)),
        tier: m.tier,
        value: m.value,
        kind: "explicit" as const,
      };
    });
    const item: BuildItem = {
      id: `cons-${Date.now()}`,
      name: cName.trim() || base.baseName,
      baseName: base.baseName,
      slotHint: base.slotHint,
      rarity: cRarity,
      ilvl: cIlvl,
      quality: cQuality,
      corrupted: cCorrupted,
      sockets: cSockets,
      runes: cRunes,
      implicits: base.implicit
        ? [{ text: base.implicit, kind: "implicit" }]
        : [],
      explicits,
      enchants: [],
      fractured: [],
      properties: { ...base.properties },
      requirements: { ...base.requirements },
      source: "constructor",
    };
    startEquipFlow(item);
  }

  function applyUnique() {
    const entry =
      UNIQUE_CATALOG.find((u) => u.id === selectedUniqueId) ??
      UNIQUE_CATALOG[0];
    const item = buildUniqueItem(entry, uRolls);
    startEquipFlow(item);
  }

  function applyClipboard() {
    setClipError("");
    if (!clipText.trim()) {
      setClipError("Вставьте описание предмета из игры или с торгового сайта.");
      return;
    }
    try {
      const item = parseClipboardItem(clipText, "clipboard");
      startEquipFlow(item);
      setClipText("");
    } catch (e) {
      setClipError(String(e));
    }
  }

  function confirmTryOn() {
    if (!tryOn) return;
    setTryOnError("");
    let finalItem = tryOn.item;
    if (tryOnRanges.length > 0) {
      const applied = applyPendingRangesToItem(tryOn.item, tryOnRanges);
      if (!applied.ok) {
        setTryOnError(applied.error);
        return;
      }
      finalItem = applied.item;
    }
    onEquipItem(tryOnSlot, finalItem);
    setTryOn(null);
    onClearTryOn();
  }

  const visibleSlots = EQUIP_SLOTS.filter((slot) =>
    equipment.activeWeaponSet === 1
      ? slot !== "Weapon2" && slot !== "Offhand2"
      : slot !== "Weapon1" && slot !== "Offhand1",
  );

  const selectedUnique =
    UNIQUE_CATALOG.find((u) => u.id === selectedUniqueId) ?? UNIQUE_CATALOG[0];
  const filteredUniques = UNIQUE_CATALOG.filter(
    (u) =>
      !uQuery.trim() ||
      u.name.toLowerCase().includes(uQuery.toLowerCase()) ||
      u.baseName.toLowerCase().includes(uQuery.toLowerCase()),
  );

  return (
    <div className="bh-panel">
      <div className="bh-row" style={{ justifyContent: "space-between" }}>
        <div className="bh-row">
          <button
            className="btn bh-btn-sm"
            onClick={() => {
              setTargetSlot(null);
              setModal("constructor");
            }}
          >
            <Hammer size={14} />
            Конструктор
          </button>
          <button
            className="btn bh-btn-sm"
            onClick={() => {
              setTargetSlot(null);
              setModal("unique");
            }}
          >
            <Sparkles size={14} />
            Каталог уников
          </button>
          <button
            className="btn bh-btn-sm"
            onClick={() => {
              setTargetSlot(null);
              setModal("clipboard");
            }}
          >
            <ClipboardPaste size={14} />
            Из буфера обмена
          </button>
          {canUndoSwap && (
            <button className="btn main bh-btn-sm" onClick={onUndoSwap}>
              <RotateCcw size={14} />
              Отменить замену
            </button>
          )}
        </div>
        <div className="bh-row">
          <span className="small muted">Комплект оружия:</span>
          <button
            className={
              "btn bh-btn-sm" + (equipment.activeWeaponSet === 1 ? " main" : "")
            }
            onClick={() => onSwitchWeaponSet(1)}
          >
            I
          </button>
          <button
            className={
              "btn bh-btn-sm" + (equipment.activeWeaponSet === 2 ? " main" : "")
            }
            onClick={() => onSwitchWeaponSet(2)}
          >
            II
          </button>
        </div>
      </div>

      <div className="bh-slots-grid">
        {visibleSlots.map((slot) => {
          const item = equipment.slots[slot];
          const issue = issueBySlot.get(slot);
          return (
            <div
              key={slot}
              className={"bh-slot-card" + (issue ? " inactive" : "")}
            >
              <div className="bh-slot-head">
                <strong>{SLOT_LABELS[slot]}</strong>
                {issue && <span className="bh-badge err">Неактивен</span>}
              </div>
              {item ? (
                <>
                  <div style={{ fontWeight: 600, fontSize: 13.5 }}>
                    {item.name}
                  </div>
                  <div className="small muted">
                    {item.baseName} · iLvl {item.ilvl}
                    {item.quality > 0 ? ` · Кач. +${item.quality}%` : ""}
                    {item.corrupted ? " · Осквернён" : ""}
                  </div>
                  {issue && (
                    <div className="small" style={{ color: "#ffb4b4" }}>
                      {issue.reason}
                    </div>
                  )}
                  <div className="bh-mods-list">
                    {item.implicits.map((m, i) => (
                      <span key={`imp-${i}`} className="implicit">
                        {m.text}
                      </span>
                    ))}
                    {item.explicits.slice(0, 6).map((m, i) => (
                      <span key={`exp-${i}`}>{m.text}</span>
                    ))}
                    {item.runes.map((r, i) => (
                      <span key={`rune-${i}`} className="rune">
                        [Руна] {r}
                      </span>
                    ))}
                  </div>
                  <div className="bh-row" style={{ marginTop: "auto" }}>
                    <button
                      className="btn bh-btn-sm"
                      onClick={() => {
                        setTargetSlot(slot);
                        setModal("constructor");
                      }}
                    >
                      Заменить
                    </button>
                    <button
                      className="btn bh-btn-sm"
                      onClick={() => {
                        setTargetSlot(slot);
                        setModal("clipboard");
                      }}
                    >
                      Вставить
                    </button>
                    <button
                      className="btn bh-btn-sm"
                      title="Снять предмет"
                      onClick={() => onRemoveItem(slot)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                </>
              ) : (
                <>
                  <div className="small muted">Пустой слот</div>
                  <div className="bh-row" style={{ marginTop: "auto" }}>
                    <button
                      className="btn bh-btn-sm"
                      onClick={() => {
                        setTargetSlot(slot);
                        setModal("constructor");
                      }}
                    >
                      <Plus size={13} />
                      Создать
                    </button>
                    <button
                      className="btn bh-btn-sm"
                      onClick={() => {
                        setTargetSlot(slot);
                        setModal("unique");
                      }}
                    >
                      Уник
                    </button>
                    <button
                      className="btn bh-btn-sm"
                      onClick={() => {
                        setTargetSlot(slot);
                        setModal("clipboard");
                      }}
                    >
                      Буфер
                    </button>
                  </div>
                </>
              )}
            </div>
          );
        })}
      </div>

      {/* Constructor Modal */}
      {modal === "constructor" && (
        <Modal
          title={
            targetSlot
              ? `Конструктор предмета (${SLOT_LABELS[targetSlot]})`
              : "Конструктор предмета"
          }
          close={() => setModal(null)}
        >
          <div className="bh-row">
            <div className="bh-field" style={{ flex: 1 }}>
              <label>База</label>
              <select
                value={cBase}
                onChange={(e) => setCBase(e.target.value)}
              >
                {BASE_ITEMS_CATALOG.filter((b) => b.slotHint !== "Jewel").map(
                  (b) => (
                    <option key={b.baseName} value={b.baseName}>
                      {b.baseName}
                    </option>
                  ),
                )}
              </select>
            </div>
            <div className="bh-field" style={{ flex: 1 }}>
              <label>Название</label>
              <input
                value={cName}
                onChange={(e) => setCName(e.target.value)}
              />
            </div>
          </div>

          <div className="bh-row">
            <div className="bh-field">
              <label>Редкость</label>
              <select
                value={cRarity}
                onChange={(e) => setCRarity(e.target.value as ItemRarity)}
              >
                <option value="Normal">Normal</option>
                <option value="Magic">Magic</option>
                <option value="Rare">Rare</option>
                <option value="Unique">Unique</option>
              </select>
            </div>
            <div className="bh-field">
              <label>iLvl</label>
              <input
                type="number"
                min={1}
                max={100}
                value={cIlvl}
                style={{ width: 64 }}
                onChange={(e) => setCIlvl(Number(e.target.value) || 1)}
              />
            </div>
            <div className="bh-field">
              <label>Качество %</label>
              <input
                type="number"
                min={0}
                max={30}
                value={cQuality}
                style={{ width: 64 }}
                onChange={(e) => setCQuality(Number(e.target.value) || 0)}
              />
            </div>
            <div className="bh-field">
              <label>Гнёзда</label>
              <input
                type="number"
                min={0}
                max={3}
                value={cSockets}
                style={{ width: 56 }}
                onChange={(e) => setCSockets(Number(e.target.value) || 0)}
              />
            </div>
            <label className="bh-row small" style={{ marginTop: 14 }}>
              <input
                type="checkbox"
                checked={cCorrupted}
                onChange={(e) => setCCorrupted(e.target.checked)}
              />
              Осквернён
            </label>
          </div>

          <div className="bh-field">
            <label>Руны / Ядра души</label>
            <div className="bh-row">
              {RUNE_CATALOG.map((r) => {
                const active = cRunes.includes(r.mod);
                return (
                  <button
                    key={r.id}
                    className={"btn bh-btn-sm" + (active ? " main" : "")}
                    onClick={() =>
                      setCRunes((prev) =>
                        active
                          ? prev.filter((x) => x !== r.mod)
                          : [...prev, r.mod],
                      )
                    }
                  >
                    {r.name}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="bh-field">
            <label>Модификаторы, тиры и значения</label>
            {cMods.map((m, idx) => {
              const tpl =
                CONSTRUCTOR_MOD_TEMPLATES.find((t) => t.id === m.templateId) ??
                CONSTRUCTOR_MOD_TEMPLATES[0];
              const tierDef =
                tpl.tiers.find((t) => t.tier === m.tier) ?? tpl.tiers[0];
              return (
                <div key={idx} className="bh-row">
                  <select
                    value={m.templateId}
                    onChange={(e) => {
                      const nextTpl =
                        CONSTRUCTOR_MOD_TEMPLATES.find(
                          (t) => t.id === e.target.value,
                        ) ?? CONSTRUCTOR_MOD_TEMPLATES[0];
                      setCMods((prev) =>
                        prev.map((x, i) =>
                          i === idx
                            ? {
                                templateId: nextTpl.id,
                                tier: nextTpl.tiers[0].tier,
                                value: nextTpl.tiers[0].max,
                              }
                            : x,
                        ),
                      );
                    }}
                  >
                    {CONSTRUCTOR_MOD_TEMPLATES.map((t) => (
                      <option key={t.id} value={t.id}>
                        {t.label}
                      </option>
                    ))}
                  </select>
                  <select
                    value={m.tier}
                    onChange={(e) => {
                      const tNum = Number(e.target.value);
                      const td =
                        tpl.tiers.find((t) => t.tier === tNum) ?? tpl.tiers[0];
                      setCMods((prev) =>
                        prev.map((x, i) =>
                          i === idx ? { ...x, tier: tNum, value: td.max } : x,
                        ),
                      );
                    }}
                  >
                    {tpl.tiers.map((t) => (
                      <option key={t.tier} value={t.tier}>
                        T{t.tier} ({t.min}–{t.max})
                      </option>
                    ))}
                  </select>
                  <input
                    type="number"
                    min={tierDef.min}
                    max={tierDef.max}
                    value={m.value}
                    style={{ width: 72 }}
                    onChange={(e) =>
                      setCMods((prev) =>
                        prev.map((x, i) =>
                          i === idx ? { ...x, value: Number(e.target.value) } : x,
                        ),
                      )
                    }
                  />
                  <button
                    className="btn bh-btn-sm"
                    onClick={() =>
                      setCMods((prev) => prev.filter((_, i) => i !== idx))
                    }
                  >
                    ×
                  </button>
                </div>
              );
            })}
            <button
              className="btn bh-btn-sm"
              style={{ alignSelf: "flex-start" }}
              onClick={() =>
                setCMods((prev) => [
                  ...prev,
                  { templateId: "fire_res", tier: 1, value: 40 },
                ])
              }
            >
              <Plus size={13} />
              Добавить модификатор
            </button>
          </div>

          <div className="bh-row" style={{ justifyContent: "flex-end" }}>
            <button className="btn main" onClick={applyConstructor}>
              Установить предмет
            </button>
          </div>
        </Modal>
      )}

      {/* Unique Catalog Modal */}
      {modal === "unique" && (
        <Modal title="Каталог уникальных предметов" close={() => setModal(null)}>
          <input
            placeholder="Поиск по названию или базе…"
            value={uQuery}
            onChange={(e) => setUQuery(e.target.value)}
          />
          <div className="bh-modal-list">
            {filteredUniques.map((u) => (
              <button
                key={u.id}
                className={
                  "btn" + (u.id === selectedUnique.id ? " main" : "")
                }
                onClick={() => {
                  setSelectedUniqueId(u.id);
                  setURolls({});
                }}
              >
                {u.name} · <span className="muted">{u.baseName}</span>
              </button>
            ))}
          </div>
          <div className="bh-field">
            <label>Настройка значений свойств ({selectedUnique.name})</label>
            {selectedUnique.explicits.map((m, idx) => {
              const val = uRolls[idx] ?? m.defaultVal;
              return (
                <div key={idx} className="bh-row">
                  <span style={{ flex: 1, fontSize: 12.5 }}>
                    {m.template.replace("{v}", String(val))} ({m.min}–{m.max})
                  </span>
                  <input
                    type="number"
                    min={m.min}
                    max={m.max}
                    value={val}
                    style={{ width: 72 }}
                    onChange={(e) =>
                      setURolls((prev) => ({
                        ...prev,
                        [idx]: Number(e.target.value),
                      }))
                    }
                  />
                </div>
              );
            })}
          </div>
          <div className="bh-row" style={{ justifyContent: "flex-end" }}>
            <button className="btn main" onClick={applyUnique}>
              Установить уникальный предмет
            </button>
          </div>
        </Modal>
      )}

      {/* Clipboard Modal */}
      {modal === "clipboard" && (
        <Modal
          title="Вставить предмет из буфера обмена"
          close={() => setModal(null)}
        >
          <p className="small muted">
            Скопируйте предмет в Path of Exile 2 (Ctrl+Alt+C) или с торгового
            сайта и вставьте ниже.
          </p>
          <textarea
            rows={10}
            value={clipText}
            placeholder="Rarity: Rare&#10;..."
            onChange={(e) => setClipText(e.target.value)}
          />
          {clipError && (
            <p role="alert" style={{ color: "#f5b3b3" }}>
              {clipError}
            </p>
          )}
          <div className="bh-row" style={{ justifyContent: "flex-end" }}>
            <button className="btn main" onClick={applyClipboard}>
              Примерить предмет
            </button>
          </div>
        </Modal>
      )}

      {/* Try-On / Multi-Slot / Craft Range Input Modal */}
      {tryOn && (
        <Modal
          title={`Примерка: ${tryOn.item.name}`}
          close={() => {
            setTryOn(null);
            onClearTryOn();
          }}
        >
          <div className="small muted">
            {tryOn.item.baseName} · iLvl {tryOn.item.ilvl}
          </div>
          {tryOn.candidateSlots.length > 1 && (
            <div className="bh-field">
              <label>Выберите слот для установки</label>
              <select
                value={tryOnSlot}
                onChange={(e) => setTryOnSlot(e.target.value as EquipSlot)}
              >
                {tryOn.candidateSlots.map((s) => (
                  <option key={s} value={s}>
                    {SLOT_LABELS[s]}
                  </option>
                ))}
              </select>
            </div>
          )}

          {tryOnRanges.length > 0 && (
            <div className="bh-field">
              <label>
                Укажите точные значения для свойств цели крафта (допустимые
                границы):
              </label>
              {tryOnRanges.map((r, idx) => (
                <div key={r.id} className="bh-row">
                  <span style={{ flex: 1, fontSize: 12.5 }}>
                    {r.label} (от {r.min} до {r.max})
                  </span>
                  <input
                    type="number"
                    min={r.min}
                    max={r.max}
                    placeholder={`${r.min}–${r.max}`}
                    value={r.value ?? ""}
                    style={{ width: 90 }}
                    onChange={(e) => {
                      const raw = e.target.value.trim();
                      setTryOnRanges((prev) =>
                        prev.map((x, i) =>
                          i === idx
                            ? {
                                ...x,
                                value: raw === "" ? undefined : Number(raw),
                              }
                            : x,
                        ),
                      );
                    }}
                  />
                </div>
              ))}
            </div>
          )}

          {tryOnError && (
            <p role="alert" style={{ color: "#f5b3b3" }}>
              {tryOnError}
            </p>
          )}
          <div className="bh-row" style={{ justifyContent: "flex-end" }}>
            <button
              className="btn"
              onClick={() => {
                setTryOn(null);
                onClearTryOn();
              }}
            >
              Отмена
            </button>
            <button className="btn main" onClick={confirmTryOn}>
              Примерить в {SLOT_LABELS[tryOnSlot]}
            </button>
          </div>
        </Modal>
      )}
    </div>
  );
}
