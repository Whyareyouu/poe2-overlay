import type { Filter } from "./item";

export interface Habit {
  on: boolean;
  /** Consecutive items with the same manual override (capped at HABIT_AFTER). */
  n: number;
}

export type Habits = Record<string, Habit>;

export const HABIT_AFTER = 2;
export const HABIT_MAX = 400;
const STORAGE_KEY = "wraeclast-lens:search-habits:v1";

export function habitKey(itemClass: string, f: Pick<Filter, "group" | "id" | "tag">): string {
  const cleanId = f.id.replace(/^(explicit|implicit|crafted|fractured|desecrated|enchant|rune)\./, "");
  const prefix =
    f.group === "stat" &&
    f.tag &&
    ["enchant", "rune", "implicit"].includes(f.tag)
      ? `${f.tag}:`
      : "";
  return `${itemClass}|${f.group}:${prefix}${cleanId}`;
}

export function habitOf(habits: Habits, key: string): boolean | null {
  const entry = Object.hasOwn(habits, key) ? habits[key] : undefined;
  return entry && entry.n >= HABIT_AFTER ? entry.on : null;
}

export interface SwitchedHabit {
  key: string;
  base: boolean;
  now: boolean;
}

export function learnHabits(
  before: Habits,
  switches: SwitchedHabit[],
  again = false,
): Habits {
  const out: Habits = { ...before };
  for (const { key, base, now } of switches) {
    const prev = Object.hasOwn(out, key) ? out[key] : undefined;
    if (prev && prev.on === now) {
      if (!again && now !== base) {
        delete out[key];
        out[key] = { on: now, n: Math.min(HABIT_AFTER, prev.n + 1) };
      }
      continue;
    }
    delete out[key];
    if (now !== base && !again) {
      out[key] = { on: now, n: 1 };
    }
  }
  const entries = Object.entries(out);
  return entries.length > HABIT_MAX
    ? Object.fromEntries(entries.slice(-HABIT_MAX))
    : out;
}

export function readHabits(raw: string | null): Habits {
  try {
    const parsed: unknown = JSON.parse(raw ?? "{}");
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    const valid = Object.entries(parsed as Record<string, unknown>)
      .filter(
        ([k, v]) =>
          k.length < 200 &&
          k.includes("|") &&
          !!v &&
          typeof v === "object" &&
          typeof (v as Habit).on === "boolean" &&
          Number.isInteger((v as Habit).n) &&
          (v as Habit).n > 0,
      )
      .slice(-HABIT_MAX)
      .map(([k, v]) => [
        k,
        { on: (v as Habit).on, n: Math.min(HABIT_AFTER, (v as Habit).n) },
      ]);
    return Object.fromEntries(valid);
  } catch {
    return {};
  }
}

export function loadHabits(): Habits {
  try {
    return readHabits(globalThis.localStorage?.getItem(STORAGE_KEY) ?? null);
  } catch {
    return {};
  }
}

export function saveHabits(habits: Habits): void {
  try {
    globalThis.localStorage?.setItem(STORAGE_KEY, JSON.stringify(habits));
  } catch {
    // Ignore storage quota or SSR errors.
  }
}

export function applyHabits(
  itemClass: string,
  rows: Filter[],
  habits: Habits,
): Filter[] {
  let changed = false;
  const next = rows.map((f) => {
    if (f.group !== "stat" && f.group !== "equipment_filters") return f;
    const pref = habitOf(habits, habitKey(itemClass, f));
    if (pref === null || pref === f.enabled) return f;
    changed = true;
    return { ...f, enabled: pref };
  });
  return changed ? next : rows;
}
