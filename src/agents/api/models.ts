import Anthropic from "@anthropic-ai/sdk";
import { GoogleGenAI } from "@google/genai";
import OpenAI from "openai";
import type { ModelChoice } from "../acp-agent.js";
import type { ProviderId } from "../providers.js";

/**
 * Models the key can use, from each vendor's models endpoint (no tokens spent). Doubles as
 * the key check: a rejected key throws with HTTP 401/403.
 */
export async function listApiModels(provider: ProviderId, apiKey: string): Promise<ModelChoice[]> {
  if (provider === "claude") {
    const client = new Anthropic({ apiKey, maxRetries: 1, timeout: 20_000 });
    const out: ModelChoice[] = [];
    for await (const m of client.models.list({ limit: 100 })) out.push({ id: m.id, name: m.display_name });
    return out;
  }
  if (provider === "gemini") {
    const ai = new GoogleGenAI({ apiKey });
    const out: ModelChoice[] = [];
    const pager = await ai.models.list({ config: { pageSize: 200 } });
    for await (const m of pager) {
      const id = (m.name ?? "").replace(/^models\//, "");
      // Chat models only: generateContent support, no embedding/image/audio/live variants.
      if (!id.startsWith("gemini-") || !(m.supportedActions ?? []).includes("generateContent")) continue;
      if (/embedding|image|tts|audio|live|robotics|computer-use/.test(id)) continue;
      out.push({ id, name: m.displayName ?? id, ...(m.description ? { description: m.description } : {}) });
    }
    return out;
  }
  const client = new OpenAI({ apiKey, maxRetries: 1, timeout: 20_000 });
  const out: ModelChoice[] = [];
  for await (const m of client.models.list()) {
    // Text models for the Responses API; skip audio, image, embedding, moderation and older families.
    if (!/^(gpt-[5-9]|o\d)/.test(m.id) || /audio|realtime|image|transcribe|tts|search|embedding|moderation|instruct/.test(m.id)) continue;
    out.push({ id: m.id, name: m.id });
  }
  return out.sort((a, b) => b.id.localeCompare(a.id));
}
