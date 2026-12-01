/**
 * Starts the booth.
 *
 *   npm run dev          real clips, needs OPENROUTER_API_KEY in .env
 *   npm run dev:mock     no key, nothing billed: placeholder loops made from the photo
 *
 * PORT sets the port (default 3000). WALL_LAN=1 shares the wall with other devices on the
 * network; OPERATOR_PIN protects the operator page. See .env.example.
 */

import { existsSync } from "node:fs";
import { networkInterfaces } from "node:os";
import { join } from "node:path";

// Load .env before the app modules, so anything they read from the environment sees it.
if (existsSync(".env")) process.loadEnvFile(".env");
const { Booth } = await import("./booth.ts");
const { createApp } = await import("./server.ts");
const { hasFfmpeg, offlineEngine } = await import("./media.ts");

const mock = process.argv.includes("--mock") || process.env.MISCHIEF_MOCK === "1";
if (!mock && !process.env.OPENROUTER_API_KEY) {
  console.error("OPENROUTER_API_KEY is not set: copy .env.example to .env and add your key, or run npm run dev:mock.");
  process.exit(1);
}
if (!hasFfmpeg()) console.warn("ffmpeg is not installed: the wall will play raw clips, which jump at the end instead of looping smoothly.");

const root = join("media", mock ? "event-mock" : "event");
const booth = await Booth.open(root, {
  offline: mock,
  engine: mock ? offlineEngine(join(root, ".offline"), 3) : undefined,
  loops: hasFfmpeg(),
});
const resumed = booth.state.guests.filter((g) => g.status === "submitted").length;
if (resumed) console.log(`Collecting ${resumed} clips still at OpenRouter from before the restart (no new charge).`);

const port = Number(process.env.PORT ?? 3000);
const lan = process.env.WALL_LAN === "1";
createApp(booth, { wallLan: lan, operatorPin: process.env.OPERATOR_PIN }).listen(port, lan ? "0.0.0.0" : "127.0.0.1", () => {
  console.log(`mischief event booth${mock ? " (mock: nothing is sent or billed)" : ""}`);
  console.log(`  kiosk     http://localhost:${port}/`);
  console.log(`  wall      http://localhost:${port}/wall`);
  console.log(`  operator  http://localhost:${port}/operator${process.env.OPERATOR_PIN ? " (PIN set)" : ""}`);
  if (lan) {
    for (const addrs of Object.values(networkInterfaces())) {
      for (const a of addrs ?? []) if (a.family === "IPv4" && !a.internal) console.log(`  wall on the network: http://${a.address}:${port}/wall`);
    }
  }
});
