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
  advancedCopy: true,
  scan: "Alt+R",
  league: "",
  currency: "Auto",
  scale: 1,
  opacity: 0.97,
  floor: 0,
  ritual: true,
  seer: true,
  expedition: true,
  startup: false,
};
export type Settings = typeof defaults;
export type Hit = { name: string; x: number; y: number; count: number };
export type Panel = {
  openSettings?: boolean;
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
  craft: (
    request: import("./craft/builder.mts").CraftRequest,
  ) => Promise<import("./craft/builder.mts").CraftResponse>;
  listen: (fn: (panel: Panel) => void) => void;
  save: (s: Settings, key: string, remove: boolean) => Promise<void>;
  account: (
    action: "connect" | "list" | "get" | "disconnect",
    name?: string,
  ) => Promise<import("./dashboard/profile").Account>;
  demo: () => void;
  listings: (
    token: number,
    league: string,
    query: ReturnType<typeof import("./item").tradeQuery>,
  ) => Promise<import("./listings").TradeResult>;
  trade: (url: string) => void;
  close: () => void;
  settings: () => void;
};
declare global {
  interface Window {
    lens: Bridge;
  }
}
