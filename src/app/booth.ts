/**
 * The booth: a queue of guests, each a photo and a motion style, made into 3 s loops for
 * the wall, at most three at a time.
 *
 * Everything lives in media/event/:
 *   event.json                 the event: settings, pause, stop reason, every guest's state and cost
 *   guests/<id>/photo.jpg      the photo the guest took and agreed to send
 *   guests/<id>/clips/<id>.mp4 the raw mischief clip
 *   guests/<id>/loop.mp4       the ping-pong loop the wall plays, and poster.jpg
 *
 * A guest is a job cell (src/app/jobs.ts): planned -> submitted -> done | failed. event.json
 * is written after every change, so after a crash or a dropped connection the booth restarts,
 * polls every submitted job again (free) and loses nothing it paid for. Signed download URLs
 * are never stored: only the job id and its polling URL.
 *
 * Removing a guest deletes their photo at once, and their clip as soon as it exists. Ending
 * the event deletes every guest's files.
 */

import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { randomBytes, randomInt } from "node:crypto";
import { MISCHIEF_MODEL, createBatchGuard, estimateCostUsd, sniffMime, type ClientOptions, type Duration, type Resolution } from "../mischief.ts";
import { processCell, round, stopReason, totals, type BatchGuard, type Engine, type JobCell } from "./jobs.ts";
import { DEFAULT_STYLES, STYLES, findStyle } from "./styles.ts";
import { makeLoop, poster } from "./media.ts";

export const CONCURRENCY = 3;
/** New guests are refused while this many are still waiting to be sent. */
export const MAX_WAITING = 20;
const CODE_ALPHABET = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";

export interface Guest extends JobCell {
  /** What the guest types to remove their loop. Shown once, on the kiosk. */
  code: string;
  style: string;
  created_at: string;
  photo: string;
  loop?: string;
  poster?: string;
  /** Removed by the guest while their job was at OpenRouter: delete everything when it lands. */
  removed?: boolean;
}

export interface EventState {
  id: string;
  model: string;
  created_at: string;
  duration: Duration;
  resolution: Resolution;
  /** Style ids the kiosk offers. */
  styles: string[];
  /** The operator paused new submits. Jobs already at OpenRouter are still collected. */
  paused: boolean;
  /** Why the batch guard stopped new submits (bad key, no credits, outage), or null. */
  stopped: string | null;
  /** True when clips are free offline placeholders. */
  offline: boolean;
  guests: Guest[];
  /** Guests removed so far, and what they cost, so the event's bill stays whole. */
  removed: { count: number; spent_usd: number };
}

export interface BoothOptions {
  engine?: Engine;
  client?: ClientOptions;
  offline?: boolean;
  duration?: Duration;
  resolution?: Resolution;
  /** Called after every saved change. */
  onChange?: () => void;
  /** How long to wait before polling a job again after a poll gave up (timeout, 5xx, network). Default 30 s. */
  retryMs?: number;
  /** Make loops with ffmpeg. Tests without ffmpeg turn it off; the wall then plays the raw clip. */
  loops?: boolean;
}

export class Booth {
  private saving: Promise<void> = Promise.resolve();
  private inFlight = new Set<string>();
  /** Submitted guests whose last poll gave up, waiting out retryMs before the next (free) poll. */
  private cooling = new Set<string>();
  private guard: BatchGuard = createBatchGuard();
  private idleWaiters: (() => void)[] = [];

  private constructor(readonly root: string, readonly state: EventState, private opts: BoothOptions) {}

  /** Opens the event in root (or starts one), then resumes any job left at OpenRouter. */
  static async open(root: string, opts: BoothOptions = {}): Promise<Booth> {
    const file = join(root, "event.json");
    let state: EventState;
    if (existsSync(file)) {
      state = JSON.parse(await readFile(file, "utf8")) as EventState;
      if (state.offline !== (opts.offline ?? false)) {
        throw new Error(`${root} holds a${state.offline ? "n offline" : " real"} event. End it from the operator page (or delete ${root}) before starting a${opts.offline ? "n offline" : " real"} one.`);
      }
    } else {
      state = newEvent(opts);
    }
    const booth = new Booth(root, state, opts);
    await mkdir(join(root, "guests"), { recursive: true });
    // One process owns an event: two would overwrite each other's event.json.
    const lock = join(root, "booth.pid");
    if (existsSync(lock)) {
      const pid = Number(await readFile(lock, "utf8"));
      if (otherProcessAlive(pid)) throw new BoothError(`The booth in ${root} is already running (process ${pid}). Stop it first, or use that one.`);
    }
    await writeFile(lock, String(process.pid));
    await booth.save();
    booth.pump();
    return booth;
  }

  get perClipUsd(): number {
    return estimateCostUsd(this.state.duration, this.state.resolution);
  }

