# AGENTS.md

Notes for coding agents working in this repo or copying the event booth into another project.

## What this repo is

A local web app on [tbc/mischief-1](https://openrouter.ai/tbc/mischief-1): a kiosk page where a guest agrees, takes a 16:9 photo and picks a motion style; a queue that sends at most three clips at a time; a wall page that plays the loops; and an operator page with the bill and the controls. No framework and no runtime dependencies: `node:http`, plain HTML, CSS and browser JavaScript, and ffmpeg for the loops.

```text
src/mischief.ts        shared client, copied unchanged from mischief-template
src/app/jobs.ts        processCell: the explicit job states, resume, billing rules, totals
src/app/booth.ts       Booth: event.json on disk, guests, the queue (pump), removal, pause, end, the lock
src/app/styles.ts      STYLES and DEFAULT_STYLES
src/app/server.ts      createApp: pages, JSON API, access rules
src/app/main.ts        loads .env, opens the event, starts the server
src/app/media.ts       ffmpeg helpers and the offline engine used by --mock
src/app/still.ts       stand-in guest photo from a prompt (google/gemini-3-pro-image-preview by default)
scripts/test-run.ts    one stand-in photo through the same queue, from the terminal
```

## The model, in short

The full table with sources is in [mischief-template's AGENTS.md](https://github.com/ZakKrevitt/mischief-template/blob/main/AGENTS.md). What matters here:

- Image and prompt are both required. Every guest sends their photo and their style's prompt.
- 16:9 only: 480p is 832x480, 720p is 1280x720, 16 fps. Anything else is center-cropped by the model, so the kiosk captures 16:9 and sends a 1280x720 JPEG.
- 3 or 5 s, no audio. Default here: 3 s at 480p.
- 16 to 27 s per clip in our runs. Three in flight.
- The seed is not deterministic. No `last_frame`, so loops are ping-pong.
- Outputs expire after about 24 hours; each clip is downloaded as soon as it finishes, and the signed URL is never stored.

## Prices for your own estimate

| What | Price |
| --- | --- |
| mischief clip, 480p | $0.005 per second ($0.015 for a default 3 s clip) |
| mischief clip, 720p | $0.01 per second |
| Stand-in photo from `npm run still` | about $0.15 per image on google/gemini-3-pro-image-preview (the reported cost is printed) |

## How a guest moves through the booth

Every guest is a job cell with one explicit state, saved in `media/event/event.json` after every change (temp file, then rename, writes chained so concurrent jobs never interleave):

| State | Meaning | What the booth does |
| --- | --- | --- |
| `planned` | photo saved, nothing sent | sends it when a slot is free, unless paused or stopped |
| `submitted` | a paid job exists; `job_id` and `polling_url` saved | polls it; after a restart, polls again, never resubmits |
| `done` | clip saved, loop made, cost and wall time recorded | shows it on the wall |
| `failed` | the job failed, the submit was rejected, or a submit got no answer | leaves it off the wall; the operator sees the error |

- A submit rejected with a 4xx is free. Sending the same photo again would be rejected again, so the guest fails at no cost, unless the batch guard stopped the booth (401, 402, 403): then every queued guest stays `planned` until the operator fixes the key or credits and presses "Resume sending".
- A submit that got a 5xx or network error may have started a job with no id we know, so the guest is `failed` at the price-table estimate with a pointer to https://openrouter.ai/activity. The bill counts it.
- After submit, only a terminal job state fails a guest. A job that failed before completing costs nothing; one that completed and then could not be downloaded (a 410, or any download error after its `expires_at`) was billed, so it keeps its reported cost (or the estimate, marked estimated). Any other poll error (timeout, 429, 5xx, network) leaves it `submitted`, and the booth polls it again 30 s later (`retryMs`).
- The guard stops new submits at the first 401, 402 or 403, after 3 submits in a row that failed with a 5xx, network error or 429, or after 5 submits that may have been billed.
- One process owns an event: `booth.pid` refuses a second live process on the same folder. A real event and a `--mock` one never share a folder.

## Privacy

- Nothing is captured before the guest taps "I agree". The camera is the only source: there is no upload button.
- Removing a guest (their code on the kiosk, or the operator's Remove) deletes their folder at once. If their clip is still at OpenRouter, the photo goes as soon as the submit has finished and the rest when the clip lands; the record stays only until then, so the paid clip is counted.
- "End the event" deletes every guest's folder. It is refused while clips are in flight, so nothing paid for lands after the event is gone.
- The operator view never lists removal codes; codes are shown once, on the kiosk. The wall API returns loop and poster URLs only.
- `media/event/` and `media/event-mock/` are ignored by git.

## Who can reach what

`src/app/server.ts` checks every request:

- The kiosk, the operator page and every POST need a loopback address and a `localhost` Host header (stops DNS rebinding). A POST from another site's Origin is refused, and only `application/json` is accepted, which a plain HTML form cannot send.
- With `WALL_LAN=1` the server binds to the network, and other devices may GET only `/wall`, its script, styles, fonts, `/api/wall` and finished loops and posters. Never photos.
- With `OPERATOR_PIN` set, every `/api/operator` call needs the `X-Operator-Pin` header (constant-time compare).

Keep all of these if you add a route.

## Rules

- Every submit is a paid generation. Never retry a submit automatically.
- Save the job id before doing anything else after a submit. Resuming never pays twice.
- Show the cost and wall time of every clip and the event's total. Mock events say so wherever a cost would show.
- The key comes from `OPENROUTER_API_KEY` in `.env`, server side only. `--mock` needs no key.
- `src/mischief.ts` is shared. Change it in mischief-template first, then copy it here byte for byte.
- Test with a stand-in photo (yourself, or a generated robot), never a guest's photo.

## Extending

- New styles: add to `STYLES` in `src/app/styles.ts`. Keep the camera still and the motion small around faces. Add the id to `DEFAULT_STYLES` to have it on for new events.
- 5 s or 720p: pass `duration` and `resolution` to `Booth.open` in `src/app/main.ts`. The kiosk's estimate and the bill follow.
- Printing or sharing a loop: add a route that serves `loop.mp4` by removal code, local only, and say so on the consent screen first.
- Run `npm test` (offline: a fake engine, no network, no ffmpeg needed) and `npm run typecheck` before pushing.

## What broke or surprised

- A poll that gave up (timeout or 5xx) went straight back into the queue and polled again in a tight loop. The booth now waits `retryMs` (30 s) before polling that job again.
- A Playwright click on a style pill hit the visually hidden radio input on top of it; tests check the radio itself.
- `fetch` cannot set the Host header, so the server tests use `node:http` directly.
