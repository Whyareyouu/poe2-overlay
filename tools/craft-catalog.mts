import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import {
  forBase,
  indexCatalog,
  specialObservations,
} from "../src/craft/catalog.mts";
import { diff, report, summary } from "../src/craft/report.mts";
import { readJson } from "../src/craft/schema.mts";
import {
  itemState,
  limits,
  rulesFor,
  stateIssue,
  targetMod,
} from "../src/craft/rules.mts";
import { action, availableActions } from "../src/craft/actions.mts";
import { actionRequest } from "../src/craft/transition.mts";
import { checkGoal, goalOptions } from "../src/craft/goal.mts";
import { objective } from "../src/craft/objective.mts";
import { oddsTable } from "../src/craft/odds.mts";
import { craftLimitsSchema, planCraft } from "../src/craft/planner.mts";
import { priceSheetSchema } from "../src/craft/pricing.mts";
import { compareStrategies } from "../src/craft/strategies.mts";
import {
  decode,
  encode,
  install,
  loadCatalog,
  rollback,
} from "../src/craft/store.mts";
import { build, download, latestPatch, seal } from "./craft-source.mts";

const usage = [
  "npm run craft:catalog -- <команда>",
  "verify [каталог] [версия игры]",
  "classes [каталог]",
  "bases <ID класса> [каталог]",
  "base <ID или полное имя> [каталог]",
  "item <предмет.json или описание.txt> [каталог] [ID базы для импорта]",
  "rules <запрос.json> [каталог]",
  "odds <запрос.json> [каталог]",
  "plan <запрос.json> [каталог]",
  "report <новый файл.json> [каталог]",
  "check [каталог]",
  "fetch <новая папка>",
  "seal <папка источников> <версия>",
  "build <папка источников> <новый файл.gz>",
  "diff <файл.gz> [каталог]",
  "install <файл.gz> [каталог]",
  "rollback [каталог]",
].join("\n");

