#!/usr/bin/env node
/* global process, setTimeout, Buffer */
import { appendFileSync, existsSync } from "node:fs";

const [model] = process.argv.slice(2);
appendFileSync(`${model}.starts`, "x");
const say = (o) => process.stdout.write(`${JSON.stringify(o)}\n`);
if (existsSync(`${model}.broken`)) {
  say({ error: "no such model" });
  process.exit(1);
}
let data = Buffer.alloc(0);
process.stdin.on("data", (chunk) => {
  data = Buffer.concat([data, chunk]);
  for (;;) {
    const end = data.indexOf(10);
    if (end < 0) return;
    const { id, samples, terms } = JSON.parse(data.subarray(0, end).toString());
    const start = end + 1 + terms;
    if (data.length < start + samples * 4) return;
    const words = data.subarray(end + 1, start).toString();
    const first = data.readFloatLE(start);
    data = data.subarray(start + samples * 4);
    if (first === 13) process.exit(9);
    if (first === 9 && existsSync(`${model}.starts`) && !existsSync(`${model}.second`)) {
      appendFileSync(`${model}.second`, "x");
      process.exit(9);
    }
    if (first === 5) continue;
    say(first === 7 ? { id, error: "cannot hear" } : { id, text: `${samples} samples${words && ` ${words}`}` });
  }
});
process.stdin.on("end", () => process.exit(0));
setTimeout(() => say({ ready: true }), 20);
