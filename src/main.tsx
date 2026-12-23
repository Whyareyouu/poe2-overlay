import "./tokens.css";
import { Dashboard } from "./dashboard/Dashboard";
import { Prices } from "./Prices";
import { Card } from "./Card";
import { CraftCard } from "./CraftCard";
import { createRoot } from "react-dom/client";
import { useEffect, useState } from "react";
import { type Panel } from "./model";
import styles from "./base.module.css";
function App() {
  const [p, set] = useState<Panel>();
  useEffect(() => {
    window.lens.listen(set);
    window.addEventListener("keydown", (e) => {
      if (
        e.key === "Escape" &&
        !e.defaultPrevented &&
        !document.querySelector("dialog[open]")
      )
        window.lens.close();
    });
  }, []);
  if (!p) return null;
  if (p.mode === "scan") return <Prices p={p} />;
  if (p.mode === "item") return <Card p={p} key={p.revision} />;
  if (p.mode === "craft") return <CraftCard p={p} />;
  if (p.mode === "settings") return <Dashboard p={p} />;
  return <main className={styles.banner}>{p.text}</main>;
}
createRoot(document.getElementById("root")!).render(<App />);
