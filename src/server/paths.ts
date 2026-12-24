import { existsSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

export function defaultWebDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // dist/server → dist/web; src/server → dist/web
  for (const dir of [path.resolve(here, "../web"), path.resolve(here, "../../dist/web")]) {
    if (existsSync(path.join(dir, "index.html"))) return dir;
  }
  return path.resolve(here, "../../dist/web");
}

/**
 * The script MCP clients run: bin/consilium-mcp, unpacked next to app.asar inside the app
 * bundle (an MCP client cannot run a file inside the archive), or the repo's own.
 */
export function mcpBridgePath(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  const file = path.resolve(here, "../../bin/consilium-mcp");
  return file.replace(`${path.sep}app.asar${path.sep}`, `${path.sep}app.asar.unpacked${path.sep}`);
}
