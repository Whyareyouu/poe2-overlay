import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import path from "node:path";

export interface RateTier {
  rule: string;
  max: number;
  window: number;
  hits: number[];
  theirs?: number[];
}

export interface RateLimits {
  tiers: RateTier[];
  until: number;
}

type HeaderGetter = (name: string) => string | null;

const ALONE = 0.9;
const TOGETHER = 0.75;
const LATELY = 300_000;
const SLACK = 10_000;
const MINUTES = 900_000;
const SHARE = 0.8;
const SHARE_LONG = 0.9;
const OURS = 0.4;

function seed(rule: string, list: [number, number][]): RateLimits {
  return {
    tiers: list.map(([max, s]) => ({
      rule,
      max,
      window: s * 1000,
      hits: [],
    })),
    until: 0,
  };
}

export const SEARCH_SEED = (): RateLimits =>
  seed("Ip", [
    [5, 10],
    [15, 60],
    [30, 300],
    [600, 21600],
  ]);

export const FETCH_SEED = (): RateLimits =>
  seed("Ip", [
    [12, 4],
    [16, 12],
    [50, 300],
    [1000, 21600],
  ]);

function live(
  list: readonly number[] | undefined,
  window: number,
  now: number,
): number[] {
  return (list ?? [])
    .filter((h) => h > now - window)
    .map((h) => Math.min(h, now));
}

function usable(max: number, share: number): number {
  return Math.max(1, Math.min(max - 1, Math.floor(max * share)));
}

function hasCompany(l: RateLimits, t: RateTier, now: number): boolean {
  return l.tiers.some(
    (x) =>
      x.rule === t.rule &&
      live(x.theirs, Math.min(x.window, Math.max(t.window, LATELY)), now)
        .length > 0,
  );
}

function comingTheirs(l: RateLimits, t: RateTier, now: number): number {
  const theirs = live(t.theirs, t.window, now);
  if (!theirs.length) return 0;
  if (t.window > MINUTES) {
    const earliest = Math.min(theirs[0]!, ...t.hits.slice(0, 1));
    return Math.max(
      theirs.length,
      Math.ceil((theirs.length * t.window) / Math.max(t.window / 6, now - earliest)),
    );
  }
  return Math.max(
    theirs.length,
    ...l.tiers
      .filter((x) => x.rule === t.rule && x.window >= 30_000 && x.window < t.window)
      .map((x) => {
        const n = live(x.theirs, x.window, now).length;
        return n > 1 ? Math.ceil((n * t.window) / x.window) : 0;
      }),
  );
}

function crowdedUntil(l: RateLimits, t: RateTier, now: number): number {
  const mine = live(t.hits, t.window, now);
  const n = comingTheirs(l, t, now);
  const long = t.window > MINUTES;
  const room = Math.max(
    long ? Math.floor(t.max * OURS) : 1,
    Math.floor(t.max * (long ? SHARE_LONG : SHARE)) - n,
  );
  if (!n || mine.length < room) return 0;
  return Math.min(mine[mine.length - room]! + t.window, long ? Infinity : now + 60_000);
}

export function readyAt(l: RateLimits, now: number): number {
  let at = l.until > now ? l.until : 0;
  for (const t of l.tiers) {
    const all = [
      ...live(t.hits, t.window, now),
      ...live(t.theirs, t.window, now),
    ].sort((a, b) => a - b);
    const cap = usable(t.max, hasCompany(l, t, now) ? TOGETHER : ALONE);
    if (all.length >= cap) {
      at = Math.max(at, all[all.length - cap]! + t.window);
    }
    if (t.window >= 120_000) {
      at = Math.max(at, crowdedUntil(l, t, now));
    }
  }
  return at;
}

export function othersSearching(l: RateLimits, now: number): boolean {
  return l.tiers.some(
    (t) => t.window >= 30_000 && live(t.theirs, t.window, now).length > 1,
  );
}

export function spendSlot(l: RateLimits, now: number): RateLimits {
  return {
    ...l,
    tiers: l.tiers.map((t) => ({
      ...t,
      hits: [...live(t.hits, t.window + SLACK, now), now],
    })),
  };
}

export function learnHeaders(
  l: RateLimits,
  get: HeaderGetter,
  now: number,
  open = 0,
): RateLimits {
  let until = l.until;
  const tiers: RateTier[] = [];
  const rules = (get("x-rate-limit-rules") ?? "")
    .split(",")
    .map((r) => r.trim())
    .filter(Boolean);
  for (const rule of rules) {
    const limitParts = (get(`x-rate-limit-${rule}`) ?? "").split(",");
    const stateParts = (get(`x-rate-limit-${rule}-state`) ?? "").split(",");
    limitParts.forEach((text, i) => {
      const [max = 0, s = 0] = text.split(":").map(Number);
      const [used = 0, , penalty = 0] = (stateParts[i] ?? "")
        .split(":")
        .map(Number);
      if (!(max > 0) || !(s > 0)) return;
      const window = s * 1000;
      const old = l.tiers.find((t) => t.rule === rule && t.window === window);
      const hits = live(old?.hits, window + SLACK, now);
      const mine = live(hits, window, now);
      const known = live(old?.theirs, window, now);
      const more = used - hits.length - known.length;
      const less = mine.length - open + known.length - used;
      const least = used + open;
      const theirs =
        more > 0
          ? [...known, ...Array<number>(Math.min(more, max)).fill(now)]
          : known.slice(Math.max(0, Math.min(known.length, less)));
      tiers.push({
        rule,
        max,
        window,
        hits:
          least < mine.length
            ? mine.slice(mine.length - Math.max(0, least))
            : hits,
        ...(theirs.length ? { theirs } : {}),
      });
      if (penalty > 0) until = Math.max(until, now + penalty * 1000);
    });
  }
  return { tiers: tiers.length ? tiers : l.tiers, until };
}

export function askedWait(retryAfter: string | null, now: number): number {
  const s = Number(retryAfter);
  if (retryAfter && Number.isFinite(s) && s > 0) return s * 1000;
  const date = Date.parse(retryAfter ?? "") - now;
  if (Number.isFinite(date) && date > 0) return Math.max(60_000, date);
  return 60_000;
}

export type PersistedLimits = {
  search: RateLimits;
  fetch: RateLimits;
};

export function loadPersistedLimits(file: string): PersistedLimits {
  try {
    if (!existsSync(file)) {
      return { search: SEARCH_SEED(), fetch: FETCH_SEED() };
    }
    const raw = JSON.parse(readFileSync(file, "utf8")) as Partial<PersistedLimits>;
    const valid = (x: unknown): x is RateLimits =>
      !!x &&
      typeof x === "object" &&
      Array.isArray((x as RateLimits).tiers) &&
      typeof (x as RateLimits).until === "number";
    return {
      search: valid(raw.search) ? raw.search : SEARCH_SEED(),
      fetch: valid(raw.fetch) ? raw.fetch : FETCH_SEED(),
    };
  } catch {
    return { search: SEARCH_SEED(), fetch: FETCH_SEED() };
  }
}

export function savePersistedLimits(file: string, data: PersistedLimits): void {
  try {
    mkdirSync(path.dirname(file), { recursive: true });
    const tmp = file + ".tmp";
    writeFileSync(tmp, JSON.stringify(data));
    renameSync(tmp, file);
  } catch {
    // Non-fatal: rate-limit history stays in memory.
  }
}
