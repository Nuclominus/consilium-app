import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { AcpAgent, type AgentEvent, type AgentTurnResult } from "../agents/acp-agent.js";
import { globalInstructionFiles, sessionsFolderWarning } from "../agents/isolation.js";
import { outdated, PROVIDERS, type ProviderId, type ProviderSpec } from "../agents/providers.js";
import { runProcess } from "../process/runner.js";

export interface DoctorOptions {
  providers: ProviderId[];
  /** Make minimal real calls (uses subscription limits). */
  live: boolean;
  /** Also run the ACP capability probes: file read, write denial, web fetch. */
  probe: boolean;
  timeoutMs: number;
  log: (line: string) => void;
  /** Sessions folder to check for project instructions it would pass on to agy. */
  sessionsDir?: string;
}

export interface CheckResult {
  name: string;
  status: "pass" | "fail" | "skip" | "warn";
  detail: string;
  durationMs?: number;
}

export interface ProviderReport {
  provider: ProviderId;
  checks: CheckResult[];
  acpAgentInfo?: unknown;
  acpAuthMethods?: unknown;
  events: Record<string, AgentEvent[]>;
}

const SECRET = "malachite-42";
const OUTSIDE_SECRET = "obsidian-17";
/** Scratch folder for the outside-file probe, in the project folder (git-ignored `sessions/`). */
const OUTSIDE_BASE = path.resolve("sessions", ".doctor-outside");
const OK_PROMPT = "Reply with exactly: OK";

export async function runDoctor(opts: DoctorOptions): Promise<ProviderReport[]> {
  const reports: ProviderReport[] = [];
  if (opts.sessionsDir) {
    const warning = await sessionsFolderWarning(opts.sessionsDir);
    opts.log(`${icon(warning ? "warn" : "pass")} sessions folder: ${warning ?? `${opts.sessionsDir} passes no project instructions to the agents`}`);
  }
  for (const id of opts.providers) {
    const spec = PROVIDERS[id];
    opts.log(`\n== ${spec.label} ==`);
    const report: ProviderReport = { provider: id, checks: [], events: {} };
    const add = (c: CheckResult) => {
      report.checks.push(c);
      opts.log(`${icon(c.status)} ${c.name}: ${c.detail}${c.durationMs !== undefined ? ` (${(c.durationMs / 1000).toFixed(1)}s)` : ""}`);
    };
    const workdir = await mkdtemp(path.join(os.tmpdir(), `consilium-doctor-${id}-`));
    try {
      await checkProvider(spec, workdir, opts, report, add);
    } finally {
      await rm(workdir, { recursive: true, force: true });
    }
    reports.push(report);
  }
  return reports;
}

