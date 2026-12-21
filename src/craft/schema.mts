import { visit } from "jsonc-parser";
import { z } from "zod";

// JSON.parse keeps the last value silently, which would mask duplicate upstream IDs.
export function readJson(text: string, label: string): unknown {
  const keys: Set<string>[] = [];
  visit(
    text,
    {
      onObjectBegin() {
        keys.push(new Set());
      },
      onObjectProperty(key, offset) {
        const current = keys[keys.length - 1];
        if (key === "__proto__")
          throw Error(label + ": invalid property at " + offset);
        if (current.has(key))
          throw Error(label + ": duplicate " + key + " at " + offset);
        current.add(key);
      },
      onObjectEnd() {
        keys.pop();
      },
      onError(_, offset) {
        throw Error(label + ": invalid JSON at " + offset);
      },
    },
    { disallowComments: true },
  );
  return JSON.parse(text);
}

const id = z
  .string()
  .min(1)
  .refine((k) => !Object.hasOwn(Object.prototype, k));
const natural = z.int().nonnegative();
const strings = z.array(id);
const table = <T extends z.ZodType>(value: T) => z.record(id, value);
const requiredTable = <T extends z.ZodType>(value: T) =>
  table(value).refine((t) => Object.keys(t).length > 0, "Empty source table");
export const version = z.string().regex(/^\d+(?:\.\d+){2,}(?:[a-z]\d*)?$/);
export const digest = z.string().regex(/^[0-9a-f]{64}$/);
export const fileName = z
  .string()
  .regex(/^[A-Za-z0-9_-]+(?:\.min)?\.(?:html|json)$/);
export const manifest = z.strictObject({
  schema: z.literal(1),
  patch: version,
  capturedAt: z.iso.datetime(),
  files: z.record(fileName, digest),
});

const tagWeight = z.object({ tag: id, weight: natural });
const augmentStat = z.object({ id, local: z.boolean() });
const mod = z.object({
  name: z.string(),
  domain: id,
  generation_type: id,
  type: id,
  required_level: natural,
  groups: strings,
  adds_tags: strings,
  implicit_tags: strings,
  spawn_weights: z.array(tagWeight),
  generation_weights: z.array(tagWeight),
  text: z.string().optional(),
  stats: z.array(
    z
      .object({ id, min: z.int(), max: z.int() })
      .refine((x) => x.min <= x.max, "Inverted range"),
  ),
  grants_effects: z.array(z.json()),
  grants_skill_gems: strings,
});

// Drop graphics and inventory UI data. Keep the upstream keys as stable IDs.
export const repoe = {
  item_classes: requiredTable(
    z.object({ name: z.string(), category_id: z.string().optional() }),
  ),
  tags: strings.min(1),
  base_items: requiredTable(
    z.object({
      item_class: id,
      name: z.string(),
      domain: id,
      release_state: id,
      drop_level: natural,
      tags: strings.min(1),
      implicits: strings,
      inherits_from: id,
      skills_granted: strings.optional(),
      properties: table(z.json()),
      requirements: table(z.int()).optional(),
    }),
  ),
  mods: requiredTable(mod),
  // Some internal classes share an empty display name. IDs in base_items still differ.
  mods_by_base: z.record(
    z.union([id, z.literal("")]),
    requiredTable(
      z.object({
        bases: strings.min(1),
        mods: table(requiredTable(requiredTable(natural))),
      }),
    ),
  ),
  augments: requiredTable(
    z.object({
      categories: table(
        z.object({
          target: z.union([id, strings]),
          stats: z.array(augmentStat).optional(),
          stat_text: z.array(z.string()).optional(),
          bonded_stat_text: z.array(z.string()).optional(),
          bonded_stats: z.array(augmentStat).optional(),
        }),
      ),
      limit: z.string().optional(),
      required_level: natural.optional(),
      type_id: id,
      type_name: z.string(),
    }),
  ),
  uniques: requiredTable(
    z.object({
      id,
      name: z.string(),
      item_class: id,
      is_alternate_art: z.boolean(),
      visual_identity: z.object({ id }),
    }),
  ),
};

