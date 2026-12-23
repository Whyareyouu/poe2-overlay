import type { Panel } from "./model";
import { age, money, quote } from "./price";
import { Price } from "./Currency";
import styles from "./prices.module.css";

function tierOf(value: number | undefined, divineRate: number): string {
  if (!value || value <= 0 || !Number.isFinite(divineRate) || divineRate <= 0) {
    return "normal";
  }
  const div = value / divineRate;
  if (div >= 1) return "divine";
  if (div >= 0.2) return "high";
  if (div < 0.02) return "low";
  return "normal";
}

export function Prices({ p }: { p: Panel }) {
  const { settings, book } = p;
  const divRate = book?.Rates
    ? book.Rates.divine / book.Rates.exalted
    : Infinity;

  const evaluated = (p.hits ?? []).map((h) => ({
    ...h,
    value: h.name ? quote(book, [h.name], h.count) : undefined,
  }));

  const rows = evaluated.filter((h) => {
    if (h.mark === "!" || h.note) return true;
    if (h.value !== undefined) return h.value >= settings.floor;
    // Show "?" only when floor is 0 (for recognized items missing from Scout or explicit "?" marks).
    return settings.floor <= 0 && (!!h.name || h.mark === "?");
  });

  const pricedValues = rows
    .map((h) => h.value ?? 0)
    .filter((v) => v > 0);
  const best = pricedValues.length ? Math.max(...pricedValues) : 0;
  const pricedCount = pricedValues.length;

  const hasZones = evaluated.some((h) => h.zone === "stash" || h.zone === "inventory");
  const sumZone = (zone: "stash" | "inventory", uniqueOnly: boolean) =>
    evaluated
      .filter((h) => h.zone === zone && Boolean(h.unique) === uniqueOnly && (h.value ?? 0) > 0)
      .reduce((acc, h) => acc + (h.value ?? 0), 0);
  const stashStacks = hasZones ? sumZone("stash", false) : 0;
  const stashUniques = hasZones ? sumZone("stash", true) : 0;
  const invStacks = hasZones ? sumZone("inventory", false) : 0;
  const invUniques = hasZones ? sumZone("inventory", true) : 0;
  const grandTotal = stashStacks + stashUniques + invStacks + invUniques;

  return (
    <>
      {hasZones && grandTotal > 0 && (
        <div className={styles.summary}>
          <div className={styles.summaryTitle}>{p.text}</div>
          {(stashStacks > 0 || stashUniques > 0) && (
            <div className={styles.summaryRow}>
              <span>Вкладка стеша:</span>
              <span>
                {stashStacks > 0 && (
                  <Price price={money(stashStacks, settings.currency, book)} />
                )}
                {stashStacks > 0 && stashUniques > 0 && " + "}
                {stashUniques > 0 && (
                  <>
                    ~<Price price={money(stashUniques, settings.currency, book)} /> уники
                  </>
                )}
              </span>
            </div>
          )}
          {(invStacks > 0 || invUniques > 0) && (
            <div className={styles.summaryRow}>
              <span>Инвентарь:</span>
              <span>
                {invStacks > 0 && (
                  <Price price={money(invStacks, settings.currency, book)} />
                )}
                {invStacks > 0 && invUniques > 0 && " + "}
                {invUniques > 0 && (
                  <>
                    ~<Price price={money(invUniques, settings.currency, book)} /> уники
                  </>
                )}
              </span>
            </div>
          )}
          <div className={styles.summaryTotal}>
            <span>Итого:</span>
            <span>
              {stashUniques + invUniques > 0 ? "~" : ""}
              <Price price={money(grandTotal, settings.currency, book)} />
            </span>
          </div>
        </div>
      )}
      <div className={styles.status}>
        {p.text} · {pricedCount} цен
        {p.occluded ? ` · скрыто подсказкой: ${p.occluded}` : ""} ·{" "}
        {book ? book.League + " · " + age(book) : p.issue || "Загрузка цен…"} ·
        Esc
      </div>
      {rows.map((h, i) => {
        const isBest = !!best && h.value === best;
        const badgeStyle = {
          left: h.x * 100 + "%",
          top: h.y * 100 + "%",
          fontSize:
            "clamp(10px," +
            Math.min(settings.scale, 1.15) * 1.05 +
            "vh,24px)",
        };

        if (h.note) {
          return (
            <div
              className={styles.price}
              data-kind="note"
              key={i}
              style={badgeStyle}
            >
              {h.note}
            </div>
          );
        }
        if (h.mark === "!") {
          return (
            <div
              className={styles.price}
              data-kind="alert"
              key={i}
              style={badgeStyle}
              title="Наведите курсор для уточнения"
            >
              !
            </div>
          );
        }

        const formatted = money(
          h.value,
          settings.currency,
          book,
          p.text !== "Runeshape Combinations",
        );
        const tier = formatted ? tierOf(h.value, divRate) : "muted";
        const displayPrice =
          formatted && (h.uncertainCount || h.unique)
            ? { ...formatted, amount: "~" + formatted.amount }
            : formatted;

        return (
          <div
            className={styles.price}
            data-best={isBest}
            data-tier={tier}
            key={i}
            style={badgeStyle}
          >
            <Price price={displayPrice} />
          </div>
        );
      })}
    </>
  );
}
