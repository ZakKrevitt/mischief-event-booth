/**
 * The booth's web server: three pages and a JSON API, node:http only.
 *
 *   /            the kiosk: consent, camera, style, then the guest's removal code
 *   /wall        the big screen: a grid of loops that fills in as clips land
 *   /operator    cost so far, clips in flight, pause, styles, remove, end the event
 *
 * Who can reach what:
 *   - The kiosk, the operator page and every write are for this machine only: the request
 *     must come from a loopback address AND name localhost as its Host (stops DNS rebinding).
 *     A POST from another site's Origin is refused, and only application/json is accepted,
 *     which a plain HTML form cannot send.
 *   - With WALL_LAN=1 the server listens on the network, and other devices may open /wall and
 *     read finished loops, nothing else: no photos, no codes, no controls.
 *   - With OPERATOR_PIN set, the operator API needs that PIN, so a guest at the kiosk cannot
 *     open /operator and pause the booth.
 *
 * API
 *   GET  /api/config                        styles on offer, clip length, price, mode
 *   POST /api/guests                        { photo: JPEG data URL, style, consent: true } -> { code }
 *   POST /api/remove                        { code } -> { removed }
 *   GET  /api/wall                          tiles for the wall (the only API open to the LAN)
 *   GET  /api/operator                      the event, the bill, every guest   (PIN)
 *   POST /api/operator/pause                { paused }                          (PIN)
 *   POST /api/operator/resume-submits       clears a batch-guard stop           (PIN)
 *   POST /api/operator/styles               { ids }                             (PIN)
 *   POST /api/operator/remove               { id }                              (PIN)
 *   POST /api/operator/end                  { confirm: "END" }                  (PIN)
 *   GET  /media/guests/:id/loop.mp4         a finished loop (and poster.jpg)
 */

import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createReadStream, existsSync } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { timingSafeEqual } from "node:crypto";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { STYLES } from "./styles.ts";
import { Booth, BoothError, CONCURRENCY, formatCode, type Guest } from "./booth.ts";

const HERE = dirname(fileURLToPath(import.meta.url));
const PUBLIC = join(HERE, "public");
const FONTS = resolve(HERE, "../../assets/fonts");
const MAX_BODY = 8 * 1024 * 1024;
/** The wall shows at most this many loops, newest first. */
export const WALL_SIZE = 24;

export interface ServerOptions {
  /** Let other devices on the network open the wall. */
  wallLan?: boolean;
  /** Require this PIN on the operator API. */
  operatorPin?: string;
}

