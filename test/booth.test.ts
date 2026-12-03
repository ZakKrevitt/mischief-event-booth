// Offline tests for the booth queue: a fake OpenRouter, no network, no ffmpeg.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdtemp, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { MischiefError } from "../src/mischief.ts";
import type { Engine } from "../src/app/jobs.ts";
import { JPEG, fakeEngine } from "./fake.ts";
import { Booth, BoothError, CONCURRENCY, MAX_WAITING, formatCode } from "../src/app/booth.ts";

function gate() {
  let open!: () => void;
  const p = new Promise<void>((r) => (open = r));
  return { p, open };
}

async function booth(engine: Engine, root?: string) {
  root ??= await mkdtemp(join(tmpdir(), "booth-"));
  const b = await Booth.open(root, { engine, loops: false });
  return { b, root };
}

test("a guest becomes a done loop with the reported cost, and the bill adds up", async () => {
  const { e, calls } = fakeEngine();
  const { b, root } = await booth(e);
  const g = await b.addGuest(JPEG, "wave");
  await b.idle();
  assert.equal(calls.submits, 1);
  assert.equal(g.status, "done");
  assert.equal(g.cost_usd, 0.015);
  assert.equal(g.loop, g.clip);
  assert.ok(existsSync(join(root, "guests", g.id, "photo.jpg")));
  assert.equal(b.bill().spentUsd, 0.015);
  assert.equal(b.bill().done, 1);
  const saved = JSON.parse(await readFile(join(root, "event.json"), "utf8"));
  assert.equal(saved.guests[0].status, "done");
});

test("codes are six characters from an unambiguous alphabet and format as ABC-123", async () => {
  const { e } = fakeEngine();
  const { b } = await booth(e);
  const g = await b.addGuest(JPEG, "wave");
  assert.match(g.code, /^[A-HJ-NP-Z2-9]{6}$/);
  assert.equal(formatCode("ABC123"), "ABC-123");
  await b.idle();
});

test("at most three clips are at OpenRouter at once", async () => {
  const held = gate();
  const { e, calls } = fakeEngine({ gate: held.p });
  const { b } = await booth(e);
  for (let i = 0; i < 7; i++) await b.addGuest(JPEG, "wave");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.submits, CONCURRENCY);
  held.open();
  await b.idle();
  assert.equal(calls.submits, 7);
  assert.equal(calls.maxInFlight, CONCURRENCY);
  assert.equal(b.bill().done, 7);
});

test("a restart polls submitted guests again and never submits them twice", async () => {
  const root = await mkdtemp(join(tmpdir(), "booth-"));
  const timeout = new MischiefError("Timed out waiting for the job.", undefined, undefined, undefined, "poll");
  const first = fakeEngine({ poll: () => timeout });
  const { b } = await booth(first.e, root);
  const g = await b.addGuest(JPEG, "wave");
  await b.idle();
  assert.equal(g.status, "submitted");
  // A new process opens the same event (the old pid file names this process, which is allowed).
  const second = fakeEngine();
  const { b: b2 } = await booth(second.e, root);
  await b2.idle();
  assert.equal(second.calls.submits, 0);
  assert.deepEqual(second.calls.polls, [g.job_id]);
  assert.equal(b2.state.guests[0]!.status, "done");
});

test("removing a finished guest deletes their files and keeps their cost on the bill", async () => {
  const { e } = fakeEngine();
  const { b, root } = await booth(e);
  const g = await b.addGuest(JPEG, "wave");
  await b.idle();
  assert.equal(await b.removeByCode(formatCode(g.code).toLowerCase()), true);
  assert.equal(existsSync(join(root, "guests", g.id)), false);
  assert.equal(b.state.guests.length, 0);
  assert.equal(b.bill().spentUsd, 0.015);
  assert.equal(b.bill().removed, 1);
  assert.equal(await b.removeByCode(g.code), false, "a code works once");
});

test("removing a guest while their clip renders drops the photo now and the clip when it lands", async () => {
  const held = gate();
  const { e } = fakeEngine({ gate: held.p });
  const { b, root } = await booth(e);
  const g = await b.addGuest(JPEG, "wave");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(g.status, "submitted");
  assert.equal(await b.removeById(g.id), true);
  assert.equal(existsSync(join(root, "guests", g.id, "photo.jpg")), false);
  assert.equal(b.state.guests[0]!.removed, true);
  held.open();
  await b.idle();
  assert.equal(existsSync(join(root, "guests", g.id)), false);
  assert.equal(b.state.guests.length, 0);
  assert.equal(b.bill().spentUsd, 0.015, "the paid clip still counts");
});

