export type Bounds = {
  X: number;
  Y: number;
  Width: number;
  Height: number;
  MouseX: number;
  MouseY: number;
};
export type TradeStatus = "available" | "securable" | "online";
export const defaults = {
  item: "Alt+E",
  advancedCopy: true,
  scan: "Alt+R",
  inventory: "Alt+I",
  craft: "Alt+C",
  league: "",
  currency: "Auto",
  tradeStatus: "available" as TradeStatus,
  scale: 1,
  opacity: 0.97,
  floor: 0,
  ritual: true,
  warSpoils: true,
  seer: true,
  expedition: true,
  startup: false,
};
export type Settings = typeof defaults;
export type Hit = {
  name: string;
  x: number;
  y: number;
  count: number;
  mark?: "!" | "?" | "<";
  note?: string;
  uncertainCount?: boolean;
  zone?: "stash" | "inventory";
  unique?: boolean;
};
export type Panel = {
  openSettings?: boolean;
  openCraft?: boolean;
  openBuild?: boolean;
  hasKey?: boolean;
  hits?: Hit[];
  occluded?: number;
  mode: "settings" | "item" | "message" | "scan" | "craft";
  text: string;
  settings: Settings;
  book?: import("./price").Book;
  issue?: string;
  estimate?: import("./price").Estimate;
  estimating?: boolean;
  predictionError?: string;
  revision?: number;
};
export type CraftProgress = {
  stage: string;
  done: number;
  total: number;
};
export type CraftSessionSnapshot = {
  session: import("./craft/session.mts").CraftSessionState;
  sessions: import("./craft/session.mts").CraftSessionSummary[];
  plan?: import("./craft/planner.mts").PlanResult;
  comparison?: import("./craft/strategies.mts").StrategyComparison;
  expenses: import("./craft/session.mts").ExpenseTotals;
  priceSheet: import("./craft/pricing.mts").PriceSheet;
  busy: boolean;
  progress?: CraftProgress;
  error?: string;
  importError?: string;
  checking?: boolean;
};
export type CraftSessionAction =
  | { kind: "get" }
  | {
      kind: "update";
      patch: Partial<
        Pick<
          import("./craft/session.mts").CraftSessionState,
          | "title"
          | "item"
          | "goal"
          | "limits"
          | "manualPrices"
          | "basePrice"
          | "missSalvage"
          | "selectedStrategy"
        >
      >;
    }
  | { kind: "plan" }
  | { kind: "cancel" }
  | { kind: "pin"; pinned: boolean }
  | { kind: "collapse"; collapsed: boolean }
  | { kind: "import-text"; text: string; baseId?: string; forceBase?: boolean }
  | {
      kind: "confirm-proposal";
      operationId: string;
      expectedVersion: number;
      confirmed: import("./craft/session.mts").ExpenseLine[];
      acceptBaseMismatch?: boolean;
    }
  | { kind: "discard-proposal" }
  | {
      kind: "edit-step";
      operationId: string;
      confirmed: import("./craft/session.mts").ExpenseLine[];
    }
  | { kind: "undo-step" }
  | { kind: "switch-session"; sessionId: string }
  | { kind: "create-session"; title?: string; baseId?: string }
  | { kind: "delete-session"; sessionId: string }
  | { kind: "reset"; keepGoal?: boolean; keepHistory?: boolean };

export type BuildAction =
  | { kind: "list" }
  | { kind: "load"; buildId: string }
  | { kind: "create"; build: import("./build/schema.mts").BuildDocument }
  | { kind: "save-draft"; build: import("./build/schema.mts").BuildDocument }
  | { kind: "commit"; build: import("./build/schema.mts").BuildDocument }
  | { kind: "discard-draft"; buildId: string }
  | { kind: "rename"; buildId: string; name: string }
  | { kind: "delete"; buildId: string }
  | {
      kind: "calculate";
      build: import("./build/schema.mts").BuildDocument;
      previousValid?: import("./build/schema.mts").CalcResult;
    }
  | { kind: "import-pob-code"; code: string; name?: string }
  | { kind: "import-pob-xml"; xml: string; name?: string }
  | { kind: "export-pob-code"; build: import("./build/schema.mts").BuildDocument }
  | { kind: "export-pob-xml-file"; build: import("./build/schema.mts").BuildDocument }
  | { kind: "export-wl-file"; build: import("./build/schema.mts").BuildDocument }
  | { kind: "import-file-dialog" }
  | { kind: "migrate-patch"; build: import("./build/schema.mts").BuildDocument }
  | { kind: "engine-status" }
  | { kind: "engine-check-update" }
  | { kind: "engine-install-update" }
  | { kind: "engine-rollback" };

export type Bridge = {
  craft: (
    request: import("./craft/builder.mts").CraftRequest,
  ) => Promise<import("./craft/builder.mts").CraftResponse>;
  craftSession: (action: CraftSessionAction) => Promise<CraftSessionSnapshot>;
  onCraftSession: (fn: (snapshot: CraftSessionSnapshot) => void) => () => void;
  build: <T = any>(action: BuildAction) => Promise<T>;
  sendToBuild: (req: import("./build/schema.mts").TryOnRequest) => void;
  onBuildTryOn: (
    fn: (req: import("./build/schema.mts").TryOnRequest) => void,
  ) => () => void;
  openCraftDashboard: () => void;
  sendToCraft: (text: string) => void;
  resizeCraftOverlay: (height: number) => void;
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