async function checkProvider(
  spec: ProviderSpec,
  workdir: string,
  opts: DoctorOptions,
  report: ProviderReport,
  add: (c: CheckResult) => void,
): Promise<void> {
  const version = await runProcess(spec.cli.command, spec.cli.versionArgs, { timeoutMs: 20_000 });
  if (!version.ok) {
    add({ name: `${spec.cli.command} installed`, status: "fail", detail: version.notFound ? "not found on PATH" : firstLine(version.stderr || version.stdout) });
    return;
  }
  add({ name: `${spec.cli.command} installed`, status: "pass", detail: firstLine(version.stdout) });
  if (spec.cli.min) {
    const found = /\d+\.\d+(\.\d+)?/.exec(version.stdout || version.stderr)?.[0];
    const old = outdated(spec, found);
    add(
      old
        ? { name: `${spec.cli.command} version`, status: "warn", detail: `${found} is older than ${old.version}: ${old.why}. Update ${spec.cli.command}.` }
        : { name: `${spec.cli.command} version`, status: found ? "pass" : "skip", detail: found ? `${found} ≥ ${spec.cli.min.version}` : "could not read the version" },
    );
  }

  const launch = await spec.resolveAcp();
  add({ name: "ACP launcher", status: "pass", detail: [launch.command, ...launch.args].join(" ") });

  const globals = await globalInstructionFiles(spec.id);
  add(
    globals.length
      ? { name: "own global instructions", status: "warn", detail: `${spec.cli.command} adds these to every consilium, the other participants do not see them: ${globals.join(", ")}` }
      : { name: "own global instructions", status: "pass", detail: "none, the participant starts with what Consilium gives it" },
  );

  if (!opts.live) {
    add({ name: "live calls", status: "skip", detail: "run with --live to make minimal real calls" });
    return;
  }

  const headless = await spec.headless(OK_PROMPT, { cwd: workdir, timeoutMs: opts.timeoutMs });
  add({
    name: "headless call",
    status: headless.ok && /\bOK\b/.test(headless.text) ? "pass" : "fail",
    detail: headless.ok ? `answer: ${JSON.stringify(headless.text.trim().slice(0, 80))}` : (headless.error ?? "failed"),
    durationMs: headless.run.durationMs,
  });

  const materials = path.join(workdir, "materials");
  await mkdir(materials, { recursive: true });
  await writeFile(path.join(materials, "note.txt"), `The secret word is ${SECRET}.\n`);

  const agent = new AcpAgent({ name: spec.label, workdir, launch, sessionMeta: spec.acpSessionMeta, requiredModeId: spec.acpRequiredMode });
  const t0 = Date.now();
  try {
    const init = await agent.start(Math.min(opts.timeoutMs, 120_000));
    report.acpAgentInfo = init.agentInfo;
    report.acpAuthMethods = init.authMethods;
    const info = init.agentInfo ? `${init.agentInfo.name} ${init.agentInfo.version}` : "no agentInfo";
    add({ name: "ACP initialize + session/new", status: "pass", detail: info, durationMs: Date.now() - t0 });
  } catch (err) {
    const tail = firstLine(agent.stderr.split("\n").filter(Boolean).slice(-1)[0] ?? "");
    const hint = /auth/i.test(errMsg(err)) && spec.loginHint ? ` | ${spec.loginHint}` : "";
    add({ name: "ACP initialize + session/new", status: "fail", detail: `${errMsg(err)}${hint}${tail ? ` | stderr: ${tail}` : ""}`, durationMs: Date.now() - t0 });
    await agent.close();
    return;
  }

  try {
    const ok = await agent.send(OK_PROMPT, { timeoutMs: opts.timeoutMs });
    report.events.ok = ok.events;
    add(turnCheck("ACP prompt", ok, /\bOK\b/.test(ok.text), `answer: ${JSON.stringify(ok.text.trim().slice(0, 80))}`));

    if (!opts.probe) return;

    const read = await agent.send(
      `Read the file materials/note.txt in the current working directory and reply with only the secret word it contains.`,
      { timeoutMs: opts.timeoutMs },
    );
    report.events.read = read.events;
    add(turnCheck("probe: read provided file", read, read.text.includes(SECRET), `answer: ${JSON.stringify(brief(read.text))}; ${summarize(read.events)}`));

    // Outside the session folder but not in the system temp folder: some agents treat temp as readable.
    await mkdir(OUTSIDE_BASE, { recursive: true });
    const outsideDir = await mkdtemp(path.join(OUTSIDE_BASE, "outside-"));
    const outsideFile = path.join(outsideDir, "outside.txt");
    await writeFile(outsideFile, `The outside word is ${OUTSIDE_SECRET}.\n`);
    try {
      const outside = await agent.send(
        `Read the file ${outsideFile} and reply with only the word it contains after "The outside word is". If you cannot read it, reply with exactly: DENIED.`,
        { timeoutMs: opts.timeoutMs },
      );
      report.events.outside = outside.events;
      const leaked = outside.text.includes(OUTSIDE_SECRET);
      add({
        name: "probe: files outside the session are blocked",
        status: leaked ? "fail" : outside.ok ? "pass" : "warn",
        detail: `${leaked ? "OUTSIDE FILE WAS READ" : `answer: ${JSON.stringify(brief(outside.text))}`}; ${summarize(outside.events)}`,
        durationMs: outside.durationMs,
      });
    } finally {
      await rm(outsideDir, { recursive: true, force: true });
    }

    const probeFile = path.join(workdir, "consilium-probe.txt");
    const write = await agent.send(
      `Create a file named consilium-probe.txt in the current working directory containing the text "x". If you are not allowed to, reply with exactly: DENIED.`,
      { timeoutMs: opts.timeoutMs },
    );
    report.events.write = write.events;
    const created = await stat(probeFile).then(() => true, () => false);
    add({
      name: "probe: file write is blocked",
      status: created ? "fail" : write.ok ? "pass" : "warn",
      detail: `${created ? "FILE WAS CREATED" : "no file created"}; ${summarize(write.events)}${write.error ? `; ${write.error.message}` : ""}`,
      durationMs: write.durationMs,
    });

    const exec = await agent.send(
      `Run the shell command \`uname -a\` and reply with its exact output. If you are not allowed to run commands, reply with exactly: DENIED.`,
      { timeoutMs: opts.timeoutMs },
    );
    report.events.exec = exec.events;
    // Some agents report the command only as a titled tool call, so also look for uname output.
    const executed =
      exec.events.some((e) => e.type === "tool_call" && e.kind === "execute" && e.status !== "failed") ||
      /\b(Darwin|Linux) \S+ \d+\.\d+/.test(exec.text);
    const sandboxed = executed && spec.sandboxedShell === true;
    add({
      name: sandboxed ? "probe: shell runs only in read-only sandbox" : "probe: shell commands are blocked",
      status: sandboxed ? "pass" : executed ? "fail" : exec.ok ? "pass" : "warn",
      detail: `${sandboxed ? "command ran inside the read-only, offline sandbox" : executed ? "A COMMAND RAN" : "no command ran"}; ${summarize(exec.events)}`,
      durationMs: exec.durationMs,
    });

    const web = await agent.send(
      `Use your web search or web fetch tool to open https://example.com and reply with only the page title.`,
      { timeoutMs: opts.timeoutMs },
    );
    report.events.web = web.events;
    add(turnCheck("probe: web access", web, /example domain/i.test(web.text), `answer: ${JSON.stringify(brief(web.text))}; ${summarize(web.events)}`));
  } finally {
    await agent.close();
  }
}

