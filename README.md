# Line

**Phone calls you steer with a tap.**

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
- **Voice:** Twilio Programmable Voice with ConversationRelay: Twilio does speech-to-text, end of turn, barge-in and text-to-speech; the call service gets and sends text.
- **Brain:** Claude Haiku turns what the other side said into one card, and a tap into the line Line says. Taps never pass through a model. Your red lines are checked in code before any line is spoken.

Details: [docs/SPEC.md](docs/SPEC.md). Map of the code: [docs/ARCHITECTURE.md](docs/ARCHITECTURE.md). Modules: [call](docs/modules/call.md), [brain](docs/modules/brain.md), [contract](docs/modules/contract.md).

## Status

Working today:

- **Practice:** a whole steered call against an AI operator with a hidden lowest price, no phone needed: what the operator says becomes cards, a tap becomes Line's next sentence, and it will not say what crosses a red line.
- **Screens:** mission, live call, summary and follow-up, scout table, text thread, bills.
- **Tools service:** business lookup, leverage research, scout calls, SMS, email and letters through Monid.

Built, not yet proven on a real phone line:

- **Steered live call:** the web starts a call, Twilio connects it, each thing the other side says becomes a card, a tap becomes Line's next sentence, hanging up gives a summary. The whole path runs in the tests against a stand-in for Twilio, and practice drives the same session code with the real model; the first real call waits for an upgraded Twilio account.

Not built yet: joining the call with your own voice. See the roadmap in [docs/modules/call.md](docs/modules/call.md).

## Run it

```
npm install
npm run dev                # the web (5281), services/call (5303) and services/tools (5302) together
npm run check              # typecheck, unit tests, dependency rules
npm run e2e                # Playwright
```

Open `http://localhost:5281`. Without any keys the web plays a recorded sample call, so you can try the cards and taps straight away.

### Run a live call

1. Fill the root `.env` (names in `.env.example`): `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, and the brain's model key. `CALL_TO` makes every call dial that number instead of the mission's (the sample missions use fictional numbers); `CALL_RECORD=1` records the call and logs its SID. A Twilio trial account cannot run a live call: it refuses the call's optional parameters, sends its requests without a signature and plays a test message instead of running the TwiML. Use an upgraded account, and accept the Predictive and Generative AI/ML Features Addendum in its Voice settings, which ConversationRelay needs.
2. `cloudflared tunnel --url http://127.0.0.1:5303` prints an `https://….trycloudflare.com` address: put it in `.env` as `PUBLIC_URL`.
3. `npm run dev`, then open `http://localhost:5281/?live` and tap Call. The call service dials, Twilio fetches the TwiML through the tunnel and opens the ConversationRelay socket; cards appear as the other side talks.

Details: [docs/modules/call.md](docs/modules/call.md).
