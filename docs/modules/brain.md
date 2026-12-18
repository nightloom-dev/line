# services/brain

A library, hosted in process by `services/call`. One entry, `services/brain/src/index.ts`. It turns what the business says into facts, menu presses and a card for the user, turns the user's tap or typed text into the line Line says, writes the call summary, and plays the practice operator.

The model is `claude-haiku-5-5` through `@anthropic-ai/sdk`, one short call per step: no thinking, effort `low`, small `max_tokens`, structured JSON output where there are slots. The key is `ANTHROPIC_API_KEY` from the repo root `.env` (the host process loads it). The model fills slots; code writes the OpenUI Lang, so every card has the web's exact syntax, component names and argument order.

```sh
npm test         # vitest with a mocked model client; no network
npm run smoke    # one live `hear` call with its timing (costs a fraction of a cent)
```

## API

```ts
type Mission = { goal: string; business: string; customer: string; target?: number; redLines: string[]; facts: string[] };
type Turn = { speaker: "agent" | "line"; text: string };          // agent = the business side
type Card = { id: string; openui: string; expiresAt?: string };
type Heard = {
  state?: "menu" | "hold" | "human";
  menu?: { digits: string; step: string };                       // DTMF to press, and a step like "pressed 2 — billing"
  facts: string[];
  card?: Card;
};
type Persona = { company: string; product: string; price: number; floor: number; style: string };

openingLine(m: Mission): string
holdPhrase(): string
hear(m: Mission, transcript: Turn[], utterance: string): Promise<Heard>
lineForTap(m: Mission, transcript: Turn[], card: Card, action: string, value?: string): Promise<{ text: string } | { refused: string }>
lineForSay(m: Mission, transcript: Turn[], text: string): Promise<{ text: string } | { refused: string }>
summaryFor(m: Mission, transcript: Turn[], facts: string[]): Promise<string>
operatorReply(p: Persona, transcript: Turn[]): Promise<string>

redLineHit(texts: string[], redLines: string[]): string | undefined   // the code-side check, pure
clampToFloor(p: Persona, say: string, offer: number | null): string   // the operator's code-side floor, pure
setClient(client): void                                               // tests inject a mocked model client
```

| Function | What it does |
| --- | --- |
| `openingLine` | "Hi, this is an AI assistant calling on behalf of Alex Rivera. This call may be recorded. Alex would like to lower the internet bill." No model. |
| `holdPhrase` | A short stalling line, e.g. "One moment, let me check that." No model. |
| `hear` | One final utterance from the business → call state, a menu press, new facts and at most one card: `Offer`, `InfoRequest`, `Choice` or `DeadEnd`. Card ids are `<kind>-<8 hex>`, unique per call. |
| `lineForTap` | A tap → a fixed line, no model (instant, and it says no more than the tap). Actions are the web's: Offer `accept`, `counter` (value = price), `leverage`, `ask_after_promo`; InfoRequest `send` (value = the secret), `say_myself`; Choice `choose` (value = an option on the card); DeadEnd `retention`, `supervisor`, `end_with_letter`. |
| `lineForSay` | The user's typed text → Line's spoken line, via the model, then the code checks. |
| `summaryFor` | One `root = Summary(...)` program. Falls back to `Summary("Call with <business> ended")` when the model's slots are invalid. |
| `operatorReply` | The practice operator's next line. Line's turns are the caller; the operator's turns are `agent`. |

## Guarantees

- **Invalid model output never throws.** A card whose slots fail validation goes to `console.warn` and is dropped; the facts and state from the same answer are kept. Answers that are not JSON give `{ facts: [] }`. A menu press must be 1–8 of `0-9*#`. API errors (network, auth, rate limit) do throw: the caller says `holdPhrase()` and moves on.
- **Red lines are checked twice:** in each prompt, and in code (`redLineHit`) on every line before it is returned. The code check refuses a sentence that takes up a red-line topic (contract, autopay, bundle or add-ons, order, payment details, SSN) unless it is a question or negates the topic ("no new contract"). An accepted Offer is checked with its terms, so accepting a contract offer is refused under "No new contract" even though "That works" names no contract. Red lines outside these topics are enforced by the prompt only. `redLines` holds prohibitions (ids like `no-contract` or labels like "No new contract"); permissions such as "Line may say I will cancel" do not belong there.
- **Always refused**, whatever the red lines: an SSN, a payment card number (Luhn), a claim to be human.
- **No invented data.** Offer counters come from the mission target (the target and halfway to it), never from the model; leverage must be one of the mission's facts or it is dropped. `lineForSay` refuses a line with a number of 4+ digits that is not in the user's text, the facts or the transcript. When the business asks for personal data, `hear` makes an `InfoRequest` card; it never fills the value in.
- **Secrets.** `lineForTap` never sends an InfoRequest value to the model, never logs it and never puts it in a refusal; it is spoken once, digit by digit. The caller keeps it out of later transcripts too: record that line turn masked (e.g. "It's ••••").
- **The practice floor holds in code:** an offer below the floor becomes "The best I can do is $<floor> a month.", and a reply naming any price below the floor is replaced.

## Not done

- `Receipt` in the summary: the web renders only the program's root, so a second statement would never show.
- `expiresAt` on cards, streaming card tokens (the card arrives whole, after one short call), and the operator's voice.
- The card prop schemas are a copy of `apps/web/src/cards/contract.ts` (the brain may not import `apps/web`); a test parses every card and summary in the web's sample logs with the OpenUI parser and checks the props match. Move both to `packages/contract` when it carries card schemas.
