# Line: product and technical spec (v0)

## 1. Product

Line places a phone call to a business on the user's behalf and lets the user steer it by tapping cards that appear while the other side is talking. Core promise: nothing is agreed until the user taps.

### 1.1 Users and jobs
- Lower a recurring bill (internet, phone, insurance) or cancel a subscription.
- Book, move or cancel an appointment.
- Ask a store or a service business about stock, price or availability.
- Chase a refund or a missing order.

### 1.2 Modes
| Mode | What happens | Channel |
| --- | --- | --- |
| Steered call | One live call, user decides through cards | Twilio voice (ConversationRelay) |
| Scout | Up to 5 parallel calls with the same question, answers go into a table | Monid AgentLine `place-calls` |
| Text | Same cards over SMS | Monid AgentLine `send-messages`, `list-messages` |
| Practice | AI operator with a hidden floor, no phone | Model only |
| Bills | List of bills with promo end dates, one tap to renegotiate | Local storage |

## 2. Screens (built from OpenUI Lang)

1. **Mission** (before the call). Built for the goal: current plan, leverage cards (competitor offers at the address, recent customer reports, applicable rules with a quote), how Line will run the call (steps built from the leverage, the target and the red lines, so they change as the user moves them), target slider, red-line toggles, buttons: Call, then Text, Scout and Practice. Under them the user's bills (this mission's marked; another saved bill opens its own Mission) and earlier calls with what they saved. Until the browser has saved bills, the sample user's bills and calls stand in, labelled as sample data; a part with no data is left out.
2. **Live call.** Status bar (menu path chips, hold timer, agent name), facts list that grows as the agent confirms things, buttons: Join the call, Hang up.
3. **Decision cards** (one family, the model picks and fills one):
   - Offer: price, term, contract, price after the promo. Buttons: Accept, Counter (preset amounts), Mention leverage, Ask about after-promo price.
   - Info request: secure field (PIN, last digits), buttons: Send, I'll say it myself.
   - Choice: time slots or options as chips.
   - Dead end: Ask for retention, Ask for a supervisor, End and send a letter.
4. **Summary.** Savings bar, confirmation number, agent name, recording link, follow-up (email or letter with PDF preview), reminder.
5. **Scout table.** Tiles per call (dialing, on hold, answered), then a comparison table; tap a row to start a steered call.
6. **Bills board.** Bills and subscriptions, promo end dates, Renegotiate button.
7. **Practice.** Same live-call screen against an AI operator; result card with a share link.

Every screen that shows external data shows its source and cost (a small receipt).

## 3. Architecture

```
browser (web app, OpenUI renderer)
   │  WebSocket: call events ⇄ taps
call service ──── Twilio Media Streams (audio in/out)
   │   ├─ STT (streaming, end-of-turn)
   │   ├─ TTS (streaming into the call)
   │   └─ brain: utterance → card (fast model), tap → spoken line
tools layer ──── Monid (lookup, leverage, statutes, scout calls, SMS, letters, email)
```

- **web**: OpenUI app, card component library, screens, receipts, practice UI, bills board.
- **call**: outbound call, Media Streams socket, call state machine (dialing, menu, hold, human, ended), DTMF, join-the-call (browser mic into a conference).
- **speech**: STT with end-of-turn detection, TTS streaming, hold phrase, barge-in.
- **brain**: prompts and slot templates for cards, red-line checks, AI disclosure line, mission and summary generation.
- **tools**: Monid client, scout calls, SMS loop, letters, email, receipts.
- **practice**: AI operator persona with a hidden floor (text and voice).

## 4. Contract v0 between call service and web

Events over one WebSocket per call, JSON lines:

```
server → web
  {type:"state", state:"dialing|menu|hold|human|ended", at}
  {type:"menu", step:"pressed 2 — billing", at}
  {type:"utterance", speaker:"agent|line", text, final:boolean, at}
  {type:"fact", id, text, at}
  {type:"card", id, openui:"<OpenUI Lang>", expiresAt?, at}
  {type:"summary", openui:"<OpenUI Lang>", at}
web → server
  {type:"tap", cardId, action, value?}
  {type:"say", text}            // free text fallback
  {type:"join" | "hangup"}
```

Cards arrive as OpenUI Lang and are rendered by the web app; taps go back as `tap` events. The brain turns a tap into the line Line says. Owner of the contract: `naezo`; changes need the other owner's approval.

## 5. Latency budget

| Step | Target |
| --- | --- |
| Agent stops talking → end of turn detected | ≤ 600 ms |
| End of turn → first card token on screen | ≤ 1.2 s |
| Card fully rendered | ≤ 2.5 s after end of turn |
| Tap → first audio in the call | ≤ 1.0 s |

If the user has not tapped within 3 s, Line says a hold phrase. An optional autopilot toggle lets Line answer within the user's red lines.

## 6. Safety and law

- Opening line: "Hi, this is an AI assistant calling on behalf of <name>. This call may be recorded."
- Calls go to business lines only, never to personal mobile numbers without consent.
- Line never impersonates the account holder; when the business requires the holder, the user joins the call.
- PINs and similar values: masked input, spoken once, never logged or stored.

## 7. Gates before the full build

1. Telephony works for us: Twilio (or AgentLine direct) account, a US number, an outbound call that reaches a real business.
2. Latency: 10 rehearsal calls against a role-play operator line meet the budget in section 5.
3. If either fails, stop and decide (fallback: Scout and Text modes only, no live voice).

## 8. Demo plan

- One real call to a real business on a harmless task (is an item in stock, please hold it until 6 pm). Cards come from real speech.
- A bill negotiation against a role-play operator line, clearly labelled as a rehearsal.
- Scout: five parallel calls into a table.
- Practice link anyone can try without a phone.

## 9. Open questions

- Does Monid plan to expose live call control (`listen`) for AgentLine? If yes, the steered call can move into the tools layer.
- STT and TTS providers (latency vs. price), model for cards.
- Account and number registration from our location (gate 1).