test("a 4xx at submit fails the guest for free; a bad key stops sending and keeps the rest planned", async () => {
  const { e: e1 } = fakeEngine({ submit: () => new MischiefError("Bad request", 400, undefined, undefined, "submit") });
  const { b: b1 } = await booth(e1);
  const g1 = await b1.addGuest(JPEG, "wave");
  await b1.idle();
  assert.equal(g1.status, "failed");
  assert.equal(g1.cost_usd, 0);
  assert.equal(b1.state.stopped, null);

  const { e: e2, calls } = fakeEngine({ submit: () => new MischiefError("Invalid API key", 401, undefined, undefined, "submit") });
  const { b: b2 } = await booth(e2);
  for (let i = 0; i < 4; i++) await b2.addGuest(JPEG, "wave");
  await b2.idle();
  assert.ok(b2.state.stopped, "the guard stopped new submits");
  assert.ok(calls.submits <= CONCURRENCY);
  assert.ok(b2.state.guests.every((g) => g.status === "planned"));
  assert.equal(b2.bill().spentUsd, 0);
});

test("a 5xx at submit is counted at the estimate and points to the activity page", async () => {
  const { e } = fakeEngine({ submit: () => new MischiefError("Upstream error", 502, undefined, undefined, "submit") });
  const { b } = await booth(e);
  const g = await b.addGuest(JPEG, "wave");
  await b.idle();
  assert.equal(g.status, "failed");
  assert.equal(g.cost_estimated, true);
  assert.match(g.error ?? "", /openrouter\.ai\/activity/);
});

test("pause holds new guests; resuming sends them", async () => {
  const { e, calls } = fakeEngine();
  const { b } = await booth(e);
  await b.setPaused(true);
  await b.addGuest(JPEG, "wave");
  await new Promise((r) => setTimeout(r, 20));
  assert.equal(calls.submits, 0);
  await b.setPaused(false);
  await b.idle();
  assert.equal(calls.submits, 1);
});

test("guests are refused for an unknown style, a non-JPEG, or a full queue", async () => {
  const { e } = fakeEngine();
  const { b } = await booth(e);
  await assert.rejects(b.addGuest(JPEG, "nope"), BoothError);
  await assert.rejects(b.addGuest(new Uint8Array([0x89, 0x50, 0x4e, 0x47]), "wave"), /JPEG/);
  await b.setPaused(true);
  for (let i = 0; i < MAX_WAITING; i++) await b.addGuest(JPEG, "wave");
  await assert.rejects(b.addGuest(JPEG, "wave"), /queue/);
  await assert.rejects(b.setStyles([]), /at least one/);
});

test("ending the event is refused while clips are in flight, then deletes everything", async () => {
  const held = gate();
  const { e } = fakeEngine({ gate: held.p });
  const { b, root } = await booth(e);
  const g = await b.addGuest(JPEG, "wave");
  const oldId = b.state.id;
  await new Promise((r) => setTimeout(r, 20));
  await assert.rejects(b.endEvent(), /still at OpenRouter/);
  held.open();
  await b.idle();
  const ended = await b.endEvent();
  assert.deepEqual(ended, { deleted: 1, spentUsd: 0.015 });
  assert.equal(existsSync(join(root, "guests", g.id)), false);
  assert.equal(b.state.guests.length, 0);
  assert.notEqual(b.state.id, oldId);
});

test("a second live process cannot open the same event", async () => {
  const { e } = fakeEngine();
  const { root } = await booth(e);
  // process.ppid is alive and is not this process.
  await writeFile(join(root, "booth.pid"), String(process.ppid));
  await assert.rejects(Booth.open(root, { engine: e, loops: false }), /already running/);
});

test("an offline event and a real one never share a folder", async () => {
  const { e } = fakeEngine();
  const { root } = await booth(e);
  await assert.rejects(Booth.open(root, { engine: e, loops: false, offline: true }), /real event/);
});


test("cooling paid guests cannot be orphaned by ending or removing them", async () => {
  const timeout = new MischiefError("Timed out", undefined, undefined, undefined, "poll");
  const first = fakeEngine({ poll: () => timeout });
  const { b, root } = await booth(first.e);
  const g = await b.addGuest(JPEG, "wave");
  await b.idle(); // no active worker, but the paid job is waiting for the next poll
  assert.equal(g.status, "submitted");
  await assert.rejects(b.endEvent(), /still at OpenRouter/);
  await b.removeById(g.id);
  assert.equal(b.state.guests[0]?.job_id, g.job_id);
  assert.equal(b.state.guests[0]?.removed, true);
  assert.equal(existsSync(join(root, "guests", g.id, "photo.jpg")), false);
  const second = fakeEngine();
  const { b: restarted } = await booth(second.e, root);
  await restarted.idle();
  assert.equal(second.calls.submits, 0);
  assert.equal(restarted.state.guests.length, 0);
  assert.equal(restarted.bill().spentUsd, 0.015);
});