export function createApp(booth: Booth, opts: ServerOptions = {}) {
  const pin = opts.operatorPin?.trim() || "";

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", "http://localhost");
    const path = url.pathname;
    const method = req.method ?? "GET";
    const local = isLoopback(req.socket.remoteAddress) && isLocalHost(req.headers.host);

    // Routes other devices may use when the wall is shared on the network.
    const wallRoute = method === "GET" && (
      path === "/wall" || path === "/wall.js" || path === "/styles.css" || path.startsWith("/fonts/") || path === "/api/wall" ||
      /^\/media\/guests\/[0-9a-f]{8}\/(loop\.mp4|poster\.jpg)$/.test(path)
    );
    if (!local && !(opts.wallLan && wallRoute)) {
      return json(res, 403, { error: opts.wallLan ? "Only the wall is shared on the network. Open the kiosk on the booth machine." : "Open the booth at http://localhost." });
    }
    if (method === "POST") {
      const origin = req.headers.origin;
      if (origin && originHost(origin) !== req.headers.host) return json(res, 403, { error: "Requests from other sites are refused." });
      if (!/^application\/json\b/i.test(req.headers["content-type"] ?? "")) return json(res, 415, { error: "Send JSON with Content-Type: application/json." });
    }

    // Pages and their files.
    if (method === "GET") {
      const page = { "/": "kiosk.html", "/index.html": "kiosk.html", "/wall": "wall.html", "/operator": "operator.html" }[path];
      if (page) return sendFile(res, join(PUBLIC, page));
      const asset = path.match(/^\/(kiosk\.js|wall\.js|operator\.js|styles\.css)$/);
      if (asset) return sendFile(res, join(PUBLIC, asset[1]!));
      const font = path.match(/^\/fonts\/(bricolage-(?:400|600)\.woff2)$/);
      if (font) return sendFile(res, join(FONTS, font[1]!));
    }

    if (method === "GET" && path === "/api/config") {
      return json(res, 200, {
        styles: STYLES.filter((s) => booth.state.styles.includes(s.id)).map(({ id, label }) => ({ id, label })),
        duration: booth.state.duration,
        perClipUsd: booth.perClipUsd,
        offline: booth.state.offline,
        pinRequired: !!pin,
        accepting: !booth.state.paused && !booth.state.stopped,
      });
    }

    if (method === "POST" && path === "/api/guests") {
      const body = await readJson(req);
      if (body.consent !== true) throw new BoothError("The guest has to agree before the photo is sent.");
      if (booth.state.paused || booth.state.stopped) throw new BoothError("The booth is paused for a moment. Ask the host, then try again.");
      const photo = parseJpegDataUrl(body.photo);
      const guest = await booth.addGuest(photo, String(body.style ?? ""));
      return json(res, 201, { code: formatCode(guest.code), waitS: Math.round(20 + waitingAhead(booth, guest) * 8) });
    }

    if (method === "POST" && path === "/api/remove") {
      const body = await readJson(req);
      const removed = await booth.removeByCode(String(body.code ?? ""));
      return json(res, removed ? 200 : 404, removed ? { removed: true } : { error: "No loop with that code. Check the letters, or ask the host." });
    }

    if (method === "GET" && path === "/api/wall") {
      const tiles = booth.state.guests
        .filter((g) => !g.removed && g.status !== "failed")
        .sort((a, b) => b.created_at.localeCompare(a.created_at))
        .slice(0, WALL_SIZE)
        .map((g) => ({
          id: g.id,
          ready: g.status === "done" && !!g.loop,
          loop: g.status === "done" && g.loop ? `/media/guests/${g.id}/loop.mp4` : null,
          poster: g.poster ? `/media/guests/${g.id}/poster.jpg` : null,
        }));
      return json(res, 200, { tiles, offline: booth.state.offline });
    }

    if (path.startsWith("/api/operator")) {
      if (pin && !samePin(String(req.headers["x-operator-pin"] ?? ""), pin)) return json(res, 401, { error: "Enter the operator PIN." });
      if (method === "GET" && path === "/api/operator") return json(res, 200, operatorView(booth));
      if (method === "POST") {
        const body = await readJson(req);
        switch (path) {
          case "/api/operator/pause":
            await booth.setPaused(body.paused === true);
            break;
          case "/api/operator/resume-submits":
            await booth.clearStop();
            break;
          case "/api/operator/styles":
            await booth.setStyles(Array.isArray(body.ids) ? body.ids.map(String) : []);
            break;
          case "/api/operator/remove":
            if (!(await booth.removeById(String(body.id ?? "")))) return json(res, 404, { error: "No such guest." });
            break;
          case "/api/operator/end": {
            if (body.confirm !== "END") throw new BoothError('Send { "confirm": "END" } to delete every photo and loop.');
            const ended = await booth.endEvent();
            return json(res, 200, { ...operatorView(booth), ended });
          }
          default:
            return json(res, 404, { error: "Not found." });
        }
        return json(res, 200, operatorView(booth));
      }
    }

    const media = path.match(/^\/media\/guests\/([0-9a-f]{8})\/(loop\.mp4|poster\.jpg|photo\.jpg)$/);
    if (method === "GET" && media) {
      const guest = booth.state.guests.find((g) => g.id === media[1]);
      if (!guest || guest.removed) return json(res, 404, { error: "Not found." });
      const file = media[2] === "loop.mp4" ? guest.loop : media[2] === "poster.jpg" ? guest.poster : guest.photo;
      if (!file) return json(res, 404, { error: "Not found." });
      return sendFile(res, join(booth.dir(guest), file), req.headers.range);
    }

    return json(res, 404, { error: "Not found." });
  }

  return createServer((req, res) => {
    handle(req, res).catch((err: unknown) => {
      const status = err instanceof BadRequest || err instanceof BoothError ? 400 : 500;
      if (status === 500) console.error(err);
      json(res, status, { error: (err as Error).message });
    });
  });
}

