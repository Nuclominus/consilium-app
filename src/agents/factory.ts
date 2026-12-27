import { AcpAgent } from "./acp-agent.js";
import { ApiAgent, createDriver } from "./api-agent.js";
import { connections, KEY_ENV } from "./connections.js";
import type { ConsiliumAgent } from "./agent.js";
import { HeadlessAgent } from "./headless-agent.js";
import { environmentReady } from "../process/environment.js";
import { PROVIDERS, type ProviderId } from "./providers.js";

export interface AgentRequest {
  name: string;
  provider: ProviderId;
  model?: string;
  transport: "acp" | "headless";
  workdir: string;
  /** A Deep Research session that may spawn read-only research subagents (providers with `researchSubagents`). */
  subagents?: boolean;
  /** Standing instructions (the participant's role), kept as a system prompt by agents that support it. */
  instructions?: string;
  /** An ACP session from an interrupted run to continue, when the agent can resume it. */
  resumeSessionId?: string;
}

export type AgentFactory = (req: AgentRequest) => Promise<ConsiliumAgent>;

/**
 * Real agents. A provider switched to its API key runs through the API whatever the panel's
 * transport; otherwise ACP by default, headless `-p` when asked.
 */
export const createAgent: AgentFactory = async (req) => {
  await environmentReady();
  const spec = PROVIDERS[req.provider];
  if ((await connections.mode(req.provider)) === "api") {
    const found = await connections.key(req.provider);
    if (!found) throw new Error(`${spec.label}: connected by API key, but no key is saved (or set in ${KEY_ENV[req.provider].join(" / ")})`);
    return new ApiAgent(req.name, createDriver(req.provider, found.key, req.model), req.workdir);
  }
  if (req.transport === "headless") return new HeadlessAgent(req.name, spec, req.workdir, req.model);
  const atLaunch = spec.acpModelAtLaunch === true;
  const launch = await spec.resolveAcp(atLaunch ? req.model : undefined);
  const sessionMeta = atLaunch && spec.acpSessionMetaFor ? spec.acpSessionMetaFor(req.model, { subagents: req.subagents }) : spec.acpSessionMeta;
  return new AcpAgent({ name: req.name, workdir: req.workdir, launch, sessionMeta, requiredModeId: spec.acpRequiredMode, model: req.model, modelSetAtLaunch: atLaunch, systemPrompt: req.instructions, pdfBlocks: spec.acpPdfBlocks === true, ...(req.resumeSessionId ? { resumeSessionId: req.resumeSessionId } : {}) });
};
