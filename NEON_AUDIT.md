# Neon audit fixes, 2 December 2026

These fixes preserve the committed demo media and existing saved outputs. No paid provider calls were made during verification.

| Finding | Frequency (1–10) | Impact (1–10) | Score | Finding addressed |
| --- | --- | --- | --- | --- |
| 72 | 4 | 8 | 32 | endEvent() only checks this.inFlight.size > 0 and misses submitted jobs waiting in this.cooling, allowing paid jobs at OpenRouter to be orphaned. |
| 73 | 4 | 8 | 32 | remove() only checks this.inFlight.has(guest.id) and immediately forgets a submitted guest that is in this.cooling, orphaning the paid job and dropping its cost from the bill. |

Verification: 59 offline tests passed; TypeScript typecheck passed. Tests use local fixtures or mocked provider responses. Existing demo artifacts are unchanged.
