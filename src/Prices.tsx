import type { Panel } from "./model";
import { age, money, quote } from "./price";
import { Price } from "./Currency";
import styles from "./prices.module.css";
export function Prices({ p }: { p: Panel }) {
  const { settings, book } = p;
  const rows = (p.hits ?? [])
    .map((h) => ({ ...h, value: quote(book, [h.name], h.count) }))
    .filter((h) => h.value === undefined || h.value >= settings.floor);
  const best = Math.max(...rows.map((h) => h.value ?? 0));
  return (
    <>
      <div className={styles.status}>
        {p.text} ·{" "}
        {book ? book.League + " · " + age(book) : p.issue || "Загрузка цен…"} ·
        Esc
      </div>
      {rows.map((h, i) => (
        <div
          className={styles.price}
          data-best={!!best && h.value === best}
          key={i}
          style={{
            left: h.x * 100 + "%",
            top: h.y * 100 + "%",
            fontSize:
              "clamp(10px," +
              Math.min(settings.scale, 1.15) * 1.05 +
              "vh,24px)",
          }}
        >
          <Price
            price={money(
              h.value,
              settings.currency,
              book,
              p.text !== "Runeshape Combinations",
            )}
          />
        </div>
      ))}
    </>
  );
}
