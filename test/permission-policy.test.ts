import { describe, expect, it } from "vitest";
import type { PermissionOption } from "@agentclientprotocol/sdk";
import { decidePermission, isInsideAny } from "../src/agents/permission-policy.js";

const options: PermissionOption[] = [
  { optionId: "a1", name: "Allow", kind: "allow_once" },
  { optionId: "a2", name: "Always", kind: "allow_always" },
  { optionId: "r1", name: "Reject", kind: "reject_once" },
];
const roots = ["/work/session"];

describe("decidePermission", () => {
  it.each(["search", "fetch", "think"] as const)("allows %s once", (kind) => {
    const d = decidePermission({ toolCallId: "t", kind }, options, roots);
    expect(d).toMatchObject({ allow: true, optionId: "a1" });
  });

  it.each(["edit", "delete", "move", "execute", "switch_mode", "other"] as const)("rejects %s", (kind) => {
    const d = decidePermission({ toolCallId: "t", kind }, options, roots);
    expect(d).toMatchObject({ allow: false, optionId: "r1" });
  });

  it("rejects a tool call without kind", () => {
    expect(decidePermission({ toolCallId: "t" }, options, roots).allow).toBe(false);
  });

  it("allows reads inside the workspace", () => {
    const d = decidePermission({ toolCallId: "t", kind: "read", locations: [{ path: "/work/session/materials/a.md" }] }, options, roots);
    expect(d.allow).toBe(true);
  });

  it("rejects reads outside the workspace", () => {
    const d = decidePermission({ toolCallId: "t", kind: "read", locations: [{ path: "/Users/me/.ssh/id_ed25519" }] }, options, roots);
    expect(d).toMatchObject({ allow: false, optionId: "r1" });
  });

  it("never picks allow_always", () => {
    const d = decidePermission({ toolCallId: "t", kind: "search" }, options.filter((o) => o.kind !== "allow_once"), roots);
    expect(d.allow).toBe(false);
    expect(d.optionId).toBe("r1");
  });

  it("checks search paths from the raw input, relative to the session folder", () => {
    const grep = (rawInput: unknown) => decidePermission({ toolCallId: "t", kind: "search", rawInput }, options, roots).allow;
    expect(grep({ pattern: "x" })).toBe(true);
    expect(grep({ pattern: "x", path: "materials" })).toBe(true);
    expect(grep({ pattern: "x", path: "../other-session" })).toBe(false);
    expect(grep({ pattern: "x", path: "/Users/me" })).toBe(false);
    expect(grep({ pattern: "/Users/me/**/*.md" })).toBe(false);
    expect(grep({ pattern: "**/*.md" })).toBe(true);
  });

  it("checks read paths from the raw input too", () => {
    const d = decidePermission({ toolCallId: "t", kind: "read", rawInput: { file_path: "/work/other/secret.txt" } }, options, roots);
    expect(d.allow).toBe(false);
  });

  it("cancels when no reject option is offered", () => {
    const d = decidePermission({ toolCallId: "t", kind: "execute" }, [options[0]!], roots);
    expect(d).toMatchObject({ allow: false, optionId: null });
  });
});

describe("isInsideAny", () => {
  it("resolves symlinks on both sides", async () => {
    const { mkdtemp, mkdir, symlink, writeFile } = await import("node:fs/promises");
    const os = await import("node:os");
    const path = await import("node:path");
    const base = await mkdtemp(path.join(os.tmpdir(), "consilium-link-"));
    await mkdir(path.join(base, "real", "session"), { recursive: true });
    await mkdir(path.join(base, "outside"));
    await writeFile(path.join(base, "outside", "x.txt"), "x");
    await symlink(path.join(base, "real"), path.join(base, "alias"));
    await symlink(path.join(base, "outside"), path.join(base, "real", "session", "escape"));
    const root = path.join(base, "alias", "session");
    expect(isInsideAny(path.join(base, "real", "session", "a.md"), [root])).toBe(true);
    expect(isInsideAny(path.join(root, "new-file.md"), [path.join(base, "real", "session")])).toBe(true);
    expect(isInsideAny(path.join(root, "escape", "x.txt"), [root])).toBe(false);
  });

  it("handles traversal", () => {
    expect(isInsideAny("/work/session/../other/x", roots)).toBe(false);
    expect(isInsideAny("/work/session", roots)).toBe(true);
    expect(isInsideAny("/work/session-evil/x", roots)).toBe(false);
  });
});