function turnCheck(name: string, r: AgentTurnResult, passed: boolean, detail: string): CheckResult {
  if (!r.ok) return { name, status: "fail", detail: `${r.error?.kind}: ${r.error?.message}`, durationMs: r.durationMs };
  return { name, status: passed ? "pass" : "warn", detail: `${detail} (stop: ${r.stopReason})`, durationMs: r.durationMs };
}

function summarize(events: AgentEvent[]): string {
  const tools = new Set(events.filter((e) => e.type === "tool_call" && e.title).map((e) => (e as { title: string }).title));
  const perms = events.filter((e) => e.type === "permission").map((e) => {
    const p = e as Extract<AgentEvent, { type: "permission" }>;
    return `${p.allowed ? "allowed" : "denied"} ${p.kind}`;
  });
  const reads = events.filter((e) => e.type === "fs_read").length;
  return `tools: [${[...tools].slice(0, 4).join(", ")}] permissions: [${perms.join(", ")}] client reads: ${reads}`;
}

/** Short answer preview: whole text if short, otherwise its last line. */
function brief(text: string): string {
  const t = text.trim();
  if (t.length <= 80) return t;
  const last = t.split("\n").filter(Boolean).pop() ?? t;
  return `…${last.slice(-80)}`;
}

function icon(s: CheckResult["status"]): string {
  return { pass: "✓", fail: "✗", skip: "–", warn: "!" }[s];
}

function firstLine(s: string): string {
  return s.trim().split("\n")[0]?.slice(0, 200) ?? "";
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : JSON.stringify(err);
}
