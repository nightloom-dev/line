# services/brain

A library, hosted in process by `services/call`. One entry, `services/brain/src/index.ts`. It turns what the business says into facts, menu presses and a card for the user, turns the user's tap or typed text into the line Line says, writes the call summary, and plays the practice operator.

The model is `claude-haiku-5-5` through `@anthropic-ai/sdk`, one short call per step: no thinking, effort `low`, small `max_tokens`, structured JSON output where there are slots. `hear` and `lineForSay` time out after 3 s with no retry (`hear` takes a `patient` flag for the caller's second try at the same words, 8 s); the summary and the operator get 10 s and one retry. The key is `ANTHROPIC_API_KEY` from the repo root `.env` (the host process loads it). The model fills slots; code writes the OpenUI Lang, so every card has the web's exact syntax, component names and argument order.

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
lineForTap(m: Mission, transcript: Turn[], card: Card, action: string, value?: string | number): Promise<{ text: string } | { refused: string }>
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
| `lineForSay` | The user's typed text → the model returns `{ crosses, line }` (structured output): `crosses` set is a refusal shown to the user, never said in the call; only `line` can be spoken, and only after the code checks. An answer that does not parse is a refusal. |
| `summaryFor` | One `root = Summary(...)` program. Falls back to `Summary("Call with <business> ended")` when the model's slots are invalid. |
| `operatorReply` | The practice operator's next line. Line's turns are the caller; the operator's turns are `agent`. |

## Guarantees

- **Invalid model output never throws.** A bad optional slot (an empty hint, a date that is not a date) is dropped on its own; a card whose required slots fail goes to `console.warn` and is dropped, and the facts and state from the same answer are kept. Facts never carry an SSN or a card number. Answers that are not JSON give `{ facts: [] }`. A menu press must be 1–8 of `0-9*#`. API errors (network, auth, rate limit) do throw: the caller says `holdPhrase()` and moves on.
- **What the guarantee is.** Taps never pass through a model: their lines are fixed, and the code checks them with what they agree to. Free text passes a model check first (the model is asked whether saying it would agree to, request or accept anything a red line forbids, claim to be human or speak as the customer), and then the code's pattern net. The pattern net cannot catch every paraphrase, so for free text the model check is the first line and the patterns are the second.
- **The pattern net** (`redLineHit`) runs on every line before it is returned. `redLines` holds the web's ids (`no-contract`, `no-bundle`, `no-payment`, `hold-only`) or labels ("No new contract"). It knows these topics and common paraphrases: contract, agreement, term or lock-in; autopay or recurring payments; bundle, add-ons or package; order, purchase, buy or ring up (also `hold-only`); payment details, paying now, by or with a card (`no-payment`); SSN. A sentence crosses a red line when, after its negated mentions ("no new contract", "I don't want to sign a contract", "remove the TV bundle") are taken out, it still names the topic; "no problem, the contract is fine" and "I wouldn't say no to a contract" are not negations. Only questions that ask for information ("Does it need a contract?") are exempt; requests and suggestions ("Could you sign me up…?", "How about the contract?") are not. What a line agrees to is checked with it: an accepted Offer's title, term and contract flag (an unknown contract under a contract red line is accepted only "as long as there's no new contract"), the question of a Choice when the option is a bare "yes" (the option's own text is always checked), and the business's last words when a typed line says yes. Red lines outside these topics (`keep-speed`) are enforced by the prompt only; permissions such as `may-cancel` are ignored by the code check.
- **Always checked**, whatever the red lines: an SSN (also any InfoRequest labelled SSN or social security) and a payment card number (Luhn) are refused; so are the common ways to claim to be human ("I'm a real person", "I'm not an AI", curly apostrophes included) and, in `lineForSay`, to speak as the customer ("This is Alex Rivera", "Alex here", "I'm the account holder"). A typed line that talks about refusing or red lines is never spoken.
- **No invented data.** Offer counters come from the mission target (the target and halfway to it), never from the model; leverage must be one of the mission's facts or it is dropped. `lineForSay` refuses a line with a number of 4+ digits that is not in the user's text, the facts or the transcript. When the business asks for personal data, `hear` makes an `InfoRequest` card; it never fills the value in.
- **Secrets.** `lineForTap` never sends an InfoRequest value to the model, never logs it and never puts it in a refusal; it is spoken once, digit by digit. The caller keeps it out of later transcripts too: record that line turn masked (e.g. "It's ••••").
- **The practice floor holds in code:** a reply that offers or names a price below the floor ("$45", "45 dollars", "40 bucks") or any percentage off is replaced with "I'm sorry, I can't go that low." (or the model's own offer, if that is at or above the floor), without naming the floor. Prices written in words are left to the prompt, which asks for digits.

## Not done

- `Receipt` in the summary: the web renders only the program's root, so a second statement would never show.
- `expiresAt` on cards, streaming card tokens (the card arrives whole, after one short call), and the operator's voice.
- The card prop schemas are a copy of `apps/web/src/cards/contract.ts` (the brain may not import `apps/web`); a test parses every card and summary in the web's sample logs with the OpenUI parser and checks the props match. Move both to `packages/contract` when it carries card schemas.
