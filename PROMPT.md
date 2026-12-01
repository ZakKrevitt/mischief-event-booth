# Copy for AI

Paste this into your coding agent.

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
