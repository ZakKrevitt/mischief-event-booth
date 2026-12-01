# mischief-event-booth

A photo booth for a party or an event: a guest agrees, takes a photo at the kiosk, picks how it should move, and about 20 seconds later a 3 second loop of their photo plays on a big screen wall. The operator page shows what the event has cost so far, and every guest gets a code to take their loop off the wall. Built on [tbc/mischief-1](https://openrouter.ai/tbc/mischief-1) through OpenRouter.

![A fluffy pink robot with camera-lens eyes and a blue bow tie stands in a pastel storybook street while confetti drifts past, in a 6 second ping-pong loop](media/sample/robot-guest-confetti.gif)

The stand-in guest above is a generated robot ([still](samples/robot-guest.jpg), made with `npm run still`), sent through the booth's queue with `npm run test-run -- samples/robot-guest.jpg --style confetti --sample`: one 3 s 480p clip for $0.015, made into a ping-pong loop.

## Copy for AI

```text
Build an event booth in this project using tbc/mischief-1 on OpenRouter: a guest takes a photo
at a kiosk, picks one of a few motion styles, and a 3 s loop of their photo appears on a big
screen wall about 20 seconds later.
Use https://github.com/ZakKrevitt/mischief-event-booth as the reference implementation,
especially src/mischief.ts (copy it in as-is), src/app/booth.ts, src/app/jobs.ts,
src/app/server.ts and AGENTS.md.
Consent first: the kiosk shows what happens to the photo (sent to OpenRouter and its video
provider, shown on the wall, deleted after the event) and needs a tap to agree before the
camera opens. Only the person in front of the kiosk can be photographed; no uploads from a
camera roll. Give each guest a short code to remove their loop from the wall at any time.
Framing: capture the camera at 16:9 landscape (mischief center-crops anything else), with an
on-screen guide that keeps faces in the middle. Send a 1280x720 JPEG.
Prompts: 4 to 6 friendly styles the operator turns on and off (wave and smile, confetti,
slow orbit, breeze). Keep motion small around faces and the camera still.
Wall: a grid of ping-pong loops (mischief has no last_frame) that adds each new one as it
lands, with a placeholder while it renders, newest first.
Operator page: the event's cost so far, clips in flight (at most 3), pause, styles, remove a
guest, and end the event (deletes every photo and loop). Stop new submits when
createBatchGuard from src/mischief.ts says so (bad key, no credits, or an outage), show why,
and let the operator resume once it is fixed.
Network: a guest is a job with explicit states (planned, submitted, done, failed) saved to
disk after every change, so a dropped connection or a restart polls the same job again
instead of paying twice. Never keep the signed OpenRouter URLs.
Security: the kiosk, operator page and every write answer only this machine (loopback address
and a localhost Host header); other devices may see only the wall. Optional operator PIN.
mischief limits: image to video only, every clip needs a start image AND a prompt. 16:9 only,
3 or 5 s, 480p (832x480) or 720p (1280x720), 16 fps, no audio, seed not repeatable.
The API is async: POST /api/v1/videos, poll the polling_url until completed, then download
/api/v1/videos/{id}/content?index=0. Read the key from OPENROUTER_API_KEY in .env, server side
only. Show the cost and wall time of every clip. Never retry a submit automatically: each
submit is a paid generation.
```

## Quickstart

Needs Node 20.12 or newer, ffmpeg (for the loops), a webcam and a browser on the booth machine.

```bash
git clone https://github.com/ZakKrevitt/mischief-event-booth && cd mischief-event-booth
npm install
npm run dev:mock        # no key, nothing sent: placeholder loops, so you can try every screen
cp .env.example .env    # then paste your key from openrouter.ai/settings/keys
npm run dev             # the real booth
```

Then, on the booth machine:

- http://localhost:3000 is the kiosk. Put it on the screen the guests touch, full screen.
- http://localhost:3000/wall is the wall. Put it on the big screen.
- http://localhost:3000/operator is for you: the bill, clips in flight, pause new photos, styles, remove, end the event.

Test it before guests arrive with a stand-in photo, never a guest's:

```bash
npm run test-run -- samples/robot-guest.jpg --mock             # free: the whole path with a placeholder clip
npm run test-run -- samples/robot-guest.jpg --style confetti   # one real clip, $0.015
```

No stand-in photo? `npm run still -- --name robot-guest --prompt-file prompts/robot-guest.txt` makes a fluffy robot guest with an image model (one paid call, roughly $0.15) and saves it in `samples/` as whatever format the model returns.

## Settings

In `.env` (see `.env.example`):

| Setting | What it does |
| --- | --- |
| `OPENROUTER_API_KEY` | Your key. Read on the server only; the pages never see it. |
| `OPERATOR_PIN` | Asks for a PIN on the operator page, so a guest at the kiosk cannot pause the booth. |
| `WALL_LAN=1` | Lets other devices on the network open the wall, for a second screen or a projector on another laptop. The kiosk and operator page stay on the booth machine. |
| `PORT` | Default 3000. |

## What a guest sees

1. What happens to their photo, in five lines, and "I agree, open the camera". Nothing is captured before the tap.
2. The camera, mirrored like a selfie camera, with an oval guide and a 3, 2, 1 countdown.
3. Their photo and the styles the operator turned on: Wave and smile, Confetti, Slow orbit, Breeze, Party lights, Bubbles.
4. A code like `QPJ-X97` and a rough wait. Entering the code on the kiosk later deletes their photo and takes their loop off the wall.

The kiosk goes back to the start after a minute without a touch.

## What it costs

| Event | Clips | Cost |
| --- | --- | --- |
| 100 guests, 3 s at 480p (the default) | 100 | $1.50 |
| 300 guests, 3 s at 480p | 300 | $4.50 |
| 300 guests, 5 s at 720p | 300 | $15.00 |

The operator page shows the event's total as it grows: what OpenRouter reported for every finished clip, clips in flight, and removed guests' clips (they were paid for, so they stay on the bill). `npm run test-run` prints the cost and wall time of its clip.

## How it works

1. A guest is a job with one state: planned, submitted, done or failed (`src/app/jobs.ts`). The event, with every guest's state and cost, is saved to `media/event/event.json` after every change.
2. Three clips run at a time. Each job id is saved the moment it is submitted, so if the venue wifi drops or the laptop restarts, the booth polls the same jobs again for free.
3. A bad key, no credits or an outage stops new submits (the client's `createBatchGuard`). Guests already queued wait; the operator page says why and has "Resume sending".
4. Each clip becomes a ping-pong loop with ffmpeg, and the wall polls every 3 seconds, adding new loops without restarting the ones playing.
5. "End the event" on the operator page deletes every photo and loop and starts a fresh event.

[AGENTS.md](AGENTS.md) has the details and the API facts.

## When not to use it

mischief makes fast, cheap drafts: 16:9 only, 3 or 5 s, 480p or 720p, no audio, and faces can drift a little, more with big motion. That suits a party wall, not portraits a guest takes home. It needs the internet: each clip goes to OpenRouter and back. Real faces mean real responsibility: keep the consent screen, follow the venue's rules and check the video provider's terms for images of people.

## Layout

```text
src/mischief.ts        the shared mischief client (from mischief-template, unchanged)
src/app/jobs.ts        resumable jobs: planned, submitted, done, failed; batch guard; totals
src/app/booth.ts       the event: guests, the queue, removal, pause, end
src/app/styles.ts      the six motion styles
src/app/server.ts      pages and JSON API, and who may reach what
src/app/media.ts       ffmpeg: loops, posters, offline placeholders
src/app/still.ts       a stand-in guest photo from a prompt (image model on OpenRouter)
src/app/public/        kiosk, wall and operator pages
scripts/               test-run and still commands
prompts/               the prompt for the robot stand-in guest
AGENTS.md              for coding agents: API facts, states, privacy, how to extend
DESIGN.md              the pages' design brief
```

## Keys

The key lives only in `.env`, which git ignores. `npm install` turns on a pre-push hook that refuses to push anything that looks like a key, in the files or in history. Run it by hand with `npm run check-keys`. Guest photos and loops in `media/event/` are ignored by git too.

## License

MIT. The page font in `assets/fonts/` is Bricolage Grotesque under the SIL Open Font License (`assets/fonts/OFL.txt`).