  /** Adds a guest who agreed on the kiosk. Returns their removal code. */
  async addGuest(photo: Uint8Array, styleId: string): Promise<Guest> {
    if (!this.state.styles.includes(styleId) || !findStyle(styleId)) throw new BoothError(`"${styleId}" is not one of this event's styles.`);
    if (photo.byteLength === 0) throw new BoothError("The photo is empty.");
    let mime: string;
    try {
      mime = sniffMime(photo);
    } catch {
      throw new BoothError("The photo must be a JPEG, PNG or WebP.");
    }
    if (mime !== "image/jpeg") throw new BoothError("The kiosk sends JPEG photos.");
    const waiting = this.state.guests.filter((g) => g.status === "planned").length;
    if (waiting >= MAX_WAITING) throw new BoothError("The wall has a queue right now. Try again in a minute.");

    const id = randomBytes(4).toString("hex");
    const guest: Guest = {
      id,
      code: this.newCode(),
      style: styleId,
      prompt: findStyle(styleId)!.prompt,
      status: "planned",
      created_at: new Date().toISOString(),
      photo: "photo.jpg",
    };
    await mkdir(this.dir(guest), { recursive: true });
    await writeFile(join(this.dir(guest), guest.photo), photo);
    this.state.guests.push(guest);
    await this.save();
    this.pump();
    return guest;
  }

  /** Removes a guest by their code. Their photo goes at once; an in-flight clip is deleted when it lands. */
  async removeByCode(code: string): Promise<boolean> {
    const clean = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
    const guest = this.state.guests.find((g) => g.code === clean && !g.removed);
    if (!guest) return false;
    await this.remove(guest);
    return true;
  }

  /** Removes a guest by id (the operator's remove button). */
  async removeById(id: string): Promise<boolean> {
    const guest = this.state.guests.find((g) => g.id === id && !g.removed);
    if (!guest) return false;
    await this.remove(guest);
    return true;
  }

  private async remove(guest: Guest): Promise<void> {
    if (this.inFlight.has(guest.id) || guest.status === "submitted") {
      // The job is at OpenRouter (or being sent): keep the record so its cost is counted. Once
      // the submit is done the photo is no longer needed and goes now; a photo still being
      // uploaded goes with everything else the moment the submit returns.
      guest.removed = true;
      if (guest.status === "submitted") await rm(join(this.dir(guest), guest.photo), { force: true });
      await this.save();
      return;
    }
    await this.forget(guest);
  }

  private async forget(guest: Guest): Promise<void> {
    await rm(this.dir(guest), { recursive: true, force: true });
    this.state.guests = this.state.guests.filter((g) => g !== guest);
    this.state.removed.count += 1;
    this.state.removed.spent_usd = round(this.state.removed.spent_usd + (guest.status === "done" || guest.status === "failed" ? guest.cost_usd ?? 0 : 0));
    await this.save();
  }

  async setPaused(paused: boolean): Promise<void> {
    this.state.paused = paused;
    await this.save();
    this.pump();
  }

  /** Clears a batch-guard stop after the operator fixed the cause (new key, credits, outage over). */
  async clearStop(): Promise<void> {
    this.state.stopped = null;
    this.guard = createBatchGuard();
    await this.save();
    this.pump();
  }

  async setStyles(ids: string[]): Promise<void> {
    const valid = STYLES.map((s) => s.id).filter((id) => ids.includes(id));
    if (valid.length === 0) throw new BoothError("Keep at least one style on.");
    this.state.styles = valid;
    await this.save();
  }

  /**
   * Ends the event: deletes every guest's photo and loop and starts a fresh event. Refused
   * while jobs are at OpenRouter, so a paid clip is never orphaned mid-flight.
   */
  async endEvent(): Promise<{ deleted: number; spentUsd: number }> {
    const pending = this.state.guests.filter((g) => g.status === "submitted" || this.inFlight.has(g.id)).length;
    if (pending > 0) throw new BoothError(`${pending} clips are still at OpenRouter. Pause, wait for them to land, then end the event.`);
    const bill = this.bill();
    const deleted = this.state.guests.length;
    await rm(join(this.root, "guests"), { recursive: true, force: true });
    await mkdir(join(this.root, "guests"), { recursive: true });
    Object.assign(this.state, newEvent({ ...this.opts, duration: this.state.duration, resolution: this.state.resolution }), { styles: this.state.styles });
    this.guard = createBatchGuard();
    await this.save();
    return { deleted, spentUsd: bill.spentUsd };
  }

