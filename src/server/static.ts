import { readFile, stat } from "node:fs/promises";
import http from "node:http";
import path from "node:path";
import { decodePath, HttpError } from "./http.js";

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".svg": "image/svg+xml",
  ".woff2": "font/woff2",
  ".woff": "font/woff",
  ".png": "image/png",
  ".ico": "image/x-icon",
  ".json": "application/json",
};

export async function serveStatic(webDir: string, pathname: string, res: http.ServerResponse): Promise<void> {
  const rel = decodePath(pathname).replace(/^\/+/, "");
  let file = path.resolve(webDir, rel || "index.html");
  if (!file.startsWith(path.resolve(webDir) + path.sep) && file !== path.resolve(webDir)) throw new HttpError(403, "forbidden");
  const st = await stat(file).catch(() => null);
  // Client-side routes fall back to the app shell.
  if (!st || !st.isFile()) file = path.join(webDir, "index.html");
  const body = await readFile(file).catch(() => null);
  if (!body) {
    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Web UI is not built yet: run `npm run build:web`.");
    return;
  }
  const ext = path.extname(file);
  res.writeHead(200, {
    "Content-Type": MIME[ext] ?? "application/octet-stream",
    "Cache-Control": file.includes(`${path.sep}assets${path.sep}`) ? "public, max-age=31536000, immutable" : "no-cache",
    "Content-Security-Policy":
      "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; font-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
  });
  res.end(body);
}
