# Line: who builds what

Two owners, split 50/50 by effort. Where each file lives: [ARCHITECTURE.md](ARCHITECTURE.md). Estimates are agent-hours (ah) including review. Each owner changes only their own paths; changes in the other owner's area go through a task and a PR approved by that owner.

| Owner | Areas | Paths | Estimate |
| --- | --- | --- | --- |
| `naezo` | call, speech, brain, practice backend, contract | `services/call/`, `services/speech/`, `services/brain/`, `services/practice/`, `packages/contract/` | ~24 ah |
| `unwinned` | web, tools, scout, text, follow-up, bills | `apps/web/`, `services/tools/`, `packages/tools-api/`, `docs/` | ~24 ah |

Shared: root config, `package.json`, CI. The first PR that creates them is reviewed by both owners.

## naezo

| # | Task | Depends on | ah |
| --- | --- | --- | --- |
| N1 | Contract v0 (`packages/contract/`): event types from SPEC §4, runtime validators, sample event logs for the web to replay | — | 2 |
| N2 | Call service: outbound call via Twilio, Media Streams WebSocket, call state machine (dialing, menu, hold, human, ended), recording on/off | gate 1 | 5 |
| N3 | Speech: streaming STT with end-of-turn detection, streaming TTS into the call, hold phrase, barge-in | N2 | 6 |
| N4 | Brain: agent utterance → card in OpenUI Lang (fast model, slot templates per card type), tap → spoken line, red-line checks, AI disclosure | N1 | 5 |
| N5 | Phone menu navigation (DTMF, menu understanding) and join-the-call (browser mic into a conference) | N2 | 3 |
| N6 | Practice backend: AI operator persona with a hidden floor, text and voice; role-play operator line for rehearsals | N4 | 2 |
| N7 | Latency bench: 10 rehearsal calls, per-step timings vs. SPEC §5, report | N3, N4, N6 | 1 |

## unwinned

| # | Task | Depends on | ah |
| --- | --- | --- | --- |
| U1 | Web app skeleton with the OpenUI React renderer, our card library (Offer, Info request, Choice, Dead end, Fact list, Receipt) | — | 5 |
| U2 | Screens: Mission, Live call, Summary; WebSocket client replaying N1 sample logs until the call service is live | U1, N1 | 5 |
| U3 | Tools layer: Monid client, business lookup, leverage (web and Reddit search), statutes (Vaquill), receipts with source and cost | — | 4 |
| U4 | Scout mode: up to 5 parallel AgentLine calls via Monid, transcripts → comparison table, tap a row → steered call | U2, U3 | 4 |
| U5 | Text mode: SMS steering via Monid (send and poll messages), same cards | U2, U3 | 2 |
| U6 | Follow-up: letter preview and send (Lob), confirmation email (AgentMail) | U3 | 2 |
| U7 | Bills board and Practice UI with share card | U2, N6 | 2 |

## People (not agents)

| Who | What | When |
| --- | --- | --- |
| unwinned | Twilio account and a US number (gate 1), Monid account and key, model keys in `.env` | first |
| unwinned | Real call for the demo: pick a friendly business and a harmless question | before recording |
| Naezo | Voice for the role-play operator line, rehearsal runs with N7 | after N6 |
| Both | Review the contract (N1) before anyone builds against it | first |

## Order

1. N1 contract and U1 skeleton in parallel; U3 tools can start at once.
2. Gate 1 (telephony) and N2 call service; U2 screens against N1 sample logs.
3. N3 speech and N4 brain; U4 scout, U5 text, U6 follow-up.
4. N6 practice and N7 latency gate (SPEC §7); U7 bills and practice UI.
5. Demo recording per SPEC §8.

If gate 1 or the latency gate fails, the steered call is cut and the product ships with Scout, Text and Practice (U3–U7, N4, N6).
