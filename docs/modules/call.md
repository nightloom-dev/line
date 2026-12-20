# services/call

Process 1: the live call. The browser steers it over a WebSocket; Twilio [ConversationRelay](https://www.twilio.com/docs/voice/conversationrelay) does speech-to-text, text-to-speech, end of turn and barge-in, and talks to us in text. So on Twilio there is no audio in this service and no separate speech module. On SignalWire (`LINE_PHONE=signalwire`, [below](#the-signalwire-line)) the call's audio comes here, and `src/signalwire.ts` speaks the same relay messages for it. On Retell (`LINE_PHONE=retell`, [below](#the-retell-line)) Retell does all the speech and this service is the agent's custom LLM; `src/retell.ts` turns that socket into the same relay messages.

```sh
npm start     # http://127.0.0.1:5303 (CALL_PORT to change); reads the repo root .env
npm test      # vitest: fake Twilio, SignalWire and Retell REST, fake ConversationRelay client, fake SignalWire media
              # stream, ElevenLabs and Retell LLM sockets, scripted brain; no network
npm run retell:agent   # create (or, with RETELL_AGENT_ID, update) the Retell agent; prints its id
npm run rehearse       # a whole call with the real brain over a stand-in Retell (no phone): latency per turn, checks
```

## Routes

| Route | From | What |
| --- | --- | --- |
| `WS /ws/call/:id` | web (Vite proxy) | `start` first, then `tap`, `say`, `hangup`; contract events back. Accepted only with a loopback `Host`, a loopback `Origin` (or none) and no Cloudflare headers, so neither the public tunnel nor another page in the browser can start a call; in [public mode](#public-mode) also with `Origin` equal to `PUBLIC_ORIGIN`. |
| `POST /twiml/:id` | Twilio, when the call is answered | `X-Twilio-Signature` (or SignalWire's `X-SignalWire-Signature`) checked (403 if wrong), then `<Connect><ConversationRelay url="wss://<PUBLIC_URL host>/relay/:id" welcomeGreeting="<opening line>" welcomeGreetingInterruptible="none" dtmfDetection="true" partialPrompts="true" reportInputDuringAgentSpeech="any" elevenlabsTextNormalization="on"/></Connect>`. Default STT and TTS providers; what the other side says over Line is still reported, and amounts are read out as words. |
| `POST /status/:id` | Twilio status callback | signature checked; `completed`, `busy`, `failed`, `no-answer`, `canceled` end the call. |
| `WS /relay/:id` | Twilio ConversationRelay, or SignalWire's media stream | only for a call this service placed and whose TwiML Twilio fetched, one relay per call. Call ids are UUIDs; other ids get 404 on every route. |
| `WS /retell/llm/:retellCallId` | Retell, when the call starts | only for a call this service placed through Retell under that id, one socket per call. |
| `GET /phone`, `GET /phone/calls` | a browser on this machine, with `LINE_PHONE=browser` | the phone page of the browser line and its event stream (`ring`, `over`). Same loopback rule as `/ws/call/:id`; 404 without the setting. |
| `GET /phone/voice/:id/:n` | the phone page, with `ELEVENLABS_API_KEY` set | line `n` of call `id` as MP3 (0 is the greeting). Only a call's own lines are voiced, each twice at most and none over 600 characters; the rest get 404, and after one line that fails the page uses the browser's voice for the rest of the call. Same loopback rule. |

## A live call

1. `start` with a mission: state `dialing`, one `POST /2010-04-01/Accounts/{sid}/Calls.json` (basic auth, `To`, `From`, `Url=${PUBLIC_URL}/twiml/:id`, `StatusCallback=${PUBLIC_URL}/status/:id`). Missing settings or a refused request end the call at once with the reason as a fact and a summary.
2. Relay `setup`: Twilio is speaking the welcome greeting (`openingLine`), emitted as a `line` utterance.
3. Each `prompt`: `last:false` becomes an `agent` utterance with `final:false`. `last:true` becomes a final `agent` utterance, then `brain.hear`, then `state` (when it changes), `menu`, `fact`s and the `card`, then `sendDigits` only when the brain heard a phone menu (state `menu`: "press 1 to accept this offer" never reaches the keypad) (digits filtered to `0-9`, `w`, `#`, `*`). Turns are heard one at a time, in order.
4. A card nobody taps for 3 s gets `holdPhrase()`; while it still waits, every 8 s (six times at most) Line keeps the line alive with a short line on where things stand. A turn that gets no card is never left unanswered (live calls): when someone new is on the line (a new name after "this is" / "I'm", or the brain's `newPerson`: after a transfer, a supervisor; once per name, and not the first person, who heard the greeting), or asks who is calling, Line says at once, from `brain.quickLine` and without the model, the disclosure again, what the customer wants (goal, target, the first red line) and the last offer heard; "Hello?" into a silence gets "Yes, I'm still here" the same way, and a goodbye gets one; otherwise, while a card waits for a tap, a hold phrase; with none waiting, a short answer that steers back to the goal, or a one-line question when their answer could mean either. A newcomer also closes the card that was waiting for a tap (`withdrawn`: the screen closes it, a tap on it is ignored), and a question to Line is answered, never held. While the business has put Line on hold ("let me transfer you, one moment" is a hold, never a dead end) there are no hold phrases. These lines go through `brain.lineForSay`, so red lines hold, and one is dropped when the other side said more or Line said something else while it was prepared: one line per turn. The brain hears each turn with the facts of the call as known facts, so it does not report them again in other words.
5. When `brain.hear` fails (a slow model, a network error), Line says `holdPhrase()` and hears the same words once more, with more time; what the business said is not lost to one slow answer.
6. `tap` → `brain.lineForTap` (a card whose tap was spoken ignores a second tap; a refused tap leaves it open), `say` → `brain.lineForSay`: a `text` result is spoken (`{type:"text", token, last:true}`) and emitted as a `line` utterance; a `refused` result is emitted as a fact and never spoken. A tap with a value on an `InfoRequest` card (a PIN, the last digits) is spoken once with the real value; the utterance and the transcript get `It's ••••`, so the value never reaches the screen or the model again (SPEC §6).
7. `interrupt`: the last `line` turn in the transcript is cut to `utteranceUntilInterrupt`. `dtmf` from the other side is ignored.
8. The end: `hangup` (sends `{type:"end"}`; nothing follows `<Connect>`, so Twilio hangs up), a final status callback, the relay socket closing, or the web socket closing (a call nobody steers hangs up). Then state `ended` and `summary` from `brain.summaryFor`. A call that ends before the relay is up (still ringing) is hung up over REST (`POST Calls/{sid}.json`, `Status=completed`), and a late TwiML request for it gets `<Hangup/>`.

Every event gets `at` (epoch ms) and is validated with `ServerEvent` before it is sent.

When the brain throws (network, auth, rate limit), Line says `holdPhrase()` once and the call goes on; the next turn tries again. A failed summary falls back to `Summary("<reason or The call ended>")`.

## Practice

`start` with `practice` (a persona): no Twilio. State `human`, Line says the opening line, `brain.operatorReply` answers each line Line says, and the same `utterance`, `fact` and `card` events flow, so the Practice screen can switch from the recorded log to this. No hold phrase in practice.

## The browser line

`LINE_PHONE=browser` takes Twilio out: for trying a call by voice with no telephony account.

1. `start` with a mission: state `dialing`, and the call rings on every open `/phone` page (`{type:"ring", id, greeting}` on `/phone/calls`; a page opened while it rings gets it too).
2. Answer on the page: it opens `WS /relay/:id` itself and speaks the relay messages ConversationRelay would. It sends `setup` (the state turns `human`: a person answered), says the greeting, then sends what the microphone hears: `prompt` with `last:false` while a turn is being said, `last:true` after a pause. Every `text` it gets, it says aloud; `end` hangs up once the sentence is finished.
3. From there the session is the one a phone call runs: steps 2 to 8 above, hold phrases included.

Speech recognition is the browser's (the Web Speech API; Chrome has it): this service records nothing, but Chrome sends the microphone's sound to Google's speech service to get the text. The voice is the browser's too, unless `ELEVENLABS_API_KEY` is set: then the page plays each line from `/phone/voice`, which sends the line's text to ElevenLabs (`src/voice.ts`), and falls back to the browser's voice when that fails. Either way Line's lines leave this machine as text, and the phone page shows them as said, a spoken one-time code included: this line is for trying a call, not for a real one.

The page plays Line's lines one after another and closes the microphone while Line speaks (it stops speech recognition and starts it again after the last line), or Line would hear itself as the other side. So there is no barge-in on this line: speak when the page says the microphone is on. Phrases heard in full before Line started are sent as a turn; a phrase Line cut short is dropped. Headphones are still the safe choice. Without a microphone or speech recognition the page's text box sends the same `prompt`.

The relay on this line is accepted only from this machine. Hanging up before the answer sends `over` to the page.

## The SignalWire line

`LINE_PHONE=signalwire` puts [SignalWire](https://signalwire.com/docs/compatibility-api) in Twilio's place. Its Compatibility (LaML/cXML) API is Twilio's: the same REST call, the same webhooks and the same signature (base64 HMAC-SHA1 of the URL and the sorted form fields, `X-SignalWire-Signature`, keyed with the project's Signing Key instead of the API token). It has no ConversationRelay, only a bidirectional media stream ([`<Connect><Stream>`](https://signalwire.com/docs/compatibility-api/cxml/reference/voice/stream): μ-law 8 kHz frames over a WebSocket, `media`, `mark`, `clear` and `dtmf` back). So the speech moves into this service, `src/signalwire.ts`, and the session does not know the difference:

1. `start`: `POST https://<space>/api/laml/2010-04-01/Accounts/<project id>/Calls.json` (basic auth project id and API token; `To`, `From`, `Url`, `StatusCallback`; no `TimeLimit`, which SignalWire does not have).
2. `POST /twiml/:id` answers `<Connect><Stream url="wss://<PUBLIC_URL host>/relay/:id"><Parameter name="greeting" value="<opening line>"/></Stream></Connect><Hangup/>`. The `<Hangup/>` hangs up a call whose stream dropped, whatever happened to this service.
3. The stream's `start` becomes the relay `setup`, and the greeting from its parameter is said; talking over it does not cut it (the disclosure is heard whole), as `welcomeGreetingInterruptible="none"` did.
4. What the other side says: every `media` frame goes to [ElevenLabs realtime speech-to-text](https://elevenlabs.io/docs/api-reference/speech-to-text/v-1-speech-to-text-realtime) (`scribe_v3_live`, `audio_format=ulaw_8000`, `commit_strategy=turn_prediction`: the model commits when it predicts the turn is over, or after 1.5 s of silence). A `partial_transcript` becomes `prompt` with `last:false`, a `committed_transcript` becomes `prompt` with `last:true`.
5. What Line says: each `text` goes to ElevenLabs text-to-speech (`src/voice.ts`, the same voice as the browser line, `output_format=ulaw_8000`) and streams into the call as `media` frames, one line after another.
6. Barge-in: a transcript while Line's audio is still playing sends `clear` to SignalWire, drops the lines not yet said, and sends the session `interrupt` with the words heard so far (estimated from the time played).
7. `sendDigits` becomes one `dtmf` message per key (`w` waits half a second); a key the other side presses becomes `dtmf`. `end` closes the stream, and the call goes on to `<Hangup/>`.

### Set it up

1. Sign up at signalwire.com and create a Space; its address, `<name>.signalwire.com`, is `SIGNALWIRE_SPACE_URL`.
2. Leave trial mode: add a card and at least $5 of credit. A trial Space calls only its own and verified numbers, and never abroad.
3. Phone Numbers: buy a US number; it is `SIGNALWIRE_FROM_NUMBER` (E.164). Outbound calls take their cXML from the `Url` this service sends, so the number's own call handler does not matter; if the form asks, choose the LaML/cXML webhook handler, not a Relay application or a SWML script.
4. API Credentials: the Project ID is `SIGNALWIRE_PROJECT_ID`; create an API token with the Voice (calling) scope for `SIGNALWIRE_API_TOKEN`; Signing Key, Show, is `SIGNALWIRE_SIGNING_KEY`.
5. Calls outside the US and Canada: a Space starts with the US and Canada only. Send the [International Services request](https://forms.signalwire.me/International-Services-Request.html) (not granted to a trial Space); once it is approved, Space menu (top left), Space Settings, Geographic Permissions: tick the country. Until then the REST call fails with `not_routable` ([SignalWire: international support](https://signalwire.com/docs/platform/how-to-enable-international-services)).
6. `ELEVENLABS_API_KEY`: a key allowed both speech-to-text and text-to-speech.
7. In the root `.env`: `LINE_PHONE=signalwire`, the five `SIGNALWIRE_*` names, `ELEVENLABS_API_KEY`, `PUBLIC_URL` (the tunnel, as for Twilio) and `CALL_TO` with your own phone for the first call. Then as for Twilio: the tunnel, `npm run dev`, `http://localhost:5281/?live`, Call.

## The Retell line

`LINE_PHONE=retell` puts [Retell](https://docs.retellai.com) in Twilio's place. Retell owns the number, dials, and does speech-to-text, end of turn, barge-in and text-to-speech; the agent's response engine is a [custom LLM](https://docs.retellai.com/api-references/llm-websocket): this service, over a WebSocket. `src/retell.ts` turns that socket into the relay messages the session speaks:

1. `start`: `POST https://api.retellai.com/v2/create-phone-call` (`Authorization: Bearer`, `from_number`, `to_number`, `override_agent_id`). Retell's `call_id` is kept on the session. While it rings, `GET /v2/get-call/:call_id` every 3 s: `ended`, `error` or `not_connected` (busy, no answer) ends the call with Retell's `disconnection_reason` as a fact. Hanging up before the answer is `POST /v2/stop-call/:call_id`.
2. Retell opens `<llm_websocket_url>/<call_id>`, here `wss://<PUBLIC_URL host>/retell/llm/<call_id>`, while the phone still rings. We send `config` (`auto_reconnect: true`, so `ping_pong` every 2 s, answered in kind), an empty begin message (`response`, `response_id: 0`, `content: ""`: Line waits for the other side) and `update_agent` with `reminder_trigger_ms: 4000`, `reminder_max_count: 1`. The session gets `setup` but stays `dialing` (the screen says Ringing): the greeting (`openingLine`) is said when the other side's first words come ("Hello?"), as the answer to that request with `no_interruption_allowed: true`, and that turn gets no other reply; if they answer and say nothing, Retell's `reminder_required` after 4 s of silence becomes `silence` and the greeting is said then. The greeting is never said into the ringing.
3. `update_only` (the transcript so far): while its last entry is the other side's, what they have said since the last turn is a `prompt` with `last:false` (a live caption). `response_required` and `reminder_required`: what they said since the last turn is a `prompt` with `last:true`, and the request stays open. Retell can extend an entry it already sent, correcting its first words as it goes; only the words after those already sent go to the session.
4. Line's lines: the next one (a tap, typed text, a hold phrase) answers the open request (`response`, `content_complete: true`). With none open (a second line, or the other side has not finished a turn) it is an `agent_interrupt`, which Retell says at once. A newer request replaces an older one, as Retell does. So Line is silent until the user taps or a hold phrase is due, as on the other lines.
5. `sendDigits` is `digit_to_press` on the same kind of message (the first key only). `end` is `end_call: true`; the socket is closed 2 s later in case Retell did not hang up. Retell closing the socket ends the call.

### Set it up

1. Sign up at retellai.com and pass the identity check; add a card. Buy a number (Phone Numbers): it is `RETELL_FROM_NUMBER`. New numbers can be held for outbound calls for a few minutes (Retell answers 409; the web shows "try again shortly"). A Retell number calls the US, Canada and [a short list of countries](https://docs.retellai.com/deploy/international-call); other destinations need a number imported from your own carrier.
2. API Keys: create one, `RETELL_API_KEY`.
3. `cloudflared tunnel --url http://127.0.0.1:5303`; its `https://….trycloudflare.com` address is `PUBLIC_URL`.
4. `npm run retell:agent` in this folder: creates the agent (custom LLM at `wss://<PUBLIC_URL host>/retell/llm`, ElevenLabs voice "Kate", American English, five minutes at most per call) and prints its id; put it in `.env` as `RETELL_AGENT_ID`. With `RETELL_AGENT_ID` set it updates that agent instead: run it again whenever `PUBLIC_URL` changes. The agent is not bound to the number; each call names it.
5. `.env`: `LINE_PHONE=retell`, `CALL_TO` with your own phone for the first call (a destination Retell can dial). Then `npm run dev`, `http://localhost:5281/?live`, Call.

## Public mode

`PUBLIC_ORIGIN=https://<site>` lets the public site start calls: `WS /ws/call/:id` is also accepted when `Origin` is exactly that (it arrives through a reverse proxy, so `Host` is not loopback). Every `start` is checked first (`src/public.ts`); a refused one gets `{type:"error", message}` and the socket closes, and the web shows the message and points to Practice:

- at most `MAX_SESSIONS` (3) sessions at once, practice included;
- live calls: at most `LIVE_CALLS_PER_DAY` (20) per server day (UTC), and `LIVE_CALLS_PER_IP_HOUR` (3) per visitor an hour; practice: `PRACTICE_PER_IP_HOUR` (10) per visitor an hour. A visitor is `CF-Connecting-IP`, else the first `X-Forwarded-For` hop, else the socket's address;
- live calls only to `+1` and ten digits (US and Canada), never the fictional 555-0100 to 555-0199;
- `CALL_TO` is ignored (it would send every visitor's call to one phone);
- the browser line stays local-only: with `LINE_PHONE=browser` the site cannot start calls.

Counters live in memory: a restart resets them.

## Settings (root `.env`)

| Name | What |
| --- | --- |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` | the account and the number calls come from |
| `PUBLIC_URL` | `https://` address Twilio reaches this service at (the tunnel) |
| `LINE_PHONE` | `browser`: the browser line above; `signalwire`: the SignalWire line; `retell`: the Retell line; otherwise Twilio. The other lines' settings are not read. |
| `RETELL_API_KEY`, `RETELL_FROM_NUMBER`, `RETELL_AGENT_ID` | the Retell line: the API key, the Retell number calls come from, the agent `npm run retell:agent` printed |
| `PUBLIC_ORIGIN`, `MAX_SESSIONS`, `LIVE_CALLS_PER_DAY`, `LIVE_CALLS_PER_IP_HOUR`, `PRACTICE_PER_IP_HOUR` | [public mode](#public-mode) and its limits |
| `SIGNALWIRE_SPACE_URL`, `SIGNALWIRE_PROJECT_ID`, `SIGNALWIRE_API_TOKEN`, `SIGNALWIRE_SIGNING_KEY`, `SIGNALWIRE_FROM_NUMBER` | the SignalWire line: the Space (`<name>.signalwire.com`), the project and its API token, the key webhooks are signed with, the number calls come from |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID` | Line's voice from ElevenLabs, the voice defaults to "Sarah": optional on the browser line; required on the SignalWire line, which also hears the call with it |
| `CALL_PORT` | default 5303 |
| `CALL_HOST` | default `127.0.0.1`; `0.0.0.0` only in a container behind a reverse proxy (the public site) |
| `CALL_TO` | when set, every call dials this number instead of the mission phone (sample missions use fictional numbers). Logged as active, the number never is. Ignored in public mode. |
| `CALL_RECORD` | `1` records both sides (`Record=true`, `RecordingChannels=dual`); the Call SID is logged when the call is placed. The recording holds everything spoken, masked values (a PIN) included: use it only for demos calling your own number. |

## Brain

`@line/brain` ([brain.md](brain.md)), in process; its model key comes from the root `.env` that `npm start` loads. `createCallServer({ brain })` takes another implementation of the same functions: the tests inject `test/stub-brain.ts` (fixed rules, no model) with a scripted `hear` and `lineForTap`.

## Known limits

- The service dials the number the web sends (SPEC §6 business lines only is not checked here yet); `CALL_TO` pins it for the demo. In public mode only US and Canada numbers.
- Retell line: an `interrupt` is not reported to the session, so a line the other side cut off stays whole in the transcript; a menu path sends its first key only.
- The relay handshake is not signature-checked: the call id is a random UUID only Twilio and the browser know, and the relay is taken only after Twilio fetched that call's TwiML.
- One process, sessions in memory: a restart drops live calls.
- SignalWire line: how much of an interrupted line was heard is estimated from the time it played, word by word; ElevenLabs' `/stream/with-timestamps` would make it exact. If the speech-to-text socket fails mid-call the session logs it and the call goes on deaf until someone hangs up. Keys are sent back to back; SignalWire does not document how it spaces them.

## Roadmap: join the call

Joining from the browser (the user takes over when the business needs the account holder, SPEC §6) is not built. Plan: move the call into a `<Conference>`, have the browser join with the Twilio Voice JS SDK through an access token minted here, and end ConversationRelay for the agent leg once the user is in. Until then `join` answers with a fact saying it is not available.
