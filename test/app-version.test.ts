import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import path from "node:path";
import { promisify } from "node:util";
import { describe, expect, it } from "vitest";
import { AcpAgent } from "../src/agents/acp-agent.js";
import { fakeAcpAgent } from "./fakes/fake-acp-agent.js";

const root = path.resolve(import.meta.dirname, "..");
const { version } = JSON.parse(await readFile(path.join(root, "package.json"), "utf8")) as { version: string };

describe("the version Consilium gives", () => {
  it("is the one of package.json on the command line", async () => {
    const { stdout } = await promisify(execFile)(process.execPath, ["--import", "tsx", path.join(root, "src/cli/index.ts"), "--version"], { cwd: root });
    expect(stdout.trim()).toBe(version);
  });

  it("is the one of package.json for the agents", async () => {
    const fake = fakeAcpAgent([]);
    const agent = new AcpAgent({ name: "fake", workdir: root, connect: (app) => app.connect(fake.app) });
    await agent.start();
    expect(fake.log.clientInfo).toMatchObject({ name: "consilium", version });
    await agent.close();
  });
});