  /** Starts jobs while there is room: submitted guests first (polling is free), then planned ones unless paused or stopped. */
  pump(): void {
    const free = () => CONCURRENCY - this.inFlight.size;
    const resumable = this.state.guests.filter((g) => g.status === "submitted" && !this.inFlight.has(g.id) && !this.cooling.has(g.id));
    const ready = this.state.paused || this.state.stopped ? [] : this.state.guests.filter((g) => g.status === "planned" && !g.removed && !this.inFlight.has(g.id));
    for (const g of [...resumable, ...ready]) {
      if (free() <= 0) break;
      this.inFlight.add(g.id);
      void this.work(g).finally(() => {
        this.inFlight.delete(g.id);
        if (g.status === "submitted") {
          // Still at OpenRouter: poll it again later instead of in a tight loop.
          this.cooling.add(g.id);
          setTimeout(() => {
            this.cooling.delete(g.id);
            this.pump();
          }, this.opts.retryMs ?? 30_000).unref();
        }
        this.pump();
        if (this.inFlight.size === 0) this.idleWaiters.splice(0).forEach((r) => r());
      });
    }
  }

  /** Resolves when nothing is in flight. For the CLI and tests. */
  idle(): Promise<void> {
    if (this.inFlight.size === 0) return Promise.resolve();
    return new Promise((r) => this.idleWaiters.push(r));
  }

  private async work(guest: Guest): Promise<void> {
    const dir = this.dir(guest);
    const engine = this.opts.engine;
    await processCell(guest, {
      dir,
      image: join(dir, guest.photo),
      settings: this.state,
      save: () => this.save(),
      engine,
      client: this.opts.client,
      guard: {
        succeeded: () => this.guard.succeeded(),
        failed: (err) => {
          const stop = this.guard.failed(err);
          if (stop && !this.state.stopped) this.state.stopped = stopReason(err);
          return stop;
        },
        get stopped() {
          return false;
        },
      },
    });
    // A submit rejected with a 4xx comes back planned. Sending the same photo again would be
    // rejected again, so the guest fails (free), unless the guard stopped the booth (bad key,
    // no credits): then it waits, planned, for the operator to fix that and resume.
    if (guest.status === "planned" && !this.state.stopped) {
      Object.assign(guest, { status: "failed", cost_usd: 0, cost_estimated: false });
      await this.save();
    }
    if (guest.removed) {
      // Still at OpenRouter: a later pump collects it (it was paid for), then it is deleted.
      if (guest.status !== "submitted") await this.forget(guest);
      else await rm(join(dir, guest.photo), { force: true });
      return;
    }
    if (guest.status === "done" && guest.clip) {
      try {
        if (this.opts.loops !== false) {
          makeLoop(join(dir, guest.clip), join(dir, "loop.mp4"), "pingpong");
          poster(join(dir, guest.clip), join(dir, "poster.jpg"), 0, 640);
          Object.assign(guest, { loop: "loop.mp4", poster: "poster.jpg" });
        } else {
          guest.loop = guest.clip;
        }
      } catch (err) {
        // The raw clip still plays; it just jumps at the end.
        guest.loop = guest.clip;
        console.error(`Loop for guest ${guest.id} failed: ${(err as Error).message.split("\n")[0]}`);
      }
      await this.save();
    }
  }

  /** What the event has cost: done and failed guests, plus removed ones, plus jobs still at OpenRouter. */
  bill() {
    const t = totals(this.state.guests, this.state);
    return {
      ...t,
      spentUsd: round(t.spentUsd + this.state.removed.spent_usd),
      removed: this.state.removed.count,
      inFlight: this.inFlight.size,
      perClipUsd: this.perClipUsd,
    };
  }

  dir(guest: Pick<Guest, "id">): string {
    if (!/^[0-9a-f]{8}$/.test(guest.id)) throw new Error(`Bad guest id: ${guest.id}`);
    return join(this.root, "guests", guest.id);
  }

  private newCode(): string {
    for (;;) {
      const code = Array.from({ length: 6 }, () => CODE_ALPHABET[randomInt(CODE_ALPHABET.length)]).join("");
      if (!this.state.guests.some((g) => g.code === code)) return code;
    }
  }

  /** Atomic, chained writes: concurrent jobs never interleave or land out of order. */
  save(): Promise<void> {
    const file = join(this.root, "event.json");
    const write = async () => {
      const tmp = `${file}.${process.pid}.tmp`;
      await writeFile(tmp, JSON.stringify(this.state, null, 2) + "\n");
      await rename(tmp, file);
      this.opts.onChange?.();
    };
    this.saving = this.saving.then(write, write);
    return this.saving;
  }
}

export class BoothError extends Error {}

/** True when another live process has this pid (EPERM means it exists but belongs to someone else). */
function otherProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0 || pid === process.pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return (err as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** A code shown to guests as ABC-123. */
export function formatCode(code: string): string {
  return `${code.slice(0, 3)}-${code.slice(3)}`;
}

function newEvent(opts: BoothOptions): EventState {
  return {
    id: randomBytes(3).toString("hex"),
    model: MISCHIEF_MODEL,
    created_at: new Date().toISOString(),
    duration: opts.duration ?? 3,
    resolution: opts.resolution ?? "480p",
    styles: [...DEFAULT_STYLES],
    paused: false,
    stopped: null,
    offline: opts.offline ?? false,
    guests: [],
    removed: { count: 0, spent_usd: 0 },
  };
}
