import s from "./card.module.css";

export function Tiers({ labels }: { labels: string[] }) {
  const title = labels
    .map(
      (t) =>
        (t[0] === "P" ? "Префикс" : "Суффикс") +
        (t.length > 1 ? ", тир " + t.slice(1) : ", тир неизвестен"),
    )
    .join(" + ");
  return (
    <span className={s.tiers} title={title} aria-label={title}>
      {labels.map((t, i) => (
        <span key={i} data-side={t[0]}>
          {t}
        </span>
      ))}
    </span>
  );
}
