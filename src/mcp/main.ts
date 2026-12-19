#!/usr/bin/env node
// Lean entry for the MCP bridge (the app bundle's bin/consilium-mcp runs this): no CLI, no agents.
import { runBridge } from "./bridge.js";

await runBridge({ demo: process.argv.includes("--demo") });
