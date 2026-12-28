#!/usr/bin/env node
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { createInterface } from "node:readline/promises";
import { Command, Option } from "commander";
import { createAgent } from "../agents/factory.js";
import { sessionsFolderWarning } from "../agents/isolation.js";
import { PROVIDERS, type ProviderId } from "../agents/providers.js";
import { API_DEFAULT_MODELS } from "../agents/api-agent.js";
import { connections, KEY_ENV } from "../agents/connections.js";
import { readSettings, verifyKey } from "../setup/setup.js";
import os from "node:os";
import { ConfigError, listPresets, loadPanel, USER_DIR } from "../config/load.js";
import { runDoctor } from "../doctor/doctor.js";
import { prepareContext, previewDraft } from "../project/context.js";
import { kb } from "../project/indexer.js";
import { StopControl } from "../orchestrator/orchestrator.js";
import { LEDGER, prepareSession, runSession, type SessionRequest } from "../session/run.js";
import { summarizeLedger } from "../usage/ledger.js";
import { appVersion } from "../version.js";
import { createProgressPrinter } from "./progress.js";

const collect = (v: string, prev: string[]) => [...prev, v];

const program = new Command();

program.name("consilium").description("Рольовий консіліум агентів на підписках").version(appVersion());

program
  .command("doctor")
  .description("Перевірити CLI агентів, вхід і роботу через ACP")
  .addOption(
    new Option("--only <providers>", "лише ці провайдери, через кому")
      .default("claude,gemini,gpt")
      .argParser((v: string) => v.split(",").map((s) => s.trim()).filter(Boolean)),
  )
  .option("--live", "зробити мінімальні реальні виклики (витрачає ліміти підписки)", false)
  .option("--probe", "з --live: перевірити читання файлу, заборону запису і веб-доступ через ACP", false)
  .option("--timeout <seconds>", "таймаут одного виклику", (v: string) => Number(v) * 1000, 180_000)
  .option("--report <dir>", "куди зберегти JSON-звіт", "sessions")
  .option("-o, --out <dir>", "тека сесій, яку перевірити на чужі інструкції", "sessions")
  .action(async (o: { only: string[] | string; live: boolean; probe: boolean; timeout: number; report: string; out: string }) => {
    const only = Array.isArray(o.only) ? o.only : o.only.split(",");
    const unknown = only.filter((p) => !(p in PROVIDERS));
    if (unknown.length) {
      console.error(`Невідомі провайдери: ${unknown.join(", ")}. Доступні: ${Object.keys(PROVIDERS).join(", ")}`);
      process.exitCode = 2;
      return;
    }
    const reports = await runDoctor({
      providers: only as ProviderId[],
      live: o.live,
      probe: o.probe,
      timeoutMs: o.timeout,
      log: (l) => console.log(l),
      sessionsDir: path.resolve(o.out),
    });
    await mkdir(o.report, { recursive: true });
    const file = path.join(o.report, `doctor-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
    await writeFile(file, JSON.stringify(reports, null, 2));
    console.log(`\nЗвіт: ${file}`);
    if (reports.some((r) => r.checks.some((c) => c.status === "fail"))) process.exitCode = 1;
  });

program
  .command("ask")
  .description("Поставити питання консиліуму")
  .argument("<question>", "питання (або @файл.md, щоб прочитати його з файлу)")
  .option("-p, --panel <name|file.yaml>", "панель: пресет або шлях до YAML", "expert")
  .option("-s, --scenario <name>", "сценарій (перекриває панель): standard, debate, devils-advocate, expert-panel")
  .option("-f, --files <path>", "файл або папка з матеріалами (можна кілька разів)", collect, [] as string[])
  .option("-u, --url <url>", "сторінка з матеріалами (можна кілька разів)", collect, [] as string[])
  .option("-r, --rounds <n>", "кількість раундів критики (перекриває панель)", (v: string) => Number(v))
  .option("-l, --language <lang>", "мова дискусії (за замовчуванням як у питанні)")
  .option("-t, --transport <acp|headless>", "транспорт для всіх агентів (перекриває панель)")
  .option("-i, --interactive", "пауза між раундами для ваших уточнень", false)
  .option("-d, --depth <fast|standard|deep>", "глибина: швидко, стандарт або глибоко (перекриває панель)")
  .option("--research <ids>", "Deep Research перед раундом 1: id учасників через кому або all")
  .option("--named", "показувати учасникам у критиці, яка модель що написала (за замовчуванням анонімно)")
  .option("-o, --out <dir>", "куди зберігати сесії (типово тека сесій додатка, щоб звіт було видно в ньому)")
  .option("--project <dir>", "наявний проєкт: зібрати з нього спільний пакет контексту")
  .option("--selection <librarian|keyword>", "хто відбирає пакет: модератор-бібліотекар або пошук за словами", "librarian")
  .option("--budget <kb>", "розмір пакета, KB", (v: string) => Number(v), 160)
  .option("--agent-notes", "додати CLAUDE.md, AGENTS.md тощо окремим розділом", false)
  .option("-y, --yes", "не питати підтвердження пакета", false)
  .action(async (questionArg: string, o: { panel: string; scenario?: string; files: string[]; url: string[]; rounds?: number; language?: string; transport?: string; interactive: boolean; depth?: string; research?: string; named?: boolean; out?: string; project?: string; selection: string; budget: number; agentNotes: boolean; yes: boolean }) => {
    try {
      const out = o.out ?? (await appSessionsDir());
      const question = questionArg.startsWith("@") ? await readFile(questionArg.slice(1), "utf8") : questionArg;
      let project: SessionRequest["project"];
      if (o.project) {
        const { panel } = await loadPanel(o.panel);
        console.log(o.selection === "keyword" ? "Шукаю потрібне в документації проєкту…" : `Бібліотекар (${PROVIDERS[panel.moderator.provider].label}) відбирає контекст із проєкту…`);
        const draft = await prepareContext(
          { path: path.resolve(o.project), selection: o.selection === "keyword" ? "keyword" : "librarian", budgetKb: o.budget, agentNotes: o.agentNotes },
          question,
          { provider: panel.moderator.provider, model: panel.moderator.model, createAgent },
        );
        const p = await previewDraft(draft);
        const total = p.items.reduce((a, i) => a + i.bytes, 0);
        console.log(`\nПакет контексту: ${p.project.name}${p.project.commit ? ` @ ${p.project.commit.slice(0, 10)}${p.project.dirty ? " + незакомічені зміни" : ""}` : ""}, ${kb(total)} з ${p.budgetKb} KB`);
        if (p.fallbackReason) console.warn(`Бібліотекар не впорався (${p.fallbackReason}), відібрав пошуком за словами.`);
        if (p.summary) console.log(p.summary);
        for (const i of p.items) console.log(`  + ${i.path}${i.lines ? `:${i.lines.from}-${i.lines.to}` : ""}  ${kb(i.bytes)}  ${i.reason}`);
        for (const n of p.notIncluded) console.log(`  - ${n.path}  ${n.reason}`);
        if (o.agentNotes && p.agentNotes.files.length) console.log(`  Нотатки агентів: ${p.agentNotes.files.map((f) => f.path).join(", ")}`);
        if (!o.yes) {
          const rl = createInterface({ input: process.stdin, output: process.stdout });
          const a = (await rl.question("Почати консиліум з цим пакетом? [Y/n] ")).trim().toLowerCase();
          rl.close();
          if (a && !["y", "yes", "т", "так"].includes(a)) {
            console.log("Скасовано.");
            return;
          }
        }
        project = { index: draft.index, selection: draft.selection, budgetKb: draft.budgetKb, agentNotes: draft.agentNotes };
      }
      const session = await prepareSession(
        {
          question,
          panel: o.panel,
          scenario: o.scenario,
          files: o.files,
          urls: o.url,
          rounds: o.rounds,
          language: o.language,
          depth: o.depth === "fast" || o.depth === "standard" || o.depth === "deep" ? o.depth : undefined,
          anonymous: o.named ? false : undefined,
          research: o.research ? o.research.split(",").map((x) => x.trim()).filter(Boolean) : undefined,
          transport: o.transport === "acp" || o.transport === "headless" ? o.transport : undefined,
          project,
        },
        out,
      );
      console.log(`Сесія: ${session.dir}`);
      const isolation = await sessionsFolderWarning(out);
      if (isolation) console.warn(`Увага, паритет порушено: ${isolation}`);
      for (const pack of session.packs) console.log(`Пакет контексту: ${pack.entries.length} фрагментів, sha256 ${pack.sha256.slice(0, 12)}`);
      if (!session.packs.length && session.materials.length) console.log(`Матеріали: ${session.materials.length} файл(ів)`);

      const rl = o.interactive ? createInterface({ input: process.stdin, output: process.stdout }) : null;
      // First Ctrl+C: stop the discussion and write the report; second: stop everything.
      const stop = new StopControl();
      const onSigint = () => {
        if (stop.requested === "none") {
          console.log("\nЗупиняю дискусію, модератор підсумує наявні відповіді. Ще раз Ctrl+C, щоб скасувати й звіт.");
          stop.summarize();
        } else stop.cancel();
      };
      process.on("SIGINT", onSigint);
      const { result, report, transcript } = await runSession(session, {
        createAgent,
        stop,
        onProgress: createProgressPrinter(),
        askUser: rl
          ? async (round) => {
              const a = (await rl.question(`\nПеред раундом критики ${round}: ваше уточнення (Enter, щоб пропустити): `)).trim();
              return a || undefined;
            }
          : undefined,
      }).finally(() => {
        rl?.close();
        process.off("SIGINT", onSigint);
      });
      console.log(`\nЗвіт: ${report}\nТранскрипт: ${transcript}`);
      if (!result.report) process.exitCode = 1;
    } catch (err) {
      console.error(err instanceof ConfigError ? `Помилка конфігу:\n${err.message}` : `Помилка: ${err instanceof Error ? err.message : String(err)}`);
      process.exitCode = 1;
    }
  });

const devTools = process.env.CONSILIUM_DEV_TOOLS === "1";

if (devTools) {
  program
    .command("eval-blind")
    .description("Сліпе порівняння звітів двох версій промптів зі спільним першим раундом")
    .argument("<step>", "openings, run, judge, export або summary")
    .requiredOption("--dir <dir>", "тека порівняння")
    .option("--set <file>", "YAML із відкритими питаннями (крок openings)")
    .option("--panel <name>", "панель (крок openings)", "expert")
    .option("--as <name>", "назва версії, яку запускає ця копія коду (крок run)")
    .option("--versions <a,b>", "дві версії для порівняння")
    .option("--only <ids>", "лише ці питання, через кому (кроки openings, run, judge і export)")
    .option("-y, --yes", "дозволити крок, який витрачає ліміти", false)
    .action(async (step: string, o: { dir: string; set?: string; panel: string; as?: string; versions?: string; only?: string; yes: boolean }) => {
      try {
        await (await import("./blind.js")).blindCommand(step, o);
      } catch (err) {
        console.error(`Помилка: ${err instanceof Error ? err.message : String(err)}`);
        process.exitCode = 1;
      }
    });
  program
    .command("eval")
    .description("Оцінка: набір питань із відомими відповідями через панелі й окремих агентів")
    .argument("[set]", "набір питань: basic-uk, basic-en або власний з evals/*.yaml", "basic-uk")
    .option("-p, --panels <names>", "панелі через кому")
    .option("-a, --agents <names>", "агенти без консиліуму через кому, за потреби з моделлю: claude:sonnet,gpt")
    .option("--resume <id>", "продовжити призупинений прогін")
    .option("-d, --depth <depth>", "глибина: fast, standard або deep", "fast")
    .option("-o, --out <dir>", "тека сесій (типово тека додатка)")
    .option("-y, --yes", "не питати підтвердження", false)
    .option("--demo", "демо-агенти замість справжніх (без витрати лімітів)", false)
    .action(async (set: string, o: { panels?: string; agents?: string; resume?: string; depth?: string; out?: string; yes: boolean; demo: boolean }) => {
      try {
        await (await import("./eval.js")).evalCommand(set, { ...o, out: path.resolve(o.out ?? (await appSessionsDir())) });
      } catch (err) {
        console.error(`Помилка: ${err instanceof Error ? err.message : String(err)}`);
        process.exitCode = 1;
      }
    });
}

program
  .command("connect <provider>")
  .description("Підключити агента через підписку (CLI) або API-ключ")
  .option("--api", "працювати напряму через API з ключем (оплата за токени)", false)
  .option("--subscription", "працювати через CLI і підписку (типово)", false)
  .option("--key-stdin", "прочитати API-ключ зі stdin і зберегти його", false)
  .option("--remove-key", "видалити збережений API-ключ", false)
  .action(async (provider: string, o: { api: boolean; subscription: boolean; keyStdin: boolean; removeKey: boolean }) => {
    if (!(provider in PROVIDERS)) {
      console.error(`Невідомий провайдер: ${provider}. Доступні: ${Object.keys(PROVIDERS).join(", ")}`);
      process.exitCode = 2;
      return;
    }
    const id = provider as ProviderId;
    if (o.keyStdin) {
      const chunks: Buffer[] = [];
      for await (const c of process.stdin) chunks.push(c as Buffer);
      const key = Buffer.concat(chunks).toString("utf8").trim();
      const check = await verifyKey(id, connections, key);
      if (check.rejected) {
        console.error(`Ключ не прийнято: ${check.error}`);
        process.exitCode = 1;
        return;
      }
      if (!check.ok) console.error(`Увага: ${check.error}. Ключ збережено без перевірки.`);
      await connections.saveKey(id, key);
    }
    if (o.removeKey) await connections.removeKey(id);
    if (o.api || o.subscription) await connections.setMode(id, o.api ? "api" : "subscription");
    const st = await connections.status(id);
    const key = st.keySource ? `ключ ••••${st.keyTail} (${st.keySource === "env" ? KEY_ENV[id].join(" / ") : st.keySource === "keychain" ? `Keychain, ${KEY_ENV[id].join(" / ")}` : "збережено"})` : `ключа немає (збережіть через --key-stdin, додайте в Keychain з іменем ${KEY_ENV[id][0]} або задайте змінну)`;
    console.log(`${PROVIDERS[id].label}: ${st.mode === "api" ? `API, модель за замовчуванням ${API_DEFAULT_MODELS[id]}, ${key}` : "підписка через CLI"}`);
  });

program
  .command("serve")
  .description("Локальний вебінтерфейс консиліуму")
  .option("--port <n>", "порт (0: випадковий вільний); або CONSILIUM_PORT", (v: string) => Number(v), Number(process.env.CONSILIUM_PORT ?? 4317))
  .option("--host <host>", "адреса: лише 127.0.0.1 або localhost", "127.0.0.1")
  .option("-o, --out <dir>", "тека сесій (з --headless типово тека додатка)")
  .option("--demo", "демо-агенти замість справжніх (без витрати лімітів)", false)
  .option("--no-token", "без токена доступу (лише для розробки)")
  .option("--open", "відкрити вебінтерфейс у браузері", false)
  .option("--headless", "фоновий сервер для ШІ-агентів (consilium mcp): тека сесій додатка, випадковий порт, сам завершується після простою", false)
  .option("--idle-exit <minutes>", "завершитися, коли стільки хвилин немає ні консиліумів, ні запитів (з --headless типово 10)", (v: string) => Number(v))
  .action(async (o: { port: number; host: string; out?: string; demo: boolean; token: boolean; open: boolean; headless: boolean; idleExit?: number }) => {
    if (o.headless) o.port = 0;
    const out = o.out ?? (o.headless ? await appSessionsDir(true) : "sessions");
    if (!["127.0.0.1", "localhost", "::1"].includes(o.host)) {
      console.error("Сервер слухає лише локальну адресу: 127.0.0.1, localhost або ::1.");
      process.exitCode = 2;
      return;
    }
    const { createConsiliumServer, defaultWebDir } = await import("../server/server.js");
    const factory = o.demo ? (await import("../agents/demo-agent.js")).demoFactory() : createAgent;
    // A fresh token per run (or CONSILIUM_TOKEN from a desktop shell) keeps other local users and apps out.
    const token = o.token ? (process.env.CONSILIUM_TOKEN ?? randomBytes(18).toString("base64url")) : undefined;
    const listModels = o.demo ? (await import("../agents/demo-agent.js")).demoModels : undefined;
    // Outside agents reach this server through `consilium mcp`, with their own token from agent-api.json.
    const { writeAgentApi, removeAgentApi } = await import("../mcp/discovery.js");
    const agentToken = randomBytes(24).toString("base64url");
    const { server, sessions, evals, series, planned } = createConsiliumServer({ sessionsDir: path.resolve(out), createAgent: factory, ledger: o.demo ? null : undefined, token, liveLimits: !o.demo, listModels, agentToken, devTools });
    if (!o.headless) {
      series.start();
      planned?.start();
    }
    // Headless: leave once nothing runs and nobody asked for a while (the MCP bridge starts it again).
    const idleMs = (o.idleExit ?? (o.headless ? 10 : 0)) * 60_000;
    if (idleMs > 0) {
      let last = Date.now();
      server.on("request", () => (last = Date.now()));
      setInterval(() => {
        void sessions.list().then((all) => {
          if (evals.activeId || sessions.asking() || all.some((x) => !x.elsewhere && ["preparing", "review", "running"].includes(x.status))) last = Date.now();
          else if (Date.now() - last > idleMs) forget();
        });
      }, Math.min(30_000, idleMs)).unref();
    }
    const forget = () => {
      void removeAgentApi().finally(() => process.exit(0));
    };
    process.once("SIGINT", forget);
    process.once("SIGTERM", forget);
    // A busy default port (another Consilium still running) should not stop the start: take any free one.
    server.once("error", (err: NodeJS.ErrnoException) => {
      if (err.code !== "EADDRINUSE" || o.port === 0) throw err;
      console.log(`Порт ${o.port} зайнятий, беру вільний.`);
      server.listen(0, o.host);
    });
    server.on("listening", () => {
      const shown = o.host === "::1" ? "[::1]" : o.host;
      const port = (server.address() as { port: number }).port;
      const url = `http://${shown}:${port}/${token ? `?token=${token}` : ""}`;
      void writeAgentApi({ origin: `http://${shown}:${port}`, token: agentToken, pid: process.pid, kind: o.headless ? "headless" : "serve" });
      // The headless server's output goes to a log file: never put the access token there.
      console.log(`Консиліум: ${o.headless ? `http://${shown}:${port}/ (фоновий режим для агентів)` : url}${o.demo ? "  (демо-агенти)" : ""}`);
      console.log(`Сесії: ${path.resolve(out)}`);
      void sessionsFolderWarning(out).then((w) => w && console.warn(`Увага, паритет порушено: ${w}`));
      console.log("Зупинити: Ctrl+C");
      if (!existsSync(path.join(defaultWebDir(), "index.html"))) console.log("Вебінтерфейс ще не зібраний: npm run build:web");
      if (o.open) openInBrowser(url);
    });
    server.listen(o.port, o.host);
  });

