import { timingSafeEqual } from "node:crypto";
import type http from "node:http";

export const TOKEN_COOKIE = "consilium_token";

/** Header every state-changing request must carry: a cross-site form cannot set it. */
export const CSRF_HEADER = "x-consilium";

export class HttpError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export function decodePath(part: string): string {
  try {
    return decodeURIComponent(part);
  } catch {
    throw new HttpError(400, "malformed address");
  }
}

export function parseUrl(target: string): URL {
  try {
    return new URL(target, "http://localhost");
  } catch {
    throw new HttpError(400, "malformed address");
  }
}

/**
 * The server listens on loopback only. A Host check stops DNS rebinding: a page on another
 * domain that resolves to 127.0.0.1 still sends its own Host header.
 */
export function checkHost(req: http.IncomingMessage, server: http.Server): void {
  const host = (req.headers.host ?? "").toLowerCase();
  const addr = server.address();
  const port = addr && typeof addr === "object" ? addr.port : undefined;
  const allowed = ["127.0.0.1", "localhost", "[::1]"].flatMap((h) => (port ? [`${h}:${port}`] : [h]));
  if (!allowed.includes(host)) throw new HttpError(403, "unexpected Host header");
}

export function hasBearer(req: http.IncomingMessage, token: string): boolean {
  const auth = req.headers.authorization;
  return !!auth?.startsWith("Bearer ") && safeEqual(auth.slice(7), token);
}

export function hasToken(req: http.IncomingMessage, token: string): boolean {
  const auth = req.headers.authorization;
  if (auth?.startsWith("Bearer ") && safeEqual(auth.slice(7), token)) return true;
  for (const part of (req.headers.cookie ?? "").split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === TOKEN_COOKIE && safeEqual(v.join("="), token)) return true;
  }
  return false;
}

export function safeEqual(a: string, b: string): boolean {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function checkWriteRequest(req: http.IncomingMessage, contentType: string): void {
  if (req.headers[CSRF_HEADER] !== "1") throw new HttpError(403, `missing ${CSRF_HEADER} header`);
  const origin = req.headers.origin;
  if (origin && origin !== "null") {
    if (!URL.canParse(origin)) throw new HttpError(400, "bad Origin header");
    const o = new URL(origin);
    if (o.host.toLowerCase() !== (req.headers.host ?? "").toLowerCase()) throw new HttpError(403, "cross-origin request");
  }
  if (req.method === "DELETE") return;
  if (!(req.headers["content-type"] ?? "").startsWith(contentType)) throw new HttpError(415, `expected ${contentType}`);
}

export async function readJson(req: http.IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > 1_000_000) throw new HttpError(413, "request body too large");
    chunks.push(chunk as Buffer);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new HttpError(400, "invalid JSON");
  }
}

export function sendJson(res: http.ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(body));
}
