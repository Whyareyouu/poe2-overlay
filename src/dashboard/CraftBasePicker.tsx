import { useMemo, useState } from "react";
import { ArrowLeft, ClipboardPaste } from "lucide-react";
import { Slot } from "./shared";
import {
  CATEGORY_BY_ID,
  CATEGORY_GROUPS,
  findCategoryForClass,
  groupBasesByName,
  typesInGroup,
  type CatalogBase,
  type CategoryGroup,
  type CategoryType,
} from "./craftCategories";
import type { ItemState } from "../craft/rules.mts";

const MAGIC_ONLY_CLASSES = new Set([
  "LifeFlask",
  "ManaFlask",
  "UtilityFlask",
  "TowerAugmentation",
]);

export function CraftBasePicker({
  bases,
  currentItem,
  onCancel,
  onImport,
  onConfirm,
}: {
  bases: CatalogBase[];
  currentItem: ItemState;
  onCancel?: () => void;
  onImport: () => void;
  onConfirm: (nextItem: ItemState) => void;
}) {
  const currentBase = bases.find((b) => b.id === currentItem.baseId);
  const [categoryId, setCategoryId] = useState<string>("");
  const [query, setQuery] = useState("");
  const [pickedBaseId, setPickedBaseId] = useState<string>(
    currentBase?.id ?? "",
  );
  const [ilvl, setIlvl] = useState<number>(currentItem.ilvl ?? 82);
  const [rarity, setRarity] = useState<ItemState["rarity"]>(currentItem.rarity);
  const [quality, setQuality] = useState<number>(currentItem.quality ?? 0);

  const availableClasses = useMemo(
    () => new Set(bases.map((b) => b.cls)),
    [bases],
  );

  const visibleGroups = useMemo<CategoryGroup[]>(() => {
    const filterTypes = (types: CategoryType[]) =>
      types.filter((t) => t.classes.some((c) => availableClasses.has(c)));
    const out: CategoryGroup[] = [];
    for (const g of CATEGORY_GROUPS) {
      if (g.sections) {
        const sections = g.sections
          .map((s) => ({ ...s, types: filterTypes(s.types) }))
          .filter((s) => s.types.length > 0);
        if (sections.length) out.push({ label: g.label, sections });
      } else {
        const types = filterTypes(g.types ?? []);
        if (types.length) out.push({ label: g.label, types });
      }
    }
    return out;
  }, [availableClasses]);

  const selectedCategory = categoryId
    ? CATEGORY_BY_ID.get(categoryId)
    : undefined;

  const groupedBases = useMemo(() => {
    if (!selectedCategory) return [];
    const q = query.trim().toLowerCase();
    const filtered = bases.filter(
      (b) =>
        selectedCategory.classes.includes(b.cls) &&
        (!q || b.name.toLowerCase().includes(q)),
    );
    return groupBasesByName(filtered);
  }, [bases, selectedCategory, query]);

  const selectedGroup = useMemo(() => {
    if (!groupedBases.length) return undefined;
    return (
      groupedBases.find((g) =>
        g.variants.some((v) => v.id === pickedBaseId),
      ) ?? groupedBases[0]
    );
  }, [groupedBases, pickedBaseId]);

  const activeVariant = useMemo(() => {
    if (!selectedGroup) return undefined;
    return (
      selectedGroup.variants.find((v) => v.id === pickedBaseId) ??
      selectedGroup.variants[selectedGroup.variants.length - 1]
    );
  }, [selectedGroup, pickedBaseId]);

  const isGem = activeVariant?.cls === "Active Skill Gem";
  const isMagicOnly = activeVariant
    ? MAGIC_ONLY_CLASSES.has(activeVariant.cls)
    : false;

  function pickCategory(id: string) {
    setCategoryId(id);
    setQuery("");
    const cat = CATEGORY_BY_ID.get(id);
    if (!cat) return;
    const catBases = bases.filter((b) => cat.classes.includes(b.cls));
    const first =
      catBases.find((b) => b.id === currentItem.baseId) ?? catBases[0];
    if (first) {
      setPickedBaseId(first.id);
      if (first.cls === "Active Skill Gem") setRarity("Normal");
      else if (MAGIC_ONLY_CLASSES.has(first.cls) && rarity === "Rare")
        setRarity("Magic");
    }
  }

  function renderTypes(types: CategoryType[]) {
    return types.map((type) => (
      <button
        key={type.id}
        type="button"
        className="wl-entry"
        aria-pressed={type.id === categoryId}
        onClick={() => pickCategory(type.id)}
      >
        <span className="wl-entry-art">
          <Slot base={type.sampleBase} />
        </span>
        <span>{type.label}</span>
      </button>
    ));
  }

  function renderGroup(group: CategoryGroup) {
    const singleSameTitle =
      group.types?.length === 1 && group.label === group.types[0].label;
    return (
      <div
        key={group.label}
        className={
          "wl-category-group" + (group.sections ? " wl-category-weapons" : "")
        }
      >
        {!singleSameTitle && (
          <h4 className="wl-category-title">{group.label}</h4>
        )}
        {group.sections ? (
          <div className="wl-weapon-types">
            {group.sections.map((section) => (
              <div key={section.label}>
                <h5 className="wl-category-subtitle">{section.label}</h5>
                {renderTypes(section.types)}
              </div>
            ))}
          </div>
        ) : (
          renderTypes(group.types ?? [])
        )}
      </div>
    );
  }

  const [weapons, armour, accessories, other] = visibleGroups;
  const currentCatLabel = findCategoryForClass(currentBase?.cls)?.label;

  return (
    <div className="wl-base-picker">
      <div className="wl-bp-head">
        <div className="row wrap">
          {onCancel && (
            <button
              type="button"
              className="btn flat"
              onClick={onCancel}
            >
              <ArrowLeft size={15} /> К плану
            </button>
          )}
          <h2 className="wl-serif-h2">
            {selectedCategory ? selectedCategory.label : "Выберите категорию"}
          </h2>
          {!selectedCategory && currentBase && (
            <span className="muted small">
              Сейчас: {currentBase.name}
              {currentCatLabel ? ` (${currentCatLabel})` : ""}
            </span>
          )}
        </div>
        <div className="row wrap">
          <button type="button" className="btn flat" onClick={onImport}>
            <ClipboardPaste size={15} /> Импорт предмета
          </button>
        </div>
      </div>

      {selectedCategory ? (
        <>
          <button
            type="button"
            className="btn flat wl-category-back"
            onClick={() => {
              setCategoryId("");
              setQuery("");
            }}
          >
            ← К категориям
          </button>
          <div className="wl-catalog">
            <nav
              className="wl-cats wl-scroll"
              aria-label="Категории вещей"
            >
              {visibleGroups.map((g) => (
                <div key={g.label} className="wl-category-group">
                  <h4 className="wl-category-title">{g.label}</h4>
                  {renderTypes(typesInGroup(g))}
                </div>
              ))}
            </nav>

            <section className="wl-pick-col">
              <input
                type="search"
                className="wl-input"
                aria-label={`Поиск базы в категории «${selectedCategory.label}»`}
                placeholder="Поиск по названию базы"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
              <div className="wl-pick-list wl-scroll">
                {groupedBases.length === 0 ? (
                  <p className="muted" style={{ padding: 12 }}>
                    Ничего не найдено. Измените запрос.
                  </p>
                ) : (
                  groupedBases.map((group) => {
                    const isSelected = selectedGroup?.name === group.name &&
                      selectedGroup?.cls === group.cls;
                    const defaultVar =
                      group.variants[group.variants.length - 1];
                    return (
                      <button
                        key={`${group.cls}::${group.name}`}
                        type="button"
                        className="wl-entry"
                        aria-pressed={isSelected}
                        onClick={() => {
                          setPickedBaseId(defaultVar.id);
                          if (defaultVar.cls === "Active Skill Gem")
                            setRarity("Normal");
                          else if (
                            MAGIC_ONLY_CLASSES.has(defaultVar.cls) &&
                            rarity === "Rare"
                          )
                            setRarity("Magic");
                        }}
                      >
                        <span className="wl-entry-art lg">
                          <Slot base={group.name} />
                        </span>
                        <span className="wl-entry-meta">
                          <span>{group.name}</span>
                          <small className="muted">
                            {group.variants.length > 1
                              ? `${group.variants.length} версии · ур. ${group.variants[0].level}–${defaultVar.level}`
                              : `Ур. ${defaultVar.level}`}
                          </small>
                        </span>
                      </button>
                    );
                  })
                )}
              </div>
            </section>

            {selectedGroup && activeVariant && (
              <form
                id="baseForm"
                className="panel wl-base-form"
                onSubmit={(e) => {
                  e.preventDefault();
                  const nextRarity: ItemState["rarity"] = isGem
                    ? "Normal"
                    : isMagicOnly && rarity === "Rare"
                      ? "Magic"
                      : rarity;
                  onConfirm({
                    baseId: activeVariant.id,
                    ilvl: Math.max(1, Math.min(100, ilvl || 82)),
                    rarity: nextRarity,
                    quality: Math.max(0, Math.min(50, quality || 0)),
                    affixes: [],
                    augments: [],
                    sockets: 0,
                  });
                }}
              >
                <div className="row">
                  <span className="wl-entry-art xl">
                    <Slot base={activeVariant.name} />
                  </span>
                  <div>
                    <h3 className="wl-serif-h3">{activeVariant.name}</h3>
                    <small className="muted">{activeVariant.cls}</small>
                  </div>
                </div>

                {selectedGroup.variants.length > 1 && (
                  <fieldset className="wl-version-fieldset">
                    <legend>Версия базы</legend>
                    {selectedGroup.variants.map((v) => (
                      <label key={v.id} className="wl-version-opt">
                        <input
                          type="radio"
                          name="version"
                          value={v.id}
                          checked={activeVariant.id === v.id}
                          onChange={() => setPickedBaseId(v.id)}
                        />
                        <span>
                          Ур. {v.level} · {v.id.split("/").pop()}
                        </span>
                      </label>
                    ))}
                  </fieldset>
                )}

                <label>
                  Уровень предмета (iLvl)
                  <input
                    required
                    type="number"
                    name="ilvl"
                    min={1}
                    max={100}
                    value={ilvl}
                    onChange={(e) =>
                      setIlvl(
                        Math.max(1, Math.min(100, Number(e.target.value) || 1)),
                      )
                    }
                  />
                </label>

                <label>
                  Редкость
                  <select
                    name="rarity"
                    value={isGem ? "Normal" : isMagicOnly && rarity === "Rare" ? "Magic" : rarity}
                    onChange={(e) =>
                      setRarity(e.target.value as ItemState["rarity"])
                    }
                  >
                    <option value="Normal">Normal</option>
                    <option value="Magic" disabled={isGem}>
                      Magic
                    </option>
                    <option value="Rare" disabled={isGem || isMagicOnly}>
                      Rare
                    </option>
                  </select>
                </label>

                <label>
                  Качество, %
                  <input
                    required
                    type="number"
                    name="quality"
                    min={0}
                    max={50}
                    value={quality}
                    onChange={(e) =>
                      setQuality(
                        Math.max(0, Math.min(50, Number(e.target.value) || 0)),
                      )
                    }
                  />
                </label>

                <button type="submit" className="btn main wl-full">
                  К модификаторам →
                </button>
              </form>
            )}
          </div>
        </>
      ) : (
        <nav className="wl-category-grid" aria-label="Категории вещей">
          {weapons && renderGroup(weapons)}
          <div className="wl-category-column">
            {armour && renderGroup(armour)}
          </div>
          <div className="wl-category-column">
            {accessories && renderGroup(accessories)}
            {other && renderGroup(other)}
          </div>
        </nav>
      )}
    </div>
  );
}