program
  .command("mcp")
  .description("MCP-сервер (stdio): дає ШІ-агентам запускати консиліум у застосунку й отримувати звіт")
  .option("--demo", "демо-агенти замість справжніх (без витрати лімітів)", false)
  .action(async (o: { demo: boolean }) => {
    const { runBridge } = await import("../mcp/bridge.js");
    await runBridge({ demo: o.demo });
  });

program
  .command("panels")
  .description("Показати доступні панелі, ролі й сценарії")
  .action(async () => {
    console.log(`Панелі: ${(await listPresets("panels")).join(", ")}`);
    console.log(`Ролі: ${(await listPresets("roles")).join(", ")}`);
    console.log(`Сценарії: ${(await listPresets("scenarios")).join(", ")}`);
    console.log(`Власні пресети: ${USER_DIR}/{panels,roles,scenarios}/*.yaml`);
  });

program
  .command("usage")
  .description("Використання підписок консиліумом за місяць")
  .option("-m, --month <YYYY-MM>", "місяць", new Date().toISOString().slice(0, 7))
  .action(async (o: { month: string }) => {
    const rows = await summarizeLedger(LEDGER, o.month);
    if (!rows.length) return console.log(`За ${o.month} сесій немає.`);
    for (const r of rows) console.log(`${r.provider}: сесій ${r.sessions}, ходів ${r.turns} (невдалих ${r.failedTurns}), ~${r.minutes} хв`);
    console.log("Точний залишок лімітів видно лише в налаштуваннях акаунтів провайдерів.");
  });

/** The folder the desktop app keeps sessions in, so a CLI run shows up there too. */
async function appSessionsDir(create = false): Promise<string> {
  if (process.env.CONSILIUM_SESSIONS) return process.env.CONSILIUM_SESSIONS;
  const chosen = (await readSettings()).sessionsDir;
  if (chosen) return chosen;
  const documents = path.join(os.homedir(), "Documents", "Consilium");
  if (create) await mkdir(documents, { recursive: true });
  return existsSync(documents) ? documents : "sessions";
}

// Always node-style argv: run by the app's Electron in Node mode (the MCP bridge's background server),
// commander would otherwise take the script path for the first argument.
await program.parseAsync(process.argv, { from: "node" });

function openInBrowser(url: string): void {
  const [cmd, args] =
    process.platform === "darwin" ? ["open", [url]] : process.platform === "win32" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try {
    spawn(cmd, args, { stdio: "ignore", detached: true }).on("error", () => console.log("Не вдалося відкрити браузер, відкрийте адресу вище вручну.")).unref();
  } catch {
    console.log("Не вдалося відкрити браузер, відкрийте адресу вище вручну.");
  }
}
