import type { AgentFactory } from "../agents/factory.js";
import type { ProviderId } from "../agents/providers.js";
import type { ProjectIndex } from "./indexer.js";
import { keywordSelect, librarianPrompt, parseLibrarian, type Selection } from "./selection.js";

export interface LibrarianOptions {
  question: string;
  index: ProjectIndex;
  budgetKb: number;
  mode: "librarian" | "keyword";
  /** Let the librarian pick images and PDFs too (up to this many). */
  assets?: { maxFiles: number };
  /** The moderator's provider and model: it does not debate, so it can choose for everyone. */
  provider: ProviderId;
  model?: string;
  createAgent: AgentFactory;
  timeoutMs?: number;
}

/** A selection plus, when the librarian could not answer, why keyword search was used instead. */
export interface SelectionResult {
  selection: Selection;
  fallbackReason?: string;
}

/**
 * Picks the pack items. The librarian runs in the project folder with read-only tools;
 * if it fails or returns nothing usable, keyword search over the documentation takes over.
 */
export async function selectContext(o: LibrarianOptions): Promise<SelectionResult> {
  if (o.mode === "keyword") return { selection: await keywordSelect(o.question, o.index, o.budgetKb) };
  let reason: string;
  const agent = await o.createAgent({ name: "librarian", provider: o.provider, model: o.model, transport: "acp", workdir: o.index.root }).catch((e: Error) => e);
  if (agent instanceof Error) {
    reason = agent.message;
  } else {
    try {
      await agent.start();
      const res = await agent.send(librarianPrompt(o.question, o.index, o.budgetKb, o.assets), { timeoutMs: o.timeoutMs ?? 10 * 60_000 });
      const parsed = parseLibrarian(res.text, o.index);
      if (parsed && parsed.items.length) return { selection: parsed };
      reason = parsed ? "the librarian chose no files from the project" : "the librarian's answer had no JSON block";
    } catch (e) {
      reason = (e as Error).message;
    } finally {
      await agent.close().catch(() => {});
    }
  }
  return { selection: await keywordSelect(o.question, o.index, o.budgetKb), fallbackReason: reason };
}
