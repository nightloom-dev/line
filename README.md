# Line

**Phone calls you steer with a tap.**

**Try it:** [line.nightloom-dev.com](https://line.nightloom-dev.com) (Practice runs in the browser; a real call rings your own US or Canada phone) · **Video of a real call:** [youtu.be/EsVTjj5QMmk](https://youtu.be/EsVTjj5QMmk)

Line places a call to a business for you: your internet provider, a clinic, a store, a landlord's office. While the person on the other end talks, their words turn into cards with buttons: accept the offer, counter it, ask what happens after the promo, hand over your PIN, or step into the call yourself. You tap, and Line says it into the call. Nothing is agreed until you tap.

## Why

Most people put off the calls that cost them money: lowering a bill, cancelling a subscription, booking an appointment, chasing a refund. The call itself is easy for an AI. The hard part is the decisions in the middle, which are personal: how low is low enough, whether a 12-month contract is OK, what to give up. Today you either make the call yourself or hand everything to an agent and read a report afterwards. Line keeps you in control in real time, without typing while someone waits on the line.

## How it works

1. **Mission.** Say what you want ("Lower my Xfinity bill. I pay $89, I'll stay below $60, no contract"). Line builds a mission screen: your current plan, leverage it found (competitor offers at your address, what other customers got this month, the rules that apply), a target slider and your red lines.
2. **Live call.** Line dials, navigates the phone menu, waits on hold and talks to the agent. You see the menu path, the hold timer and a running list of facts the agent has confirmed.
3. **Decision cards.** Each time the agent says something that needs you, a card appears within about two seconds: an offer with price, term, contract and what happens afterwards; a request for account details; a choice of time slots; a dead end with ways out. Line holds the line ("one moment, please") while you decide.
4. **Summary.** Confirmation number, the agent's name, the savings, a reminder before the promo ends, and a one-tap follow-up: an email or a letter that puts the agreement in writing.

Other modes:
- **Scout.** Line calls up to five businesses in parallel with the same question (price of four tyres fitted, whether an item is in stock) and fills a comparison table. Tap the winner to start a steered call.
- **Text.** The same cards over SMS for businesses that answer texts.
- **Practice.** An AI operator with a hidden lowest price. Negotiate with taps, no phone needed, and share your result.
- **Bills.** Every bill and subscription with its promo end date and a one-tap renegotiation when the window opens.

## Principles

- Line always says it is an AI assistant calling on your behalf, and that the call is recorded where the law requires it.
- You confirm every commitment. Line never accepts an offer or shares account details without your tap.
- Sensitive values such as PINs are passed through once and never stored.
- Every external lookup shows its source and its cost.

## Stack

- **UI:** [OpenUI](https://www.openui.com). The model's answer becomes OpenUI Lang, rendered by the official React renderer with our own card components (Offer, InfoRequest, Choice, DeadEnd, Summary and more).
- **Tools:** [Monid](https://monid.ai): business lookup (maps and places), leverage research (web and Reddit search), statutes (Vaquill), parallel scout calls and SMS (AgentLine), letters (Lob), email (AgentMail).
- **Voice:** Twilio Programmable Voice with ConversationRelay: Twilio does speech-to-text, end of turn, barge-in and text-to-speech; the call service gets and sends text. For trying a call without a telephony account there is the browser line: the other side answers in a browser tab, and the browser does the speech.
- **Brain:** Claude Haiku turns what the other side said into one card, and a tap into the line Line says. Taps never pass through a model. Your red lines are checked in code before any line is spoken.

Details: [docs/SPEC.md](docs/SPEC.md). Map of the code: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Modules: [call](docs/modules/call.md), [brain](docs/modules/brain.md), [contract](docs/modules/contract.md).

## Status

Working today:

- **Steered call by voice, on the browser line:** the web starts a call, the other side answers in a browser tab on the same machine and talks. Each thing they say becomes a card, a tap becomes Line's next spoken sentence, a tap that crosses a red line is refused, hanging up gives a summary. No telephony account needed: the browser does speech recognition and the voice.
- **Practice:** a whole steered call against an AI operator with a hidden lowest price, no phone needed: what the operator says becomes cards, a tap becomes Line's next sentence, and it will not say what crosses a red line.
- **Screens:** mission, live call, summary and follow-up, scout table, text thread, bills.
- **Tools service:** business lookup, leverage research, scout calls, SMS, email and letters through Monid.

Built, not yet proven on a real phone line:

- **The same call over a phone line:** Twilio places the call and ConversationRelay does the speech; the session code is the one the browser line runs. The whole path runs in the tests against a stand-in for Twilio. The first real call waits for a Twilio account that passed identity verification: Twilio keeps voice off until then.

Not built yet: joining the call with your own voice. See the roadmap in [docs/modules/call.md](docs/modules/call.md).

## Run it

```
npm install
npm run dev                # the web (5281), services/call (5303) and services/tools (5302) together
npm run check              # typecheck, unit tests, dependency rules
npm run e2e                # Playwright
```

Open `http://localhost:5281`. Without any keys the web plays a recorded sample call, so you can try the cards and taps straight away.

### A static demo page

`npm run build:demo -w @line/web` makes a page that runs with no services behind it: the sample calls replay, and the screens that need the tools service (Scout, texts, letters, emails) run on made-up data that says so. Serve `apps/web/dist` as plain files; under a path prefix, add `-- --base=/prefix/`.

### Talk to it: a call on the browser line

You play the business; Line calls you in a browser tab.

1. In the root `.env` (names in `.env.example`) set `LINE_PHONE=browser` and the brain's model key, `ANTHROPIC_API_KEY`.
2. `npm run dev`.
3. In Chrome open `http://localhost:5303/phone` (the other end of the call) and `http://localhost:5281/?live` (Line) side by side. Put on headphones, so the microphone does not pick up Line's voice.
4. Tap Call in Line, then Answer on the phone page and allow the microphone. Line says who is calling; answer as the business would ("I can offer seventy dollars a month with a two-year contract") and steer with the cards.

The phone page hears with the browser's own speech recognition, which Chrome has; in a browser without it, or without a microphone, type what you say into its text box. Line speaks with the browser's voice, or with an ElevenLabs voice when `ELEVENLABS_API_KEY` is set.

### Run a call over a phone line

1. Fill the root `.env`: `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, and the brain's model key; leave `LINE_PHONE` empty. `CALL_TO` makes every call dial that number instead of the mission's (the sample missions use fictional numbers); `CALL_RECORD=1` records the call and logs its SID. A Twilio trial account cannot run a live call: it refuses the call's optional parameters, sends its requests without a signature and plays a test message instead of running the TwiML. Use an upgraded account whose compliance profile Twilio approved (until then it answers every voice request with "Primary compliance profile is not approved"), and accept the Predictive and Generative AI/ML Features Addendum in its Voice settings, which ConversationRelay needs.
2. `cloudflared tunnel --url http://127.0.0.1:5303` prints an `https://….trycloudflare.com` address: put it in `.env` as `PUBLIC_URL`.
3. `npm run dev`, then open `http://localhost:5281/?live` and tap Call. The call service dials, Twilio fetches the TwiML through the tunnel and opens the ConversationRelay socket; cards appear as the other side talks.

SignalWire works in Twilio's place: `LINE_PHONE=signalwire`, the `SIGNALWIRE_*` settings and `ELEVENLABS_API_KEY` (ElevenLabs then hears and speaks the call); setup in [docs/modules/call.md](docs/modules/call.md#the-signalwire-line).

Retell works in Twilio's place too: `LINE_PHONE=retell`, `RETELL_API_KEY`, `RETELL_FROM_NUMBER`, and `RETELL_AGENT_ID` from `npm run retell:agent -w @line/call` (run it again whenever `PUBLIC_URL` changes); Retell then dials and does all the speech, and this service only reads and writes text. Setup in [docs/modules/call.md](docs/modules/call.md#the-retell-line).

### A public site

With `PUBLIC_ORIGIN=https://<the site>` the call service also takes calls started from that site, for anyone: three sessions at once, a daily cap on live calls, a cap per visitor, live calls only to US and Canada numbers, and `CALL_TO` ignored. `npm run build:public -w @line/web` builds the page for it: the visitor enters their own phone, Line calls it and they play the business; Practice runs against the real brain; Scout, texts, letters and emails run on made-up data, so a visitor never sends anything real. Limits and settings: [docs/modules/call.md](docs/modules/call.md#public-mode).

Details: [docs/modules/call.md](docs/modules/call.md).

## License

MIT, see [LICENSE](LICENSE).
