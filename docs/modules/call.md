# services/call

Process 1: the live call. The browser steers it over a WebSocket; Twilio [ConversationRelay](https://www.twilio.com/docs/voice/conversationrelay) does speech-to-text, text-to-speech, end of turn and barge-in, and talks to us in text. So there is no audio in this service and no separate speech module.

```sh
npm start     # http://127.0.0.1:5303 (CALL_PORT to change); reads the repo root .env
npm test      # vitest: fake Twilio REST, fake ConversationRelay client, scripted brain; no network
```

## Routes

| Route | From | What |
| --- | --- | --- |
| `WS /ws/call/:id` | web (Vite proxy) | `start` first, then `tap`, `say`, `hangup`; contract events back. Accepted only with a loopback `Host`, a loopback `Origin` (or none) and no Cloudflare headers, so neither the public tunnel nor another page in the browser can start a call. |
| `POST /twiml/:id` | Twilio, when the call is answered | `X-Twilio-Signature` checked (403 if wrong), then `<Connect><ConversationRelay url="wss://<PUBLIC_URL host>/relay/:id" welcomeGreeting="<opening line>" welcomeGreetingInterruptible="none" dtmfDetection="true" partialPrompts="true" reportInputDuringAgentSpeech="any" elevenlabsTextNormalization="on"/></Connect>`. Default STT and TTS providers; what the other side says over Line is still reported, and amounts are read out as words. |
| `POST /status/:id` | Twilio status callback | signature checked; `completed`, `busy`, `failed`, `no-answer`, `canceled` end the call. |
| `WS /relay/:id` | Twilio ConversationRelay | only for a call this service placed and whose TwiML Twilio fetched, one relay per call. Call ids are UUIDs; other ids get 404 on every route. |
| `GET /phone`, `GET /phone/calls` | a browser on this machine, with `LINE_PHONE=browser` | the phone page of the browser line and its event stream (`ring`, `over`). Same loopback rule as `/ws/call/:id`; 404 without the setting. |
| `GET /phone/voice/:id/:n` | the phone page, with `ELEVENLABS_API_KEY` set | line `n` of call `id` as MP3 (0 is the greeting). Only a call's own lines are voiced, each twice at most and none over 600 characters; the rest get 404, and after one line that fails the page uses the browser's voice for the rest of the call. Same loopback rule. |

## A live call

1. `start` with a mission: state `dialing`, one `POST /2010-04-01/Accounts/{sid}/Calls.json` (basic auth, `To`, `From`, `Url=${PUBLIC_URL}/twiml/:id`, `StatusCallback=${PUBLIC_URL}/status/:id`). Missing settings or a refused request end the call at once with the reason as a fact and a summary.
2. Relay `setup`: Twilio is speaking the welcome greeting (`openingLine`), emitted as a `line` utterance.
3. Each `prompt`: `last:false` becomes an `agent` utterance with `final:false`. `last:true` becomes a final `agent` utterance, then `brain.hear`, then `state` (when it changes), `menu`, `fact`s and the `card`, then `sendDigits` only when the brain heard a phone menu (state `menu`: "press 1 to accept this offer" never reaches the keypad) (digits filtered to `0-9`, `w`, `#`, `*`). Turns are heard one at a time, in order.
4. A card nobody taps for 3 s gets `holdPhrase()`, once per card.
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

## Settings (root `.env`)

| Name | What |
| --- | --- |
| `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER` | the account and the number calls come from |
| `PUBLIC_URL` | `https://` address Twilio reaches this service at (the tunnel) |
| `LINE_PHONE` | `browser`: the browser line above; the Twilio settings are not read |
| `ELEVENLABS_API_KEY`, `ELEVENLABS_VOICE_ID` | optional, browser line only: Line's voice from ElevenLabs; the voice defaults to "Sarah" |
| `CALL_PORT` | default 5303 |
| `CALL_TO` | when set, every call dials this number instead of the mission phone (sample missions use fictional numbers). Logged as active, the number never is. |
| `CALL_RECORD` | `1` records both sides (`Record=true`, `RecordingChannels=dual`); the Call SID is logged when the call is placed. The recording holds everything spoken, masked values (a PIN) included: use it only for demos calling your own number. |

## Brain

`@line/brain` ([brain.md](brain.md)), in process; its model key comes from the root `.env` that `npm start` loads. `createCallServer({ brain })` takes another implementation of the same functions: the tests inject `test/stub-brain.ts` (fixed rules, no model) with a scripted `hear` and `lineForTap`.

## Known limits

- The service dials the number the web sends (SPEC §6 business lines only is not checked here yet); `CALL_TO` pins it for the demo.
- The relay handshake is not signature-checked: the call id is a random UUID only Twilio and the browser know, and the relay is taken only after Twilio fetched that call's TwiML.
- One process, sessions in memory: a restart drops live calls.

## Roadmap: join the call

Joining from the browser (the user takes over when the business needs the account holder, SPEC §6) is not built. Plan: move the call into a `<Conference>`, have the browser join with the Twilio Voice JS SDK through an access token minted here, and end ConversationRelay for the agent leg once the user is in. Until then `join` answers with a fact saying it is not available.
