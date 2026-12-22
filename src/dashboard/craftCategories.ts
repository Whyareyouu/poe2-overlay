export type CategoryType = {
  id: string;
  label: string;
  classes: string[];
  sampleBase: string;
};

export type CategorySection = {
  label: string;
  types: CategoryType[];
};

export type CategoryGroup = {
  label: string;
  sections?: CategorySection[];
  types?: CategoryType[];
};

export const CATEGORY_GROUPS: CategoryGroup[] = [
  {
    label: "Оружие",
    sections: [
      {
        label: "Одноручное ближнего боя",
        types: [
          { id: "weapon.claw", label: "Когти", classes: ["Claw"], sampleBase: "Crude Claw" },
          { id: "weapon.dagger", label: "Кинжалы", classes: ["Dagger"], sampleBase: "Glass Shank" },
          { id: "weapon.onesword", label: "Одноручные мечи", classes: ["One Hand Sword"], sampleBase: "Shortsword" },
          { id: "weapon.oneaxe", label: "Одноручные топоры", classes: ["One Hand Axe"], sampleBase: "Dull Hatchet" },
          { id: "weapon.onemace", label: "Одноручные булавы", classes: ["One Hand Mace"], sampleBase: "Wooden Club" },
          { id: "weapon.spear", label: "Копья", classes: ["Spear"], sampleBase: "Hardwood Spear" },
          { id: "weapon.flail", label: "Цепы", classes: ["Flail"], sampleBase: "Splintered Flail" },
        ],
      },
      {
        label: "Двуручное ближнего боя",
        types: [
          { id: "weapon.twosword", label: "Двуручные мечи", classes: ["Two Hand Sword"], sampleBase: "Broad Greatsword" },
          { id: "weapon.twoaxe", label: "Двуручные топоры", classes: ["Two Hand Axe"], sampleBase: "Splitting Greataxe" },
          { id: "weapon.twomace", label: "Двуручные булавы", classes: ["Two Hand Mace"], sampleBase: "Felled Greatclub" },
          { id: "weapon.warstaff", label: "Боевые посохи", classes: ["Warstaff"], sampleBase: "Wrapped Quarterstaff" },
          { id: "weapon.talisman", label: "Талисманы", classes: ["Talisman"], sampleBase: "Talisman" },
        ],
      },
      {
        label: "Дальнего боя",
        types: [
          { id: "weapon.bow", label: "Луки", classes: ["Bow"], sampleBase: "Dualstring Bow" },
          { id: "weapon.crossbow", label: "Арбалеты", classes: ["Crossbow"], sampleBase: "Makeshift Crossbow" },
        ],
      },
      {
        label: "Оружие для чар",
        types: [
          { id: "weapon.wand", label: "Жезлы", classes: ["Wand"], sampleBase: "Withered Wand" },
          { id: "weapon.sceptre", label: "Скипетры", classes: ["Sceptre"], sampleBase: "Rattling Sceptre" },
          { id: "weapon.staff", label: "Посохи", classes: ["Staff"], sampleBase: "Ashen Staff" },
        ],
      },
      {
        label: "Прочее",
        types: [
          { id: "weapon.rod", label: "Удочки", classes: ["FishingRod"], sampleBase: "Fishing Rod" },
          { id: "weapon.trap", label: "Ловушки", classes: ["TrapTool"], sampleBase: "Basket Trap" },
        ],
      },
    ],
  },
  {
    label: "Броня",
    types: [
      { id: "armour.helmet", label: "Шлемы", classes: ["Helmet"], sampleBase: "Hunter Hood" },
      { id: "armour.chest", label: "Нагрудники", classes: ["Body Armour"], sampleBase: "Scout's Vest" },
      { id: "armour.gloves", label: "Перчатки", classes: ["Gloves"], sampleBase: "Plate Gauntlets" },
      { id: "armour.boots", label: "Обувь", classes: ["Boots"], sampleBase: "Drakeskin Boots" },
      { id: "armour.quiver", label: "Колчаны", classes: ["Quiver"], sampleBase: "Broadhead Quiver" },
      {
        id: "armour.shield",
        label: "Щиты",
        classes: ["TowerShield", "CrestShield", "Targe"],
        sampleBase: "Golden Shield",
      },
      { id: "armour.focus", label: "Фокусы", classes: ["Focus"], sampleBase: "Twig Focus" },
      { id: "armour.buckler", label: "Баклеры", classes: ["Buckler"], sampleBase: "Leather Buckler" },
    ],
  },
  {
    label: "Аксессуары",
    types: [
      { id: "accessory.amulet", label: "Амулеты", classes: ["Amulet"], sampleBase: "Jade Amulet" },
      { id: "accessory.belt", label: "Пояса", classes: ["Belt"], sampleBase: "Linen Belt" },
      { id: "accessory.ring", label: "Кольца", classes: ["Ring"], sampleBase: "Ruby Ring" },
    ],
  },
  {
    label: "Самоцветы и прочее",
    types: [
      { id: "jewel", label: "Самоцветы", classes: ["Jewel"], sampleBase: "Ruby" },
      {
        id: "flask",
        label: "Фласки",
        classes: ["LifeFlask", "ManaFlask", "UtilityFlask"],
        sampleBase: "Life Flask",
      },
      {
        id: "endgame",
        label: "Карты и скрижали",
        classes: [
          "Map",
          "TowerAugmentation",
          "ExpeditionLogbook",
          "UltimatumKey",
          "Relic",
          "AssassinCoin",
        ],
        sampleBase: "Waystone",
      },
      {
        id: "gem",
        label: "Камни умений",
        classes: ["Active Skill Gem"],
        sampleBase: "Skill Gem",
      },
    ],
  },
];

export function typesInGroup(group: CategoryGroup): CategoryType[] {
  return group.types ?? group.sections?.flatMap((s) => s.types) ?? [];
}

export const ALL_CATEGORIES: CategoryType[] =
  CATEGORY_GROUPS.flatMap(typesInGroup);

export const CATEGORY_BY_ID = new Map<string, CategoryType>(
  ALL_CATEGORIES.map((c) => [c.id, c]),
);

export function findCategoryForClass(cls?: string): CategoryType | undefined {
  if (!cls) return undefined;
  return ALL_CATEGORIES.find((c) => c.classes.includes(cls));
}

export type CatalogBase = {
  id: string;
  name: string;
  cls: string;
  level: number;
};

export type GroupedBase = {
  name: string;
  cls: string;
  variants: CatalogBase[];
};

export function groupBasesByName(bases: CatalogBase[]): GroupedBase[] {
  const map = new Map<string, GroupedBase>();
  for (const b of bases) {
    const key = `${b.cls}::${b.name}`;
    const existing = map.get(key);
    if (existing) {
      existing.variants.push(b);
    } else {
      map.set(key, { name: b.name, cls: b.cls, variants: [b] });
    }
  }
  const result = [...map.values()];
  for (const g of result) {
    g.variants.sort((a, b) => a.level - b.level || a.id.localeCompare(b.id));
  }
  return result.sort((a, b) => a.name.localeCompare(b.name));
}