export const observation = z.strictObject({
  name: z.string(),
  code: id.optional(),
  level: natural,
  families: strings,
  generation: natural,
  rawWeight: natural.nullable(),
  text: z.string(),
  spawnTags: strings,
});
export const page = z.strictObject({
  classId: id,
  tag: id.optional(),
  baseName: id.optional(),
  pools: table(z.array(observation)),
});
export const snapshot = z.strictObject({
  manifest,
  ...repoe,
  pages: requiredTable(page),
  gaps: table(id),
});
export type Snapshot = z.infer<typeof snapshot>;
export type Mod = z.infer<typeof mod>;
export type Page = z.infer<typeof page>;
export type Observation = z.infer<typeof observation>;
export const repoeFiles = Object.keys(repoe) as (keyof typeof repoe)[];

export function validate(data: Snapshot) {
  const {
    base_items: bases,
    item_classes: classes,
    mods,
    mods_by_base,
    manifest: { files },
  } = data;
  const tags = new Set(data.tags);
  if (tags.size !== data.tags.length) throw Error("Duplicate tag");
  const check = (ok: unknown, where: string) => {
    if (!ok) throw Error("Broken catalog reference: " + where);
  };
  const sources = new Set([
    ...repoeFiles.map((name) => name + ".min.json"),
    ...[
      "RePoE",
      "RePoE-end",
      "Modifiers",
      ...Object.keys(data.pages),
      ...Object.keys(data.gaps),
    ].map((name) => name + ".html"),
  ]);
  for (const name of sources) check(files[name], name);
  for (const file of Object.keys(files))
    check(sources.has(file), file + " / missing table");
  for (const [name, p] of Object.entries(data.pages)) {
    check(!data.gaps[name] && classes[p.classId], name + " / " + p.classId);
    check(p.pools.normal?.length, name + " / missing normal pool");
    if (p.tag) check(tags.has(p.tag), name + " / " + p.tag);
    for (const [mechanic, rows] of Object.entries(p.pools)) {
      const seen = new Set<string>();
      for (const row of rows) {
        if (row.code) check(mods[row.code], name + " / " + row.code);
        for (const tag of row.spawnTags)
          check(tags.has(tag), name + " / " + tag);
        const key = JSON.stringify([
          row.code,
          row.level,
          row.generation,
          row.name,
          row.families,
          row.spawnTags,
          row.text,
        ]);
        if (seen.has(key))
          throw Error(
            "Duplicate PoE2DB row: " + name + " / " + mechanic + " / " + key,
          );
        seen.add(key);
      }
    }
  }
  for (const [key, m] of Object.entries(mods)) {
    for (const gem of m.grants_skill_gems) check(bases[gem], key + " / " + gem);
    for (const tag of [
      ...m.adds_tags,
      ...m.implicit_tags,
      ...m.spawn_weights.map((w) => w.tag),
      ...m.generation_weights.map((w) => w.tag),
    ])
      check(tags.has(tag), key + " / " + tag);
  }
  for (const [key, b] of Object.entries(bases)) {
    check(classes[b.item_class], key + " / " + b.item_class);
    for (const gem of b.skills_granted ?? [])
      check(bases[gem], key + " / " + gem);
    for (const tag of b.tags) check(tags.has(tag), key + " / " + tag);
    for (const mid of b.implicits) check(mods[mid], key + " / " + mid);
    const target = b.properties.full_stack_turns_into;
    if (target !== undefined)
      check(typeof target === "string" && bases[target], key + " / stack");
  }
  for (const key of Object.keys(data.augments)) check(bases[key], key);
  const seen = new Set<string>();
  for (const [category, groups] of Object.entries(mods_by_base)) {
    for (const [signature, pool] of Object.entries(groups)) {
      for (const key of pool.bases) {
        const b = bases[key];
        check(
          b &&
            !seen.has(key) &&
            b.tags.join(",") === signature &&
            classes[b.item_class].name === category,
          category + " / " + key,
        );
        seen.add(key);
      }
      for (const [side, types] of Object.entries(pool.mods)) {
        for (const [type, tiers] of Object.entries(types)) {
          for (const [key, level] of Object.entries(tiers)) {
            const m = mods[key];
            check(
              m &&
                m.type === type &&
                m.generation_type === side &&
                m.required_level === level,
              category + " / " + type + " / " + key,
            );
          }
        }
      }
    }
  }
  for (const key of Object.keys(bases))
    check(seen.has(key), key + " / missing pool");
  return data;
}
