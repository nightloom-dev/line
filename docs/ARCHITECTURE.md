# Line: architecture map

Read this before opening code. Every file lives where this map says; if a new file has no place here, change the map first (in the same PR, approved by the owner of that area).

## Repo

```
apps/web/                  unwinned  browser app: screens, card library, OpenUI renderer
  src/main.tsx, main.css            entry (/gallery or the app), colours, base styles, page layout, the line motif
  src/cards/                         Offer, InfoRequest, Choice, DeadEnd, FactList, Receipt, Summary, Card (renders
                                     OpenUI Lang, emits taps, reads a finished card's props), Gallery (dev page
                                     with every card)
  src/screens/                       Mission (the plan, what Line knows, how Line will run the call, the limits,
                                     the user's bills and earlier calls; the sample missions and the sample
                                     user's bills and calls), LiveCall, Summary, Scout, Bills, Practice, App
                                     (Mission → Live call → Summary, or Mission → Scout → Live call, or
                                     Mission → Text), screens.css;
                                     TextThread (Text mode: SMS thread, offers as cards), FollowUp (email or
                                     letter from the Summary: preview, then send); Bills (the board: add, edit,
                                     remove, by promo end), billStore.ts (bills in localStorage under a
                                     versioned key, checked on read; days left; the Mission for a bill);
                                     Practice (the live-call screen against an AI operator, the result card,
                                     the share link and the read-only shared result); CallStage (on the
                                     live-call screen: you, the business and the line between as a field of
                                     streamlines, its pulse running from whoever speaks)
  src/call/                          client.ts: call socket client (sends `start` first); replays sample
                                     logs offline; samples/ (sample logs and a recorded practice, loaded
                                     with Vite ?raw, so they stay here)
  src/tools/                         client.ts: the one client for the tools API (unreachable vs. an error, the
                                     demo fallback, when a billed request repeats its request id); demo.ts:
                                     made-up data, labelled as demo, that stands in when the tools service is
                                     not running (development only: scout calls, texts, letter and email previews)
services/call/             naezo     process 1: Twilio call over ConversationRelay (Twilio does STT, TTS,
                                     end of turn, barge-in; we get text), call state machine, DTMF, web
                                     socket for the live call, practice mode; hosts brain. index.ts (routes),
                                     session.ts (one call), twilio.ts (REST, signature, TwiML; also
                                     SignalWire's Twilio-compatible API), signalwire.ts (SignalWire's
                                     media stream spoken as relay messages: ElevenLabs STT and TTS,
                                     barge-in), phone.html + voice.ts (the browser line: its page and
                                     Line's voice; voice.ts also speaks on the SignalWire line).
                                     docs/modules/call.md
services/speech/           naezo     library: streaming STT with end of turn, streaming TTS, hold phrase, barge-in
services/brain/            naezo     library: utterance → card (OpenUI Lang), tap → spoken line, red lines, disclosure,
                                     summary, and the practice operator until services/practice exists
                                     (API: docs/modules/brain.md)
services/practice/         naezo     library: AI operator with a hidden floor (text and voice)
services/tools/            unwinned  process 2: Monid client, lookup, leverage, statutes, scout calls, SMS,
                                     letters, email, receipts (source and cost)
packages/contract/         naezo     call events web ⇄ call (SPEC §4) incl. `start`, card props: types,
                                     validators. docs/modules/contract.md
packages/tools-api/        unwinned  tools HTTP API web ⇄ tools: request and response types, validators
docs/                      unwinned  SPEC, TASKS, this map
```

## Dependency rules

```
apps/web ──────► packages/contract
         └─────► packages/tools-api
services/call ─► services/speech, services/brain, services/practice, packages/contract
services/brain ► packages/contract
services/tools ► packages/tools-api
```

- Arrows point one way only. Nothing imports `apps/web`. The two processes never import each other: they meet only through `packages/*`.
- Each module has one entry, `src/index.ts`. Other modules import only that entry.
- No `utils/`, `helpers/`, `common/`, `shared/`. Code used by two modules belongs to the module that owns the idea, or to a `packages/*` contract.
- Secrets (Twilio, Monid, model keys) live only in services, read from the root `.env` (gitignored). The web bundle never sees a key: no `VITE_*` secrets.
- Checked by machine, not by memory: npm workspaces list each module's allowed dependencies, and `npm run check` runs dependency-cruiser with the rules above, plus `tsc` and the tests.

## Runtime

```
browser ── /ws/call/:id ────► services/call  ◄── /twiml, /status (HTTP), /relay (WS) ── Twilio
   │                              │ speech, brain, practice (in process)
   └──── /api/tools/* ────► services/tools ──► Monid (AgentLine, lookup, search, letters, email)
```

- Two Node processes. In development Vite proxies `/ws/call` to `services/call` (`CALL_PORT`, default 5303) and `/api/tools` to `services/tools` (`TOOLS_PORT`, default 5302); `npm run dev` at the root starts all three. Twilio reaches `services/call` directly through a tunnel at `PUBLIC_URL`; the call service refuses `/ws/call` from the tunnel.
- Without `?live`, `apps/web/src/call/` replays the sample logs, so the web never waits for telephony.

## Flows

- **Steered call:** web `POST /api/tools/mission` (leverage) → user taps Call → `start` (mission, red lines, phone) → `services/call` dials over Twilio REST → Twilio fetches `/twiml/:id` and opens `/relay/:id` (ConversationRelay) → each finished turn → brain → `card` event → user taps → `tap` → brain → the line goes back as text and Twilio speaks it.
- **Scout:** web `/api/tools/lookup` (places) → `/api/tools/scout` with place ids (the tools service dials only numbers its lookup listed) → Monid `place-calls` (up to 5) → polling `/api/tools/scout?calls=` → transcripts → comparison table → tap a row starts a steered call. `/api/tools/scout/stop` hangs one call up.
- **Text:** web → `/api/tools/sms` → Monid `send-messages`, then `list-messages` polling → the same cards. Until the brain takes texts, a fixed rule in `TextThread` turns a monthly price into an Offer card; other texts stay plain messages. A tap or a quick reply only drafts the text; only Send sends it, with a request id (one text per send, even when repeated).
- **Follow-up:** Summary → `/api/tools/email/preview` or `/letter/preview` → the user edits and approves → `/email/send` or `/letter/send` with a request id (a letter asks a second time) → receipt. In development without the tools service the preview is the labelled demo and sending is off.
- **Bills:** Mission → Bills (or `#bills`) ⇄ localStorage, nothing on a server → Renegotiate → the Mission built for that bill → the usual call → its Summary saves the new price and promo end back to the bill. The Mission lists the saved bills too (the sample user's until there are any), and a saved bill there opens its Mission.
- **Practice:** Mission "Practice first" (or `#practice`) → web → `/ws/call/:id` with `start` carrying a persona → `services/call` lets the brain play the operator instead of Twilio; the screen is the live-call screen. With `?live` the Practice screen sends that `start` with a persona built from the mission's plan (the floor, 62% of the price, is never shown); without it, the web replays the recorded practice log. The result card's share link, `/#practice-result?from=89&to=55&moves=3`, holds only the result; opening it shows the card read-only with "Try it yourself".

## Stack

TypeScript 6.0 (dependency-cruiser cannot read 7.0), Node 24, npm workspaces, Vite + React with the OpenUI React renderer (`@openuidev/react-lang`), vitest for units, Playwright for e2e. One `npm run check` before every PR; it runs each workspace's `typecheck` and `test` scripts, so every new module defines both. The `@openuidev/lang-core` install script (usage telemetry) is blocked in the root `package.json`.
