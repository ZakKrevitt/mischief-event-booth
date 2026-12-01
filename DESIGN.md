# DESIGN.md

## Surface briefs

| Page | Visitor mode | Goal |
| --- | --- | --- |
| Kiosk | Operate | A guest agrees, takes a photo, picks a style and leaves with a code, in under a minute, standing up. |
| Wall | Experience | Everyone sees the loops play; new ones land without disturbing the rest. |
| Operator | Operate | The host sees the bill and what is in flight, and can pause, remove or end. |

- Visual direction: a candy-shop storybook. Pastel ground, one confident red for the action, cobalt for the chosen style and focus. The wall goes dark so the loops are the only colour.
- Intensity: playful but quiet. Big type and big targets on the kiosk; no decoration.
- Signature move: the kiosk's huge removal code, set like a ticket number, and loops that land on the wall with a short settle.

These were chosen by the builder from the brief, not picked by the owner. Change them here first if the direction changes.

## System

| Token | Value | Use |
| --- | --- | --- |
| `--ground` | `#f6e3e6` | Kiosk and operator ground |
| `--surface` | `#fffaf4` | Style pills, inputs, bill cells |
| `--line` | `#e2c6cc` | Dividers, quiet buttons |
| `--ink` | `#2a1c22` | Text |
| `--ink-2` | `#66505a` | Secondary text |
| `--red` | `#c8302a` | Primary action |
| `--cobalt` | `#2343c2` | Chosen style, focus ring |
| `--bad` | `#a3221c` | Errors, stop banner, remove |
| `--night` | `#141118` | Wall ground |

- Type: Bricolage Grotesque, bundled in `assets/fonts` (400 and 600), upright only. Tabular numerals for codes and costs.
- Components: native HTML controls (button, radio, checkbox, table, form). The kit has no framework and no runtime dependencies by design; native elements keep their accessibility.

## Screen specs

Kiosk
- Primary action per step, always the large red button: "I agree, open the camera", "Take photo", "Send to the wall", "Done", "Remove it". The quiet button beside it goes back.
- Decision order: consent, camera, style, code.
- States: consent; camera blocked or missing (says how to allow it); countdown; review with the operator's styles; sending; sent (code and wait); booth paused (says ask the host); queue full; remove by code (done or not found). Resets to consent after 60 s idle.

Wall
- States: empty ("Moving portraits from the booth appear here."), rendering placeholder, playing, offline-mock note. Grid of 16:9 tiles: 1, 2, 3, 4, then 6 across, newest first, at most 24.
- Reduced motion: loops do not autoplay and tiles do not animate in.

Operator
- Primary action: "Pause new photos" (top bar). End the event sits last, behind a second confirm.
- States: PIN required; running; paused; stopped by the guard (banner with the reason and "Resume sending"); guest rows planned, sending, done, failed (with the error), removed while in flight.
