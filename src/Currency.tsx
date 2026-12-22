import { artwork } from "./dashboard/profile";
import styles from "./currency.module.css";

const orbs = new Map([
  ["exalted", "Exalted Orb"],
  ["chaos", "Chaos Orb"],
  ["divine", "Divine Orb"],
]);

export function CurrencyIcon({ name, size }: { name: string; size?: number }) {
  const src = artwork(name);
  if (!src) return null;
  return (
    <img
      className={styles.icon}
      src={src}
      alt={name}
      title={name}
      width={size}
      height={size}
      draggable={false}
    />
  );
}

export function Price({
  price,
}: {
  price?: { amount: number | string; currency: string };
}) {
  if (!price) return "?";
  const name = orbs.get(price.currency);
  return (
    <span className={styles.amount}>
      {price.amount}
      {name ? <CurrencyIcon name={name} /> : " " + price.currency}
    </span>
  );
}
