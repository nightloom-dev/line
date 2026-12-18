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

## Stack (proposed)

- **UI:** [OpenUI](https://www.openui.com) (OpenUI Lang streamed by the model, rendered by the official React renderer) with our own card components.
- **Tools:** [Monid](https://monid.ai): business lookup (maps and places), leverage research (web and Reddit search), statutes (Vaquill), parallel scout calls and SMS (AgentLine), letters (Lob), email (AgentMail).
- **Voice:** Twilio Programmable Voice with ConversationRelay for the steered call: Twilio does speech-to-text, end of turn, barge-in and text-to-speech; the call service gets and sends text.
- **Models:** a fast model for decision cards, a stronger model for the mission and the summary.

Details: [docs/SPEC.md](docs/SPEC.md). Who builds what: [docs/TASKS.md](docs/TASKS.md).

## Status

Early build. The web app shows the card library: each card rendered from sample OpenUI Lang, with the taps it sends.

```
npm install
npm run dev -w @line/web   # http://localhost:5281
npm run dev                # the web, services/call (5303) and services/tools (5302) together
npm run check              # typecheck, unit tests, dependency rules
npm run e2e                # Playwright
```

### Run a live call

1. Fill the root `.env` (names in `.env.example`): `TWILIO_ACCOUNT_SID`, `TWILIO_AUTH_TOKEN`, `TWILIO_FROM_NUMBER`, and the brain's model key. On a trial account set `CALL_TO` to your verified number; `CALL_RECORD=1` records the call and logs its SID.
2. `cloudflared tunnel --url http://127.0.0.1:5303` prints an `https://….trycloudflare.com` address: put it in `.env` as `PUBLIC_URL`.
3. `npm run dev`, then open `http://localhost:5281/?live` and tap Call. The call service dials, Twilio fetches the TwiML through the tunnel and opens the ConversationRelay socket; cards appear as the other side talks.

Details: [docs/modules/call.md](docs/modules/call.md).
