/**
 * Sends one stand-in guest photo through the booth from the command line: the same queue,
 * job states and loop as the kiosk, without a camera. Use it to test the booth before the
 * event, with a photo of yourself or a generated stand-in, never a guest's photo.
 *
 *   npm run test-run -- samples/robot-guest.jpg --style confetti
 *   npm run test-run -- samples/robot-guest.jpg --mock               free placeholder, nothing sent
 *   npm run test-run -- samples/robot-guest.jpg --style wave --sample   also copy the loop to media/sample/
 *
 * The guest lands in the running event (media/event/, or media/event-mock/ with --mock), so
 * it shows on the wall when you start npm run dev. Its removal code is printed.
 */

import { existsSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, extname, join } from "node:path";
import { parseArgs } from "node:util";
import { Booth, formatCode } from "../src/app/booth.ts";
import { STYLES } from "../src/app/styles.ts";
import { ffmpeg, gif, hasFfmpeg, offlineEngine } from "../src/app/media.ts";

if (existsSync(".env")) process.loadEnvFile(".env");

const { values, positionals } = parseArgs({
  allowPositionals: true,
  options: {
    style: { type: "string", default: "wave" },
    mock: { type: "boolean", default: false },
    sample: { type: "boolean", default: false },
  },
});

const photoPath = positionals[0];
if (!photoPath || !existsSync(photoPath)) fail("Usage: npm run test-run -- path/to/photo.jpg [--style wave] [--mock] [--sample]");
const style = STYLES.find((s) => s.id === values.style);
if (!style) fail(`--style must be one of ${STYLES.map((s) => s.id).join(", ")}.`);
if (!hasFfmpeg()) fail("ffmpeg is needed to shape the photo like the kiosk does and to make the loop.");
if (!values.mock && !process.env.OPENROUTER_API_KEY) fail("OPENROUTER_API_KEY is not set. Copy .env.example to .env and add your key, or pass --mock.");

// Shape it exactly like the kiosk: center-cropped to 16:9, 1280x720, JPEG.
const scratch = await mkdtemp(join(tmpdir(), "booth-"));
const jpeg = join(scratch, "photo.jpg");
ffmpeg(["-i", photoPath, "-vf", "scale=1280:720:force_original_aspect_ratio=increase,crop=1280:720", "-q:v", "3", "-frames:v", "1", jpeg]);
const photo = new Uint8Array(await readFile(jpeg));
await rm(scratch, { recursive: true, force: true });

const root = join("media", values.mock ? "event-mock" : "event");
const booth = await Booth.open(root, { offline: values.mock, engine: values.mock ? offlineEngine(join(root, ".offline"), 3) : undefined }).catch((err: Error) => fail(err.message));
// Collect anything an earlier run left at OpenRouter first, so this run's numbers are its own.
await booth.idle();
if (!booth.state.styles.includes(style!.id)) await booth.setStyles([...booth.state.styles, style!.id]);
if (booth.state.paused) fail("The booth is paused. Resume it on the operator page first.");
if (booth.state.stopped) fail(`Sending is stopped: ${booth.state.stopped}`);

console.log(`${basename(photoPath)} -> "${style!.label}", ${booth.state.duration} s at ${booth.state.resolution}, ${values.mock ? "mock, nothing billed" : `about $${booth.perClipUsd}`}`);
const started = Date.now();
const guest = await booth.addGuest(photo, style!.id);
await booth.idle();
const g = booth.state.guests.find((x) => x.id === guest.id)!;
const wall = ((Date.now() - started) / 1000).toFixed(1);
if (g.status === "done") {
  console.log(`done: ${values.mock ? "free (mock)" : `$${(g.cost_usd ?? 0).toFixed(3)}${g.cost_estimated ? " (estimated, not reported)" : ""}`}, clip ${g.wall_time_s} s, total ${wall} s`);
  console.log(`loop: ${join(booth.dir(g), g.loop ?? g.clip!)}`);
} else {
  console.log(`${g.status}: ${g.error ?? "no reason given"}${g.cost_usd ? ` (counted at $${g.cost_usd})` : ""}`);
}
console.log(`removal code: ${formatCode(g.code)}`);
const bill = booth.bill();
console.log(`event so far: ${bill.done} on the wall, ${bill.failed} failed, ${values.mock ? "nothing billed" : `$${bill.spentUsd.toFixed(3)} spent`}`);

if (values.sample && g.status === "done" && g.loop) {
  const out = join("media", "sample");
  const name = basename(photoPath, extname(photoPath));
  await mkdir(out, { recursive: true });
  await copyFile(join(booth.dir(g), g.loop), join(out, `${name}-${style!.id}.mp4`));
  gif(join(booth.dir(g), g.loop), join(out, `${name}-${style!.id}.gif`), 480, 12);
  console.log(`sample: ${join(out, `${name}-${style!.id}.mp4`)} and .gif`);
}
console.log(`see it on the wall: npm run dev${values.mock ? ":mock" : ""}, then http://localhost:3000/wall`);
if (g.status !== "done") process.exit(1);

function fail(message: string): never {
  console.error(message);
  process.exit(1);
}
