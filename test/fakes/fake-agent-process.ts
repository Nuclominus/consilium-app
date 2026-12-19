// Fake ACP agent served over stdio, for testing the real spawn path.
import { Readable, Writable } from "node:stream";
import { ndJsonStream } from "@agentclientprotocol/sdk";
import { fakeAcpAgent } from "./fake-acp-agent.js";

const { app } = fakeAcpAgent([{ chunks: ["from ", "subprocess"] }]);
const stream = ndJsonStream(
  Writable.toWeb(process.stdout) as WritableStream<Uint8Array>,
  Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>,
);
app.connect(stream);
