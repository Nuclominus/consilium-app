import { realpathSync } from "node:fs";
import path from "node:path";
import type { PermissionOption, ToolCallUpdate, ToolKind } from "@agentclientprotocol/sdk";

/** Tool kinds a consilium participant may use: reading, searching, fetching, thinking. */
const ALLOWED_KINDS: ReadonlySet<ToolKind> = new Set<ToolKind>(["read", "search", "fetch", "think"]);

export interface PermissionDecision {
  allow: boolean;
  /** optionId to answer with, or null to answer "cancelled" (no suitable option offered). */
  optionId: string | null;
  reason: string;
}

/**
 * Decides an ACP `session/request_permission` request.
 *
 * Allowed: read / search / fetch / think. A `read` or `search` must stay inside one of
 * `readRoots`: every path in `locations` and in the raw tool input is checked, and relative
 * paths count from the first root (the session folder).
 * Everything else (edit, delete, move, execute, switch_mode, other, unknown) is rejected.
 * Only `*_once` options are chosen, so nothing is remembered by the agent.
 */
export function decidePermission(
  toolCall: ToolCallUpdate,
  options: PermissionOption[],
  readRoots: string[],
): PermissionDecision {
  const kind = toolCall.kind ?? undefined;
  let allow = kind !== undefined && ALLOWED_KINDS.has(kind);
  let reason = allow ? `kind '${kind}' is allowed` : `kind '${kind ?? "unknown"}' is not allowed`;

  if (allow && (kind === "read" || kind === "search")) {
    const base = readRoots[0] ?? process.cwd();
    const outside = toolPaths(toolCall).filter((p) => !isInsideAny(path.resolve(base, p), readRoots));
    if (outside.length > 0) {
      allow = false;
      reason = `read outside allowed roots: ${outside.join(", ")}`;
    }
  }

  const option = allow
    ? (options.find((o) => o.kind === "allow_once") ?? null)
    : (options.find((o) => o.kind === "reject_once") ?? options.find((o) => o.kind === "reject_always") ?? null);

  if (allow && !option) {
    return { allow: false, optionId: pickReject(options), reason: `${reason}, but no allow_once option offered` };
  }
  return { allow, optionId: option?.optionId ?? null, reason };
}

function pickReject(options: PermissionOption[]): string | null {
  return (options.find((o) => o.kind === "reject_once") ?? options.find((o) => o.kind === "reject_always"))?.optionId ?? null;
}

/**
 * Whether `target` lies inside one of `roots`. Symlinks are resolved on both sides, so
 * macOS `/var/...` and `/private/var/...` match, and a link inside a root cannot point out.
 */
export function isInsideAny(target: string, roots: string[]): boolean {
  const resolved = realish(path.resolve(target));
  return roots.some((root) => {
    const r = realish(path.resolve(root));
    const rel = path.relative(r, resolved);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  });
}

/** realpath of the longest existing prefix, with the missing rest appended. */
function realish(p: string): string {
  let head = p;
  const tail: string[] = [];
  for (;;) {
    try {
      return path.join(realpathSync(head), ...tail);
    } catch {
      const parent = path.dirname(head);
      if (parent === head) return p;
      tail.unshift(path.basename(head));
      head = parent;
    }
  }
}

/** Input keys that name a file or folder in the agents' read/search tools. */
const PATH_KEYS = ["path", "file_path", "filePath", "notebook_path", "absolute_path", "dir_path", "directory"];

/** Paths a tool call touches: its `locations` plus path-like fields of its raw input. */
export function toolPaths(toolCall: ToolCallUpdate): string[] {
  const paths = (toolCall.locations ?? []).map((l) => l.path);
  const raw = toolCall.rawInput;
  if (raw && typeof raw === "object") {
    const input = raw as Record<string, unknown>;
    for (const key of PATH_KEYS) {
      const v = input[key];
      if (typeof v === "string" && v.length > 0) paths.push(v);
    }
    // An absolute glob such as "/Users/**/*.md" points outside on its own.
    const pattern = input.pattern;
    if (typeof pattern === "string" && path.isAbsolute(pattern)) paths.push(pattern.split(/[*?[{]/)[0] || "/");
  }
  return [...new Set(paths)];
}
