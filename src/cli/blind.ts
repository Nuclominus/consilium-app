import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parse } from "yaml";
import { createAgent } from "../agents/factory.js";
import { loadPanel, loadScenario } from "../config/load.js";
import { blindSummary, collectOpenings, exportPairs, judgeVersions, loadRun, OpenSetSchema, runVersion } from "../eval/blind.js";

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

/** A version is a commit, so uncommitted prompt changes would make the result impossible to repeat. */
function currentCommit(): string {
  const git = (...args: string[]) => execFileSync("git", ["-C", REPO, ...args], { encoding: "utf8" }).trim();
  if (git("status", "--porcelain", "--", "src", "presets")) throw new Error("у src або presets є незбережені зміни: спершу зроби коміт");
  return git("rev-parse", "HEAD");
}

const pair = (list?: string): [string, string] => {
  const v = (list ?? "").split(",").map((x) => x.trim()).filter(Boolean);
  if (v.length !== 2) throw new Error("вкажи дві версії: --versions before,after");
  return [v[0]!, v[1]!];
};

export async function blindCommand(step: string, o: { dir: string; set?: string; panel: string; as?: string; versions?: string; only?: string; yes: boolean }): Promise<void> {
  const dir = path.resolve(o.dir);
  const common = { dir, createAgent, onLog: (line: string) => console.log(line), ...(o.only ? { only: o.only.split(",") } : {}) };
  if (["openings", "run", "judge"].includes(step) && !o.yes) throw new Error("цей крок витрачає ліміти підписок; додай --yes, щоб запустити");
  switch (step) {
    case "openings": {
      if (!o.set) throw new Error("вкажи файл із питаннями: --set <файл.yaml>");
      const set = OpenSetSchema.parse(parse(await readFile(o.set, "utf8")));
      const { panel, roles, scenario } = await loadPanel(o.panel);
      return collectOpenings({ ...common, set, panel: { ...panel, depth: "standard" }, roles, scenario });
    }
    case "run":
      if (!o.as) throw new Error("вкажи назву версії: --as before");
      return runVersion({ ...common, version: o.as, info: { commit: currentCommit() }, scenario: await loadScenario((await loadRun(dir)).panel.scenario) });
    case "judge":
      return judgeVersions({ ...common, versions: pair(o.versions) });
    case "export":
      console.log(`Пари для сліпої оцінки: ${await exportPairs({ dir, versions: pair(o.versions), ...(common.only ? { only: common.only } : {}) })}`);
      return;
    case "summary":
      console.log(JSON.stringify(await blindSummary(dir, pair(o.versions)), null, 2));
      return;
    default:
      throw new Error("кроки: openings, run, judge, export, summary");
  }
}