/** What the operator page shows. Removal codes stay on the kiosk and are never listed here. */
export function operatorView(booth: Booth) {
  const s = booth.state;
  return {
    id: s.id,
    created_at: s.created_at,
    offline: s.offline,
    duration: s.duration,
    resolution: s.resolution,
    paused: s.paused,
    stopped: s.stopped,
    concurrency: CONCURRENCY,
    styles: STYLES.map(({ id, label }) => ({ id, label, on: s.styles.includes(id) })),
    bill: booth.bill(),
    guests: [...s.guests].reverse().map((g: Guest) => ({
      id: g.id,
      created_at: g.created_at,
      style: g.style,
      status: g.status,
      removed: !!g.removed,
      cost_usd: g.cost_usd ?? null,
      cost_estimated: !!g.cost_estimated,
      wall_time_s: g.wall_time_s ?? null,
      error: g.error ?? null,
      poster: g.poster ? `/media/guests/${g.id}/poster.jpg` : null,
    })),
  };
}

/** Guests still waiting to be sent ahead of this one, for the kiosk's time estimate. */
function waitingAhead(booth: Booth, guest: Guest): number {
  const waiting = booth.state.guests.filter((g) => g.status === "planned" && !g.removed);
  return Math.max(0, waiting.indexOf(guest) - (CONCURRENCY - 1));
}

class BadRequest extends Error {}

function samePin(given: string, pin: string): boolean {
  const a = Buffer.from(given);
  const b = Buffer.from(pin);
  return a.length === b.length && timingSafeEqual(a, b);
}

function isLoopback(addr: string | undefined): boolean {
  return !!addr && (addr === "127.0.0.1" || addr === "::1" || addr === "::ffff:127.0.0.1");
}

function originHost(origin: string): string | null {
  try {
    return new URL(origin).host;
  } catch {
    return null;
  }
}

function isLocalHost(host: string | undefined): boolean {
  return !!host && /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i.test(host);
}

function parseJpegDataUrl(value: unknown): Uint8Array {
  const m = typeof value === "string" ? value.match(/^data:image\/jpeg;base64,([A-Za-z0-9+/=]+)$/) : null;
  if (!m) throw new BadRequest("Send the photo as a JPEG data URL.");
  return new Uint8Array(Buffer.from(m[1]!, "base64"));
}

async function readJson(req: IncomingMessage): Promise<Record<string, any>> {
  const chunks: Buffer[] = [];
  let size = 0;
  for await (const chunk of req) {
    size += (chunk as Buffer).length;
    if (size > MAX_BODY) throw new BadRequest("The photo is too large.");
    chunks.push(chunk as Buffer);
  }
  if (size === 0) return {};
  try {
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } catch {
    throw new BadRequest("The request body is not valid JSON.");
  }
}

function json(res: ServerResponse, status: number, data: unknown) {
  if (res.headersSent) return res.end();
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8", "Cache-Control": "no-store" });
  res.end(JSON.stringify(data));
}

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".mp4": "video/mp4",
  ".jpg": "image/jpeg",
  ".woff2": "font/woff2",
};

async function sendFile(res: ServerResponse, file: string, range?: string) {
  if (!existsSync(file)) return json(res, 404, { error: "Not found." });
  const { size } = await stat(file);
  const type = TYPES[extname(file)] ?? "application/octet-stream";
  const r = range?.match(/^bytes=(\d*)-(\d*)$/);
  if (r && size > 0) {
    // Safari will not play a video without byte ranges.
    let start = r[1] ? Number(r[1]) : size - Number(r[2]);
    const end = r[1] && r[2] ? Math.min(Number(r[2]), size - 1) : size - 1;
    if (!r[1]) start = Math.max(0, start);
    if (start > end || start >= size) {
      res.writeHead(416, { "Content-Range": `bytes */${size}` });
      return res.end();
    }
    res.writeHead(206, { "Content-Type": type, "Content-Length": end - start + 1, "Content-Range": `bytes ${start}-${end}/${size}`, "Accept-Ranges": "bytes" });
    return createReadStream(file, { start, end }).pipe(res);
  }
  if (type.startsWith("text/")) {
    res.writeHead(200, { "Content-Type": type, "Cache-Control": "no-cache" });
    return res.end(await readFile(file));
  }
  res.writeHead(200, { "Content-Type": type, "Content-Length": size, "Accept-Ranges": "bytes", "Cache-Control": "no-store" });
  createReadStream(file).pipe(res);
}
