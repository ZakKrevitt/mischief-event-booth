// A fake OpenRouter for the offline tests: no network, no key, nothing billed.
import type { VideoJob } from "../src/mischief.ts";
import type { Engine } from "../src/app/jobs.ts";

export const JPEG = new Uint8Array([0xff, 0xd8, 0xff, 0xe0, 0, 16, 74, 70, 73, 70]);
const job = (id: string): VideoJob => ({ id, polling_url: `https://openrouter.ai/api/v1/videos/${id}`, status: "pending" });

/** A fake engine. Polls wait on a gate when one is given, so tests can hold jobs in flight. */
export function fakeEngine(opts: { submit?: (n: number) => VideoJob | Error; poll?: (j: VideoJob) => VideoJob | Error; gate?: Promise<void> } = {}) {
  const calls = { submits: 0, polls: [] as string[], maxInFlight: 0, inFlight: 0 };
  const e: Engine = {
    async submit() {
      calls.submits += 1;
      const r = opts.submit ? opts.submit(calls.submits) : job(`j${calls.submits}`);
      if (r instanceof Error) throw r;
      return r;
    },
    async poll(j) {
      calls.polls.push(j.id);
      calls.inFlight += 1;
      calls.maxInFlight = Math.max(calls.maxInFlight, calls.inFlight);
      try {
        if (opts.gate) await opts.gate;
        const r = opts.poll ? opts.poll(j) : { ...j, status: "completed" as const, usage: { cost: 0.015 } };
        if (r instanceof Error) throw r;
        return r;
      } finally {
        calls.inFlight -= 1;
      }
    },
    async download() {
      return new Uint8Array([0, 0, 0, 24]);
    },
  };
  return { e, calls };
}

