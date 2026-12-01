// Offline tests for who can reach what on the booth server. Raw node:http requests, so the
// Host header can be set (fetch cannot).
import { test } from "node:test";
import assert from "node:assert/strict";
import { request } from "node:http";
import type { AddressInfo } from "node:net";
import { mkdtemp } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Booth } from "../src/app/booth.ts";
import { createApp, type ServerOptions } from "../src/app/server.ts";
import { JPEG, fakeEngine } from "./fake.ts";

const PHOTO = `data:image/jpeg;base64,${Buffer.from(JPEG).toString("base64")}`;

async function start(opts: ServerOptions = {}) {
  const root = await mkdtemp(join(tmpdir(), "booth-srv-"));
  const { e } = fakeEngine();
  const booth = await Booth.open(root, { engine: e, loops: false });
  const server = createApp(booth, opts);
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as AddressInfo).port;
  const call = (method: string, path: string, opts: { body?: unknown; headers?: Record<string, string> } = {}) =>
    new Promise<{ status: number; json: any }>((resolve, reject) => {
      const data = opts.body === undefined ? undefined : JSON.stringify(opts.body);
      const req = request(
        { host: "127.0.0.1", port, method, path, headers: { Host: `localhost:${port}`, ...(data ? { "Content-Type": "application/json" } : {}), ...opts.headers } },
        (res) => {
          const chunks: Buffer[] = [];
          res.on("data", (c) => chunks.push(c));
          res.on("end", () => {
            const text = Buffer.concat(chunks).toString("utf8");
            let json: any = null;
            try {
              json = JSON.parse(text);
            } catch {}
            resolve({ status: res.statusCode ?? 0, json });
          });
        },
      );
      req.on("error", reject);
      req.end(data);
    });
  return { booth, call, port, close: () => new Promise((r) => server.close(r)) };
}

test("a guest needs consent, then gets a code and lands on the wall", async (t) => {
  const s = await start();
  t.after(s.close);
  const refused = await s.call("POST", "/api/guests", { body: { photo: PHOTO, style: "wave" } });
  assert.equal(refused.status, 400);
  assert.match(refused.json.error, /agree/);
  assert.equal(s.booth.state.guests.length, 0, "nothing stored without consent");

  const ok = await s.call("POST", "/api/guests", { body: { photo: PHOTO, style: "wave", consent: true } });
  assert.equal(ok.status, 201);
  assert.match(ok.json.code, /^[A-Z2-9]{3}-[A-Z2-9]{3}$/);
  await s.booth.idle();
  const wall = await s.call("GET", "/api/wall");
  assert.equal(wall.json.tiles.length, 1);
  assert.equal(wall.json.tiles[0].ready, true);
  assert.equal("code" in wall.json.tiles[0], false, "the wall never shows codes");

  const removed = await s.call("POST", "/api/remove", { body: { code: ok.json.code } });
  assert.equal(removed.status, 200);
  assert.equal((await s.call("GET", "/api/wall")).json.tiles.length, 0);
});

test("the photo must be a JPEG data URL", async (t) => {
  const s = await start();
  t.after(s.close);
  const r = await s.call("POST", "/api/guests", { body: { photo: "data:image/png;base64,iVBORw0KGgo=", style: "wave", consent: true } });
  assert.equal(r.status, 400);
});

test("a Host other than localhost is refused (DNS rebinding)", async (t) => {
  const s = await start();
  t.after(s.close);
  const r = await s.call("GET", "/api/config", { headers: { Host: "evil.example" } });
  assert.equal(r.status, 403);
});

test("with the wall shared on the network, only wall routes answer a non-local Host", async (t) => {
  const s = await start({ wallLan: true });
  t.after(s.close);
  const lan = { Host: "192.168.1.20:3000" };
  assert.equal((await s.call("GET", "/api/wall", { headers: lan })).status, 200);
  assert.equal((await s.call("GET", "/wall", { headers: lan })).status, 200);
  assert.equal((await s.call("GET", "/", { headers: lan })).status, 403);
  assert.equal((await s.call("GET", "/api/operator", { headers: lan })).status, 403);
  assert.equal((await s.call("POST", "/api/remove", { headers: lan, body: { code: "ABC-123" } })).status, 403);
});

test("a POST from another site's Origin, or without JSON, is refused", async (t) => {
  const s = await start();
  t.after(s.close);
  const cross = await s.call("POST", "/api/operator/pause", { body: { paused: true }, headers: { Origin: "https://evil.example" } });
  assert.equal(cross.status, 403);
  const form = await s.call("POST", "/api/operator/pause", { headers: { "Content-Type": "application/x-www-form-urlencoded" } });
  assert.equal(form.status, 415);
  assert.equal(s.booth.state.paused, false);
  const same = await s.call("POST", "/api/operator/pause", { body: { paused: true }, headers: { Origin: `http://localhost:${s.port}` } });
  assert.equal(same.status, 200);
  assert.equal(s.booth.state.paused, true);
});

test("the operator PIN guards the operator API, and the view never lists codes", async (t) => {
  const s = await start({ operatorPin: "4821" });
  t.after(s.close);
  await s.call("POST", "/api/guests", { body: { photo: PHOTO, style: "wave", consent: true } });
  await s.booth.idle();
  assert.equal((await s.call("GET", "/api/operator")).status, 401);
  assert.equal((await s.call("GET", "/api/operator", { headers: { "X-Operator-Pin": "1234" } })).status, 401);
  const ok = await s.call("GET", "/api/operator", { headers: { "X-Operator-Pin": "4821" } });
  assert.equal(ok.status, 200);
  assert.equal(ok.json.guests.length, 1);
  assert.equal("code" in ok.json.guests[0], false);
  assert.equal(ok.json.bill.spentUsd, 0.015);
  const cfg = await s.call("GET", "/api/config");
  assert.equal(cfg.json.pinRequired, true);
});

test("ending the event needs the word END", async (t) => {
  const s = await start();
  t.after(s.close);
  await s.call("POST", "/api/guests", { body: { photo: PHOTO, style: "wave", consent: true } });
  await s.booth.idle();
  assert.equal((await s.call("POST", "/api/operator/end", { body: {} })).status, 400);
  const ended = await s.call("POST", "/api/operator/end", { body: { confirm: "END" } });
  assert.equal(ended.status, 200);
  assert.deepEqual(ended.json.ended, { deleted: 1, spentUsd: 0.015 });
});

test("a paused booth tells the kiosk and refuses new guests", async (t) => {
  const s = await start();
  t.after(s.close);
  await s.booth.setPaused(true);
  assert.equal((await s.call("GET", "/api/config")).json.accepting, false);
  const r = await s.call("POST", "/api/guests", { body: { photo: PHOTO, style: "wave", consent: true } });
  assert.equal(r.status, 400);
  assert.match(r.json.error, /paused/);
});
