import { createInterface } from "node:readline/promises";
import { setTimeout as sleep } from "node:timers/promises";
import { demoFactory } from "../agents/demo-agent.js";
import { createAgent } from "../agents/factory.js";
import { DepthSchema } from "../config/schema.js";
import type { EvalView } from "../eval/runner.js";
import { ColumnChoiceSchema, type ColumnChoice } from "../eval/types.js";
import { createConsiliumServer } from "../server/server.js";

const names = (list?: string) => (list ?? "").split(",").map((x) => x.trim()).filter(Boolean);

function choices(panels?: string, agents?: string): ColumnChoice[] {
  return [
    ...names(panels).map((panel) => ({ panel })),
    ...names(agents).map((a) => {
      const [agent, ...model] = a.split(":");
      const parsed = ColumnChoiceSchema.safeParse({ agent, ...(model.length ? { model: model.join(":") } : {}) });
      if (!parsed.success) throw new Error(`невідомий агент '${a}'; доступні: claude, gemini, gpt`);
      return parsed.data;
    }),
  ];
}

const duration = (ms: number) => {
  const min = Math.max(1, Math.round(ms / 60_000));
  return min < 60 ? `${min} хв` : `${Math.floor(min / 60)} год ${min % 60} хв`;
};

export async function evalCommand(set: string, o: { panels?: string; agents?: string; resume?: string; depth?: string; out: string; yes: boolean; demo: boolean }): Promise<void> {
  // The server object wires sessions, limits and the ledger together; it never listens here.
  const { evals } = createConsiliumServer({ sessionsDir: o.out, createAgent: o.demo ? demoFactory(300) : createAgent, liveLimits: !o.demo, ...(o.demo ? { ledger: null } : {}) });
  let run: EvalView;
  if (o.resume) run = await evals.resume(o.resume);
  else {
    const columns = choices(o.panels, o.agents);
    const depth = DepthSchema.parse(o.depth ?? "fast");
    if (!columns.length) throw new Error("вкажіть --panels і/або --agents, наприклад --panels expert --agents claude,gpt");
    const f = await evals.forecast(set, columns);
    console.log(`Запусків: ${f.runs}, приблизно ${duration(f.ms)}${f.basedOn ? "" : " (минулих консиліумів немає, оцінка груба)"}`);
    for (const l of f.limits) console.log(`  5-годинний ліміт ${l.provider}: ${l.percent === null ? "немає даних" : `≈${l.percent}%`}`);
    if (!o.yes) {
      const rl = createInterface({ input: process.stdin, output: process.stdout });
      const a = (await rl.question("Почати оцінку? [y/N] ")).trim().toLowerCase();
      rl.close();
      if (!["y", "yes", "т", "так"].includes(a)) return console.log("Скасовано.");
    }
    run = await evals.start(set, columns, depth);
  }
  const id = run.id;
  console.log(`Прогін ${id}. Ctrl+C: пауза після поточної відповіді.`);
  const onSigint = () => {
    if (evals.activeId !== id) return;
    if (run.status === "pausing") process.exit(130);
    run = evals.pause(id);
    console.log("\nЗавершую поточну відповідь і стаю на паузу. Ще раз Ctrl+C, щоб вийти одразу.");
  };
  process.on("SIGINT", onSigint);
  const shown = new Set(run.cells.filter((c) => c.status !== "pending" && c.status !== "running").map((c) => `${c.question} ${c.column}`));
  const print = (r: EvalView) => {
    for (const c of r.cells) {
      const key = `${c.question} ${c.column}`;
      if (c.status === "pending" || c.status === "running" || shown.has(key)) continue;
      shown.add(key);
      const mark = c.status === "correct" ? "✓" : c.status === "wrong" ? "✕" : "!";
      console.log(`${mark} ${shown.size}/${r.cells.length} ${c.question} · ${r.columns.find((x) => x.id === c.column)!.name}${c.error ? `: ${c.error}` : ""}`);
    }
  };
  while (evals.activeId === id) {
    await Promise.race([evals.settled(), sleep(500)]);
    print((await evals.get(id))!);
  }
  process.off("SIGINT", onSigint);
  const end = (await evals.get(id))!;
  print(end);
  console.log(end.status === "done" ? "\nОцінку завершено." : `\nПауза${end.pauseReason === "limit" ? " (закінчився ліміт підписки)" : end.pauseReason === "errors" ? " (кілька помилок поспіль)" : ""}. Продовжити: consilium eval --resume ${id}`);
  for (const s of end.scores) console.log(`  ${end.columns.find((c) => c.id === s.column)!.name}: ${s.accuracy === null ? "–" : `${s.accuracy}% (${s.correct}/${s.graded})`}${s.failed ? `, без результату ${s.failed}` : ""}`);
  console.log(`Результати: ${o.out}/evals/${id}/`);
  if (end.status !== "done") process.exitCode = 1;
}
