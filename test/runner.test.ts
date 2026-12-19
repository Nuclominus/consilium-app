import { describe, expect, it } from "vitest";
import { runProcess } from "../src/process/runner.js";

describe("runProcess", () => {
  it("captures stdout with stdin closed", async () => {
    const r = await runProcess(process.execPath, ["-e", "process.stdin.on('data',()=>{}).on('end',()=>console.log('eof'))"]);
    expect(r.ok).toBe(true);
    expect(r.stdout.trim()).toBe("eof");
  });

  it("times out", async () => {
    const r = await runProcess(process.execPath, ["-e", "setTimeout(()=>{}, 10000)"], { timeoutMs: 200 });
    expect(r.timedOut).toBe(true);
    expect(r.ok).toBe(false);
  });

  it("flags a missing command", async () => {
    const r = await runProcess("definitely-not-a-real-binary-xyz", []);
    expect(r.notFound).toBe(true);
  });

  it("replaces the environment when env is given", async () => {
    const r = await runProcess(process.execPath, ["-e", "console.log(process.env.CONSILIUM_X ?? 'unset')"], {
      env: { PATH: process.env.PATH },
    });
    expect(r.stdout.trim()).toBe("unset");
  });
});
