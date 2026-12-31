// Fake ACP agent over stdio whose turns all fail; only during the first one it writes a sign-in message to stderr.
import { Readable, Writable } from "node:stream";
import { agent, methods, ndJsonStream, PROTOCOL_VERSION } from "@agentclientprotocol/sdk";

let turns = 0;
const app = agent({ name: "noisy" })
  .onRequest(methods.agent.initialize, () => ({ protocolVersion: PROTOCOL_VERSION, agentCapabilities: {}, authMethods: [] }))
  .onRequest(methods.agent.session.new, () => ({ sessionId: "s1" }))
  .onRequest(methods.agent.session.prompt, async () => {
    if (++turns === 1) process.stderr.write("401 Unauthorized\n");
    await new Promise((r) => setTimeout(r, 200));
    throw new Error("the model gave up");
  });
app.connect(ndJsonStream(Writable.toWeb(process.stdout) as WritableStream<Uint8Array>, Readable.toWeb(process.stdin) as ReadableStream<Uint8Array>));
