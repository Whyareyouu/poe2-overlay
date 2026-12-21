import { z } from "zod";
import { itemState, type Problem, type ItemState } from "./rules.mts";
export const actionRequest = z.strictObject({
  id: z.string().min(1),
  omens: z.array(z.string()).default([]),
  outcomes: z.array(z.string()).default([]),
  values: z.record(z.string(), z.array(z.int())).optional(),
  quality: z.int().positive().optional(),
  inputs: z.array(itemState).default([]),
});
export type Request = z.infer<typeof actionRequest>;
type Next = {
  status: "ready";
  step: string;
  options: string[];
  count: number;
  player: boolean;
};
export type Applied = { status: "applied"; item: ItemState };
export type Result =
  | Problem
  | Next
  | Applied
  | { status: "terminal"; outcome: string; baseId?: string };
export function ready(
  step: string,
  options: string[],
  player = false,
  count = 1,
): Next {
  return { status: "ready", step, options, player, count };
}
export function applied(item: ItemState): Applied {
  return { status: "applied", item };
}
