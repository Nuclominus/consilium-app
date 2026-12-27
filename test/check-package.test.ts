import { describe, expect, it } from "vitest";
// @ts-expect-error -- a plain script without types
import { problems } from "../desktop/check-package.mjs";

describe("the check of the packaged app", () => {
  it("accepts code, texts and licences", () => {
    expect(problems(["/dist/cli.js", "/node_modules/a/index.mjs", "/node_modules/a/LICENSE", "/presets/roles/a.yaml"], 24e6)).toEqual([]);
  });

  it("names source maps, TypeScript files and an oversized archive", () => {
    const found = problems(["/a.js", "/a.js.map", "/a.d.ts", "/a.d.mts"], 80e6);
    expect(found[0]).toMatch(/^3 .*\/a\.js\.map$/);
    expect(found[1]).toMatch(/80\.0 MB/);
  });
});
