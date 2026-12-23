import { useState } from "react";
import { ChevronRight } from "lucide-react";
import type { Comparison } from "./listings";
import { Tiers } from "./Tiers";
import { Price } from "./Currency";
import s from "./card.module.css";

function elapsed(indexed?: string) {
  const min = Math.max(
    0,
    Math.floor((Date.now() - Date.parse(indexed ?? "")) / 60000),
  );
  if (!Number.isFinite(min)) return "—";
  if (min < 1) return "сейчас";
  if (min < 60) return min + " мин";
  if (min < 1440) return Math.floor(min / 60) + " ч";
  return Math.floor(min / 1440) + " д";
}

export function Offers({
  offers,
  commonLines,
  targetCount,
  closest,
}: Pick<Comparison, "offers" | "targetCount"> & {
  commonLines?: Set<string>;
  closest?: boolean;
}) {
  const [open, select] = useState(-1);
  if (!offers.length)
    return (
      <div className={s.empty}>
        Нет предложений с ценой. Отключите часть фильтров и повторите поиск.
      </div>
    );
  return (
    <section className={s.offers} aria-label="Объявления PoE2 Trade">
      <div className={s.head}>
        <span>Цена · {offers.length}</span>
        <span
          title={
            closest && targetCount
              ? "Сначала ближайшие по среднему абсолютному отклонению. В строке показано среднее отклонение со знаком."
              : "Число сопоставленных характеристик и среднее отклонение от вашей вещи"
          }
        >
          {closest && targetCount ? "Ближайшие" : "Сравнено"}
        </span>
        <span>iLvl</span>
        <span>Кач.</span>
        <span>Продавец</span>
        <span>На сайте</span>
      </div>
      {offers.map(
        (
          {
            price,
            delta,
            quality,
            ilvl,
            account,
            indexed,
            lines,
            lineDiffs,
            tiers,
            name,
            matched,
            excluded,
            stale,
          },
          i,
        ) => {
          const percent = delta == null ? null : Math.round(delta * 100);
          return (
            <div key={i}>
              <button
                className={s.offer}
                aria-expanded={open === i}
                onClick={() => select(open === i ? -1 : i)}
              >
                <span>
                  <ChevronRight size={13} />
                  <Price price={price} />
                </span>
                <span
                  className={excluded ? s.excluded : undefined}
                  title={
                    excluded
                      ? "Вне расчёта · " + excluded
                      : "Сравнено характеристик и среднее отклонение"
                  }
                >
                  {targetCount > 0 && `${matched}/${targetCount} `}
                  {excluded
                    ? "×"
                    : percent == null
                      ? "—"
                      : (percent > 0 ? "+" : "") + percent + "%"}
                </span>
                <span>{ilvl ?? "—"}</span>
                <span>{quality == null ? "—" : quality + "%"}</span>
                <span title={account}>{account || "—"}</span>
                <span
                  className={stale ? s.excluded : undefined}
                  title={
                    stale
                      ? "Объявление старше 7 дней · " + (indexed ?? "")
                      : indexed
                  }
                >
                  {elapsed(indexed)}
                </span>
              </button>
              {open === i && (
                <div className={s.mods}>
                  <strong>{name}</strong>
                  {excluded && (
                    <div className={s.excluded}>Вне расчёта · {excluded}</div>
                  )}
                  {lines.map((l, j) => {
                    const diff = lineDiffs?.get(j);
                    const isCommon = commonLines?.has(l) ?? false;
                    return (
                      <div
                        key={j}
                        className={
                          isCommon
                            ? `${s.modLine} ${s.commonLine}`
                            : s.modLine
                        }
                      >
                        {tiers.has(j) && <Tiers labels={tiers.get(j)!} />}
                        <span>{l}</span>
                        {diff && diff.delta !== 0 && (
                          <span
                            className={
                              !diff.clear
                                ? s.diffNeutral
                                : diff.delta > 0
                                  ? s.diffUp
                                  : s.diffDown
                            }
                            title="Отличие от вашей вещи"
                          >
                            {diff.delta > 0 ? `+${diff.delta}` : diff.delta}
                          </span>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          );
        },
      )}
    </section>
  );
}
