import { readFile } from "node:fs/promises";
import path from "node:path";
import type { Material } from "./materials.js";

/** A material file that can go to the agent as content, not only as a path to read. */
export interface Attachment {
  /** Path relative to the session workdir, as the prompt names it. */
  path: string;
  /** Absolute path, for reading and for the `file://` uri. */
  abs: string;
  mimeType: string;
  bytes: number;
}

const MIME_TYPES: Record<string, string> = {
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".pdf": "application/pdf",
};

/** Per-file caps follow the model APIs: 5 MB for an image, 32 MB for a whole request. */
export const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
export const MAX_PDF_BYTES = 20 * 1024 * 1024;
export const MAX_ATTACHED_BYTES = 24 * 1024 * 1024;
export const MAX_ATTACHMENTS = 20;

export function isImage(a: Attachment): boolean {
  return a.mimeType.startsWith("image/");
}

/**
 * The PDFs and images among the materials that fit the size caps, in material order.
 * The rest stays available as files the agent reads with its own tools.
 */
export function attachmentsFor(materials: Material[], workdir: string): Attachment[] {
  const out: Attachment[] = [];
  let total = 0;
  for (const m of materials) {
    if (m.kind !== "file" || out.length >= MAX_ATTACHMENTS) continue;
    const mimeType = MIME_TYPES[path.extname(m.path).toLowerCase()];
    if (!mimeType) continue;
    const cap = mimeType.startsWith("image/") ? MAX_IMAGE_BYTES : MAX_PDF_BYTES;
    if (m.bytes > cap || total + m.bytes > MAX_ATTACHED_BYTES) continue;
    total += m.bytes;
    out.push({ path: m.path, abs: path.resolve(workdir, m.path), mimeType, bytes: m.bytes });
  }
  return out;
}

/** What the agent said it accepts in `session/prompt` (ACP `promptCapabilities`). */
export interface AttachmentSupport {
  image?: boolean;
  embeddedContext?: boolean;
  /** The agent turns an embedded PDF blob into a document for the model (claude-agent-acp). */
  pdf?: boolean;
}

/** How each attachment would be sent: as an image block, an embedded resource, or not at all. */
export function attachmentMode(a: Attachment, support: AttachmentSupport): "image" | "resource" | null {
  if (isImage(a)) {
    if (support.image) return "image";
    return null;
  }
  return support.embeddedContext && support.pdf ? "resource" : null;
}

export type AttachmentBlock =
  | { type: "image"; data: string; mimeType: string; uri: string }
  | { type: "resource"; resource: { uri: string; mimeType: string; blob: string } };

/** Reads the attachments the agent accepts and turns them into ACP content blocks. */
export async function attachmentBlocks(
  attachments: Attachment[],
  support: AttachmentSupport,
): Promise<{ blocks: AttachmentBlock[]; attached: string[] }> {
  const blocks: AttachmentBlock[] = [];
  const attached: string[] = [];
  for (const a of attachments) {
    const mode = attachmentMode(a, support);
    if (!mode) continue;
    const data = await readFile(a.abs).catch(() => null);
    if (!data) continue;
    const uri = `file://${a.abs}`;
    const base64 = data.toString("base64");
    blocks.push(
      mode === "image"
        ? { type: "image", data: base64, mimeType: a.mimeType, uri }
        : { type: "resource", resource: { uri, mimeType: a.mimeType, blob: base64 } },
    );
    attached.push(a.path);
  }
  return { blocks, attached };
}
