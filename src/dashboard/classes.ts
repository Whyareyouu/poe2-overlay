// https://poe2db.tw/us/Ascendancy_class
export const classes = [
  ["Ranger", "Охотница"],
  ["Deadeye", "Снайпер"],
  ["Pathfinder", "Следопыт"],
  ["Huntress", "Копейщица"],
  ["Amazon", "Амазонка"],
  ["Spirit Walker", "Ходящая среди духов"],
  ["Ritualist", "Ритуалист"],
  ["Shadow", "Тень"],
  ["Assassin", "Убийца"],
  ["Infiltrator", "Лазутчик"],
  ["Monk", "Монах"],
  ["Martial Artist", "Мастер боевых искусств"],
  ["Invoker", "Заклинатель стихий"],
  ["Acolyte of Chayula", "Служитель Чаюлы"],
  ["Witch", "Ведьма"],
  ["Infernalist", "Инферналист"],
  ["Blood Mage", "Маг крови"],
  ["Lich", "Лич"],
  ["Abyssal Lich", "Лич Бездны"],
  ["Sorceress", "Чародейка"],
  ["Stormweaver", "Ткач бурь"],
  ["Chronomancer", "Хрономант"],
  ["Disciple of Varashta", "Ученица Варашты"],
  ["Marauder", "Дикарь"],
  ["Warrior", "Воин"],
  ["Titan", "Титан"],
  ["Warbringer", "Вестник войны"],
  ["Smith of Kitava", "Кузнец Китавы"],
  ["Duelist", "Дуэлянт"],
  ["Master at Arms", "Мастер оружия"],
  ["Knight", "Рыцарь"],
  ["Mercenary", "Наёмник"],
  ["Tactician", "Тактик"],
  ["Witchhunter", "Охотник на ведьм"],
  ["Gemling Legionnaire", "Легионер каменитов"],
  ["Templar", "Жрец"],
  ["Druid", "Друид"],
  ["Oracle", "Оракул"],
  ["Shaman", "Шаман"],
];
function normalize(name: string) {
  return name
    .toLowerCase()
    .replace(/ё/g, "е")
    .replace(/[\s_-]/g, "");
}
const portraits = new Map<string, string>();
for (const [en, ru] of classes) {
  const key = normalize(en);
  portraits.set(key, key);
  portraits.set(normalize(ru), key);
}
portraits.set("послушникчаюлы", "acolyteofchayula");
// The catalogue supplies a shared silhouette for these four base portraits.
// Centre the avatar on the face in the original illustration instead.
const faces = new Map([
  ["duelist", "52% 25%"],
  ["marauder", "52% 27%"],
  ["shadow", "46% 34%"],
  ["templar", "47% 29%"],
]);
export function portrait(hero: { class: string; ascendancy?: string }) {
  for (const name of [hero.ascendancy, hero.class]) {
    if (!name) continue;
    const id = portraits.get(normalize(name));
    if (id) {
      const background = "./classes/" + id + "-bg.webp",
        focus = faces.get(id);
      return {
        name,
        avatar: focus ? background : "./classes/" + id + ".webp",
        background,
        focus,
      };
    }
  }
}
