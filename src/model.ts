export type Bounds = {
  X: number;
  Y: number;
  Width: number;
  Height: number;
  MouseX: number;
  MouseY: number;
};
export const defaults = {
  item: "Alt+E",
  scan: "Alt+R",
  league: "",
  currency: "Auto",
  scale: 1,
  opacity: 0.97,
  seconds: 20,
  floor: 0,
  ritual: true,
  seer: true,
  expedition: true,
  startup: false,
};
export type Settings = typeof defaults;
export type Hit = { name: string; x: number; y: number; count: number };
export type Panel = {
  hasKey?: boolean;
  hits?: Hit[];
  mode: "settings" | "item" | "message" | "scan";
  text: string;
  settings: Settings;
  book?: import("./price").Book;
  issue?: string;
  estimate?: import("./price").Estimate;
  estimating?: boolean;
  predictionError?: string;
  revision?: number;
};
export type Bridge = {
  listen: (fn: (panel: Panel) => void) => void;
  save: (s: Settings, key: string, remove: boolean) => Promise<void>;
  demo: () => void;
  trade: (url: string, external: boolean) => void;
  close: () => void;
  settings: () => void;
};
declare global {
  interface Window {
    lens: Bridge;
  }
}
