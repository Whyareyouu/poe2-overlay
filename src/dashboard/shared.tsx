import { useEffect, useRef, useState, type ReactNode } from "react";
import { Package, X, type LucideIcon } from "lucide-react";
import { artwork } from "./profile";

export function useStored<T>(key: string, initial: T) {
  const [value, set] = useState<T>(() => {
    try {
      return JSON.parse(localStorage.getItem(key) ?? "null") ?? initial;
    } catch {
      return initial;
    }
  });
  const [failed, fail] = useState(false);
  useEffect(() => {
    try {
      localStorage.setItem(key, JSON.stringify(value));
      fail(false);
    } catch {
      fail(true);
    }
  }, [key, value]);
  return [value, set, failed] as const;
}
export function Heading({
  title,
  children,
}: {
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="heading">
      <h1>{title}</h1>
      <div className="grow" />
      {children}
    </div>
  );
}
export function PanelTitle({
  icon: Icon,
  title,
  children,
}: {
  icon: LucideIcon;
  title: string;
  children?: ReactNode;
}) {
  return (
    <div className="phead">
      <Icon size={21} />
      <h2>{title}</h2>
      <div className="right row">{children}</div>
    </div>
  );
}
export function Corners() {
  return (
    <>
      {["tl", "tr", "bl", "br"].map((k) => (
        <svg
          key={k}
          aria-hidden="true"
          viewBox="0 0 28 28"
          className={"corner " + k}
        >
          <path
            d="M2 27V10L10 2H27M6 22V12L12 6H22M2 2H7V7H2Z"
            fill="none"
            stroke="currentColor"
          />
          <path d="M8 13L13 8L12 12Z" fill="currentColor" />
        </svg>
      ))}
    </>
  );
}
export function Slot({ base, icon }: { base: string; icon?: string }) {
  const [broken, set] = useState("");
  const src = icon || artwork(base);
  return (
    <span className="slot">
      {src && broken !== src ? (
        <img alt="" className="loot" src={src} onError={() => set(src)} />
      ) : (
        <Package className="gold" size={21} />
      )}
    </span>
  );
}
export function Modal({
  title,
  close,
  children,
}: {
  title: string;
  close: () => void;
  children: ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current!;
    dialog.showModal();
    return () => dialog.close();
  }, []);
  return (
    <dialog ref={ref} aria-label={title} onCancel={close}>
      <div className="row">
        <h2>{title}</h2>
        <button className="plain right" aria-label="Закрыть" onClick={close}>
          <X size={19} />
        </button>
      </div>
      {children}
    </dialog>
  );
}