async function main(command: string, ...args: string[]) {
  const bundled = join("data", "craft");
  const [first, second] = args;
  const arity = (min: number, max = min) => {
    if (args.length < min || args.length > max) throw Error(usage);
  };
  switch (command) {
    case "fetch":
      arity(1);
      await download(first);
      return { sources: first };
    case "seal":
      arity(2);
      seal(first, second);
      return { sources: first, patch: second };
    case "build": {
      arity(2);
      const data = build(first);
      const bytes = encode(data);
      writeFileSync(second, bytes, { flag: "wx" });
      return { file: second, patch: data.manifest.patch, bytes: bytes.length };
    }
    case "install":
      arity(1, 2);
      return install(second ?? bundled, readFileSync(first));
    case "rollback":
      arity(0, 1);
      return rollback(first ?? bundled);
    case "verify": {
      arity(0, 2);
      const { catalog, ...status } = loadCatalog(first ?? bundled, second);
      return { ...status, ...summary(catalog) };
    }
    case "check": {
      arity(0, 1);
      const latest = await latestPatch();
      const { catalog, ...status } = loadCatalog(first ?? bundled, latest);
      return { ...status, latest };
    }
    case "diff": {
      arity(1, 2);
      const { catalog, ...status } = loadCatalog(second ?? bundled);
      return {
        ...status,
        ...diff(catalog, indexCatalog(decode(readFileSync(first)))),
      };
    }
    case "classes": {
      arity(0, 1);
      const { catalog, ...status } = loadCatalog(first ?? bundled);
      const classes = Object.entries(catalog.classBases).map(([id, ids]) => ({
        id,
        name: catalog.data.item_classes[id].name,
        bases: ids.length,
        withAffixes: ids.filter((key) => {
          const { prefix, suffix } = catalog.applicability[key].pool.mods;
          return prefix || suffix;
        }).length,
        withPage: ids.filter(
          (key) => catalog.applicability[key].pages.length === 1,
        ).length,
      }));
      return { ...status, classes };
    }
    case "bases": {
      arity(1, 2);
      const { catalog, ...status } = loadCatalog(second ?? bundled);
      if (!Object.hasOwn(catalog.classBases, first))
        throw Error("Неизвестный класс");
      const bases = catalog.classBases[first].map((id) => {
        const { base, pages, normal } = forBase(catalog, id);
        return {
          id,
          name: base.name,
          release: base.release_state,
          tags: base.tags,
          pages,
          normal: normal.length,
          weighted: normal.filter((x) => x.weight).length,
        };
      });
      return { ...status, classId: first, bases };
    }
    case "base": {
      arity(1, 2);
      const { catalog, ...status } = loadCatalog(second ?? bundled);
      const items = catalog.data.base_items;
      const ids = Object.hasOwn(items, first)
        ? [first]
        : Object.keys(items).filter((id) => items[id].name === first);
      if (ids.length !== 1)
        throw Error(
          ids.length
            ? "Уточните ID базы\n" + ids.join("\n")
            : "Неизвестная база",
        );
      return {
        ...status,
        ...forBase(catalog, ids[0]),
        pageObservations: specialObservations(catalog, ids[0]),
      };
    }
    case "item": {
      arity(1, 3);
      const { catalog, ...status } = loadCatalog(second ?? bundled);
      const input = readFileSync(first, "utf8").trim();
      if (!input.startsWith("{")) {
        const { importItem } = await import("../src/craft/import.mts");
        return { ...status, result: importItem(catalog, input, args[2]) };
      }
      arity(1, 2);
      const item = itemState.parse(readJson(input, first));
      const { calculateItem } = await import("../src/craft/properties.mts");
      return {
        ...status,
        result: {
          item,
          ...calculateItem(rulesFor(catalog, item.baseId), item),
        },
      };
    }
    case "rules": {
      arity(1, 2);
      const { catalog, ...status } = loadCatalog(second ?? bundled);
      const request = z
        .strictObject({
          item: itemState,
          goal: z.array(targetMod).optional(),
          action: actionRequest.optional(),
          listGoals: z.boolean().default(false),
        })
        .parse(readJson(readFileSync(first, "utf8"), first));
      const { item } = request;
      const rules = rulesFor(catalog, item.baseId);
      const issue = stateIssue(rules, item);
      if (issue) return { ...status, issue };
      return {
        ...status,
        base: rules.b.base.name,
        limits: limits(rules, item),
        actions: availableActions(rules, item),
        goals: request.listGoals ? goalOptions(rules, item) : undefined,
        goal: request.goal ? checkGoal(rules, item, request.goal) : undefined,
        action: request.action
          ? action(rules, item, request.action)
          : undefined,
      };
    }
    case "odds": {
      arity(1, 2);
      const { catalog, ...status } = loadCatalog(second ?? bundled);
      const req = z
        .strictObject({
          item: itemState,
          goal: objective,
          includeUnmodelled: z.boolean().default(true),
        })
        .parse(readJson(readFileSync(first, "utf8"), first));
      const rules = rulesFor(catalog, req.item.baseId);
      return {
        ...status,
        base: rules.b.base.name,
        ...oddsTable(rules, req.item, req.goal, {
          includeUnmodelled: req.includeUnmodelled,
        }),
      };
    }
    case "plan": {
      arity(1, 2);
      const { catalog, ...status } = loadCatalog(second ?? bundled);
      const req = z
        .strictObject({
          item: itemState,
          goal: objective,
          priceSheet: priceSheetSchema.optional(),
          limits: craftLimitsSchema.optional(),
        })
        .parse(readJson(readFileSync(first, "utf8"), first));
      const rules = rulesFor(catalog, req.item.baseId);
      const plan = planCraft(
        rules,
        req.item,
        req.goal,
        req.priceSheet,
        req.limits,
      );
      const comparison = compareStrategies(plan.plans, {
        budgetMode: req.limits?.budget !== undefined,
      });
      return { ...status, base: rules.b.base.name, plan, comparison };
    }
    case "report": {
      arity(1, 2);
      const { catalog, ...status } = loadCatalog(second ?? bundled);
      const legacy = (name: string) =>
        readJson(readFileSync(join("data", name), "utf8"), name);
      const bases = z.array(z.string()).parse(legacy("bases.json"));
      const stats = z
        .array(z.object({ id: z.string(), text: z.string() }))
        .parse(legacy("trade-stats.json"));
      const audit = report(catalog, bases, stats);
      writeFileSync(
        first,
        JSON.stringify({ ...status, ...audit }, null, 2) + "\n",
        { flag: "wx" },
      );
      return {
        ...status,
        file: first,
        ...audit.summary,
        ambiguousBases: audit.legacy.ambiguousBases,
        ambiguousMods: audit.legacy.ambiguousMods,
      };
    }
    default:
      throw Error(usage);
  }
}

try {
  const [command, ...args] = process.argv.slice(2);
  console.log(JSON.stringify(await main(command, ...args), null, 2));
} catch (error) {
  console.error(
    error instanceof z.ZodError
      ? JSON.stringify(error.issues.slice(0, 5), null, 2)
      : error,
  );
  process.exitCode = 1;
}
