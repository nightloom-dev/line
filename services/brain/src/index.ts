// The brain: what the business said → facts, menu presses and a card; a tap or typed text → the line Line says;
// the call summary; and the practice operator. One fast model call per step, slots validated in code.
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import { readCard, toOpenUI } from "./cards.ts";
import { noContract, redLineHit, straight } from "./redlines.ts";

export { redLineHit } from "./redlines.ts";

export type Mission = { goal: string; business: string; customer: string; target?: number; redLines: string[]; facts: string[] };
export type Turn = { speaker: "agent" | "line"; text: string };
export type Card = { id: string; openui: string; expiresAt?: string };
export type Heard = {
  state?: "menu" | "hold" | "human";
  menu?: { digits: string; step: string };
  facts: string[];
  card?: Card;
  /** The name or team of someone who just came on the line and was not on it before (a transfer). */
  newPerson?: string;
};
export type Persona = { company: string; product: string; price: number; floor: number; style: string };
type Line = { text: string } | { refused: string };

const model = "claude-haiku-5-5";

type Client = Pick<Anthropic, "messages">;
let client: Client | undefined;
/** Swap the model client (tests). By default one is made on first use; it reads ANTHROPIC_API_KEY. */
export function setClient(c: Client): void {
  client = c;
}

/** One short model call, no thinking: the text of the answer ("" when there is none, e.g. a refusal). */
async function ask(
  system: string,
  user: string,
  maxTokens: number,
  format?: Anthropic.JSONOutputFormat,
  live: boolean | "patient" = false,
): Promise<string> {
  client ??= new Anthropic();
  // Live-call steps (hear, typed text) fail fast so the caller can stall with a hold phrase; the second try
  // at the same words ("patient") and everything else may wait.
  const res = await client.messages.create({
    model,
    max_tokens: maxTokens,
    system,
    thinking: { type: "disabled" },
    output_config: format ? { effort: "low", format } : { effort: "low" },
    messages: [{ role: "user", content: user }],
  }, live === true ? { timeout: 3_000, maxRetries: 0 } : live ? { timeout: 8_000, maxRetries: 0 } : { timeout: 10_000, maxRetries: 1 });
  return (res.content ?? []).flatMap((b) => (b.type === "text" ? [b.text] : [])).join("").trim();
}

function json(text: string): Record<string, unknown> | undefined {
  try {
    const v: unknown = JSON.parse(text);
    return v && typeof v === "object" ? (v as Record<string, unknown>) : undefined;
  } catch {
    return undefined;
  }
}

const money = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;
// The customer's first name, or "The customer" when the mission names none ("a customer" in practice).
const firstName = (m: Mission) => {
  const first = m.customer.trim().split(/\s+/)[0] ?? "";
  return /^[A-Z][a-z]/.test(first) ? first : "The customer";
};
const transcriptText = (t: Turn[]) =>
  t.slice(-16).map((x) => `${x.speaker === "agent" ? "Business" : "Line"}: ${x.text}`).join("\n") || "(nothing yet)";
const missionText = (m: Mission) =>
  [
    `Customer: ${m.customer}`,
    `Business: ${m.business}`,
    `Goal: ${m.goal}`,
    m.target != null ? `Target: ${money(m.target)}/mo` : "",
    `Red lines (never agree to these): ${m.redLines.join("; ") || "none"}`,
    `Known facts:\n${m.facts.map((f) => `- ${f}`).join("\n") || "- none"}`,
  ]
    .filter(Boolean)
    .join("\n");

// ── Disclosure and hold ────────────────────────────────────────────────────────────────────────────────────

/** The first thing Line says: it is an AI, for whom, that the call may be recorded (SPEC §6), and the goal. */
export function openingLine(m: Mission): string {
  const goal = m.goal.trim().replace(/[.!?]+$/, "");
  const verb = /^[A-Z][a-z]/.test(goal) ? goal[0]!.toLowerCase() + goal.slice(1) : goal;
  return `Hi, this is an AI assistant calling on behalf of ${m.customer}. This call may be recorded. ${firstName(m)} would like to ${verb}.`;
}

/**
 * What Line says at once, without the model, when the line needs an answer now: someone new picked up after a
 * transfer or asks who is calling (`intro`: the disclosure again, the goal, the last offer heard), or the other side
 * asks "Hello?" into a silence (`here`), or the other side says goodbye (`bye`).
 */
export function quickLine(m: Mission, facts: string[], kind: "intro" | "here" | "bye", { name = "", waiting = false } = {}): string {
  if (kind === "bye") return "Thank you for your help. You too, goodbye.";
  const goal = m.goal.trim().replace(/[.!?]+$/, "");
  const verb = /^[A-Z][a-z]/.test(goal) ? goal[0]!.toLowerCase() + goal.slice(1) : goal;
  const red = m.redLines[0]?.trim().replace(/[.!?]+$/, "");
  const want = m.target != null ? `, ideally ${money(m.target)} a month${red ? `, ${red[0]!.toLowerCase()}${red.slice(1)}` : ""}` : "";
  const wants = `${firstName(m)} would like to ${verb}${want}.`;
  if (kind === "here") return `Yes, I'm still here. ${waiting ? `I'm checking with ${firstName(m)}, one moment.` : wants}`;
  const offer = facts.findLast((f) => /\$\d/.test(f))?.replace(/\s*\/\s*mo(nth)?\b/g, " a month").replace(/[.!?]+$/, "");
  return [
    `Hi${name ? ` ${name}` : ""}, this is an AI assistant calling on behalf of ${m.customer}. This call may be recorded.`,
    wants,
    offer && `So far: ${offer}.`,
  ].filter(Boolean).join(" ");
}

const holdPhrases = ["One moment, let me check that.", "Just a moment, please.", "Bear with me one second.", "Let me check on that, one moment."];
/** What Line says while the user has not tapped yet (SPEC §5: after 3 s). */
export function holdPhrase(): string {
  return holdPhrases[Math.floor(Math.random() * holdPhrases.length)]!;
}

// ── Hear: the business's words → state, menu, facts, card ─────────────────────────────────────────────────

const ModelCard = z.union([
  z.object({
    kind: z.literal("Offer"),
    title: z.string(),
    price: z.number(),
    term: z.string().nullable(),
    contract: z.boolean().nullable(),
    afterPromo: z.number().nullable(),
    leverage: z.string().nullable(),
  }),
  z.object({ kind: z.literal("InfoRequest"), label: z.string(), hint: z.string().nullable(), digits: z.number().int().nullable() }),
  z.object({ kind: z.literal("Choice"), question: z.string(), options: z.array(z.string()) }),
  z.object({ kind: z.literal("DeadEnd"), reason: z.string() }),
]);
const HeardOut = z.object({
  state: z.enum(["menu", "hold", "human"]).nullable(),
  press: z.string().nullable(),
  step: z.string().nullable(),
  facts: z.array(z.string()),
  card: ModelCard.nullable(),
  newPerson: z.string().nullable(),
});
const heardFormat = zodOutputFormat(HeardOut);

const hearSystem = `You listen to a phone call that Line, an AI assistant, makes to a business for a customer. You read what the business just said and return JSON.
- newPerson: the name or team of someone who just came on the line and was not on it before: after a transfer, a supervisor, a new greeting with a new name ("Loyalty team, this is Dana" → "Dana, loyalty team"). The first person who answers the call counts too. null when the same person goes on, repeats or corrects their name, or speech recognition garbles it ("It's just Zint" from Jordan is null).
- state: "menu" for an automated phone menu, "hold" for hold music or "please hold", "human" when a person speaks, else null.
- press, step: when a phone menu lists options, the DTMF digits that lead toward the goal, and a step like "pressed 2 — billing". Else null.
- facts: new concrete facts the business just stated (prices, dates, names, plan names, policies, confirmation numbers), each a short phrase. Skip known facts. [] if none.
- card: a decision the customer must make now, else null.
  Offer: the business offers a price, plan or deal. price and afterPromo are monthly USD. term like "12 months". contract: true only when this price itself requires a contract, commitment or agreement; false when they say it needs none; null when they do not say. term and contract describe this price only: "The best I can do is $74, and with a two-year term I could go lower" is price 74, term null, contract null. leverage: copy one known fact that helps get a lower price, or null. A price the business offers or agrees to in answer to Line's counter ("I can do fifty-eight dollars a month") is a new Offer too, whether said in digits or in words: the customer has to accept or counter it.
  InfoRequest: the business asks for an account number, PIN, password, last digits, date of birth or other personal data. label names what they want; digits is its length if they said it. Never fill the value in. Never for a price.
  Choice: the business offers options or time slots; copy them as said. Only when the business asks what price the customer wants and names no price of its own, also a Choice: the question as asked, and 2 or 3 options like "$55 a month", starting at the target and rising in small steps, all below the current price (with no target, start a third below the current price). A price the business names is always an Offer.
  DeadEnd: the business clearly refuses or cannot help with the goal. An announced transfer or hold ("I can't go lower. Let me transfer you to our loyalty team, one moment") is no dead end: state "hold", no card. A short answer (yes, no, nope, sure) is read against the exact question Line asked last: "Nope" to "no TV or phone bundle, right?" means no bundle, which is no refusal. An answer that could mean either is no card: Line asks again.
  No card for greetings, small talk, menus, hold, "let me check", questions answered by the goal, or the business confirming what Line just accepted.
No fact about the business's own name: it is known, and speech recognition mishears it.
Use only what the business said and the known facts. Never invent numbers. No account, PIN, card or SSN digits in facts.`;

const plain = (s: string) => s.trim().replace(/[.\s]+$/, "").toLowerCase();

/** A card from the model's slots, with an id unique per call; undefined (warned) when the slots are invalid. */
function cardFrom(m: Mission, raw: unknown, utterance = ""): Card | undefined {
  const parsed = ModelCard.safeParse(raw);
  if (!parsed.success) {
    console.warn(`brain: dropped a card the model wrote badly: ${parsed.error.issues.map((i) => i.message).join("; ")}`);
    return undefined;
  }
  const c = parsed.data;
  const props: Record<string, unknown> = { ...c, kind: undefined };
  if (c.kind === "Offer") {
    // Counters come from the user's target, not the model: the target and halfway to it.
    const t = m.target;
    props.counters = t != null && t < c.price ? [...new Set([t, Math.round((t + c.price) / 2)])].filter((x) => x < c.price) : null;
    // "Contract" only when the business said so in as many words: the model also reads a promo's length or a
    // "two-year term for a lower price" as one, and a wrong yes blocks Accept. Unknown is safe: under a
    // no-contract red line Line then accepts only "as long as there's no new contract".
    if (props.contract === true && utterance && !/\b(?:contracts?|commitments?|agreements?|commit|locked? in)\b/i.test(utterance)) props.contract = null;
    // Leverage only as one of the user's own facts says it.
    props.leverage = (c.leverage && m.facts.find((f) => plain(f) === plain(c.leverage!))) || null;
  }
  const openui = toOpenUI(c.kind, props);
  return openui ? { id: `${c.kind.toLowerCase()}-${randomUUID().slice(0, 8)}`, openui } : undefined;
}

/** What the business just said (one final utterance) → the call state, a menu press, new facts and maybe a card. */
export async function hear(m: Mission, transcript: Turn[], utterance: string, patient = false): Promise<Heard> {
  const text = await ask(
    hearSystem,
    `${missionText(m)}\n\nTranscript:\n${transcriptText(transcript)}\n\nThe business just said: ${JSON.stringify(utterance)}`,
    400,
    heardFormat,
    patient ? "patient" : true,
  );
  const out = json(text);
  if (!out) {
    console.warn("brain: hear got no JSON from the model");
    return { facts: [] };
  }
  // No SSN or card digits in facts, even when the business reads them back.
  const facts = (HeardOut.shape.facts.safeParse(out.facts).data ?? []).filter((f) => !redLineHit([f], []));
  const heard: Heard = { facts };
  const state = HeardOut.shape.state.safeParse(out.state).data;
  if (state) heard.state = state;
  if (typeof out.press === "string" && /^[0-9*#]{1,8}$/.test(out.press))
    heard.menu = { digits: out.press, step: typeof out.step === "string" && out.step ? out.step : `pressed ${out.press}` };
  if (typeof out.newPerson === "string" && out.newPerson.trim()) heard.newPerson = out.newPerson.trim();
  // A bare yes or no is never a dead end on its own: what it refuses depends on how the question was put.
  const bare = /^\W*(?:yes|yeah|yep|yup|no|nope|nah|correct|right|sure|not really)\W*$/i.test(utterance);
  // "Let me transfer you, one moment" is a hold, whatever came before it: Line waits for the next person.
  const transfer = /\b(?:transfer(?:ring)? you|connect(?:ing)? you|put you (?:on hold|through)|please hold|hold on|one moment)\b/i.test(utterance);
  if (transfer && (out.card as { kind?: string } | null)?.kind === "DeadEnd") {
    out.card = null;
    heard.state = "hold";
  }
  if (out.card != null && !(bare && (out.card as { kind?: string }).kind === "DeadEnd")) {
    const card = cardFrom(m, out.card, utterance);
    if (card) heard.card = card;
  }
  return heard;
}

// ── Taps and typed text → the line Line says ───────────────────────────────────────────────────────────────

// Spoken forms TTS reads badly.
const spoken = (s: string) =>
  s
    .replace(/\/mo\b/g, " a month")
    .replace(/\bMbps\b/g, "megabits")
    .replace(/[.\s]+$/, "");
// "8802 4471" → "8 8 0 2, 4 4 7 1": digits one by one.
const digitsOut = (v: string) => (/^[\d\s-]+$/.test(v) ? v.trim().split(/[\s-]+/).map((g) => g.split("").join(" ")).join(", ") : v.trim());

function checked(line: string, agreesTo: string[], m: Mission): Line {
  const hit = redLineHit([line, ...agreesTo], m.redLines);
  return hit ? { refused: hit } : { text: line };
}

/**
 * A tap on a card → the line Line says. Fixed wording, no model: fast, and it says no more than the tap.
 * A secret (InfoRequest `send`) is spoken once and appears nowhere else: not in logs, not in a refusal.
 */
export async function lineForTap(m: Mission, transcript: Turn[], card: Card, action: string, tapValue?: string | number): Promise<Line> {
  // The contract's tap value is a string or a number (a counter price).
  const value = tapValue == null ? undefined : String(tapValue);
  const c = readCard(card.openui);
  if (!c) return { refused: "Unknown card" };
  if (c.kind === "Offer") {
    const p = c.props;
    switch (action) {
      case "accept": {
        // Unknown contract under a no-contract red line: say yes only with the condition.
        const terms = p.contract == null && noContract(m.redLines) ? "That works as long as there's no new contract" : "That works";
        // A title that already names its price ("Internet 500 at $73 a month") is not given a second one.
        const what = p.title.includes("$") ? spoken(p.title) : `${p.title} at ${money(p.price)} a month`;
        // A confirmation number is asked for once a call, and not after the business said it has none.
        const asked = transcript.some((t) => /confirmation|reference number/i.test(t.text));
        return checked(`${terms}: ${what}. Please apply it${asked ? "." : ", and could you give me a confirmation number?"}`, [
          p.title,
          p.term ?? "",
          ...(p.contract ? ["a contract"] : []),
        ], m);
      }
      case "counter": {
        const n = Number(value);
        if (!Number.isFinite(n) || n <= 0 || n >= p.price) return { refused: "A counter must be below the offered price" };
        return checked(`Could you do ${money(n)} a month?`, [], m);
      }
      case "leverage":
        return p.leverage ? checked(`${spoken(p.leverage)}. Can you get closer to that?`, [], m) : { refused: "This offer has no leverage" };
      case "ask_after_promo":
        return checked(`What will the price be after ${p.term ?? "the promo"}?`, [], m);
    }
  }
  if (c.kind === "InfoRequest") {
    if (action === "say_myself") return { text: `${firstName(m)} will tell you that directly. One moment, please.` };
    if (action === "send") {
      if (!value?.trim()) return { refused: "Nothing to send" };
      if (/ssn|social security/i.test(c.props.label)) return { refused: "Line never says an SSN" };
      // The value goes into the check but never into the reason.
      const hit = redLineHit([value, `My ${c.props.label}`], m.redLines);
      return hit ? { refused: hit } : { text: `It's ${digitsOut(value)}.` };
    }
  }
  if (c.kind === "Choice" && action === "choose") {
    if (!value || !c.props.options.includes(value)) return { refused: "Not an option on the card" };
    // Choosing anything but a "no" agrees to the question too ("Do you want the 2-year contract?" → "Yes").
    // An either/or question is answered by the option itself, which is always checked.
    const yes = /^\W*(?:yes|yeah|yep|sure|ok(?:ay)?)\b/i.test(value) || (affirms.test(value) && !/\bor\b/i.test(c.props.question));
    // An option that is an instruction ("No, counter with a lower price") is not said as it is written: the model
    // turns it into Line's words, a counter into a concrete price, under the same red lines.
    if (/^\W*(?:yes|no)\b\W+\w+\s+\w+|\b(?:counter|ask|request|decline|transfer|cancel|negotiate|push|escalate)\b/i.test(value))
      return lineForSay(m, transcript, `In answer to "${c.props.question}" the customer picked "${value}". Say it as Line's next line in natural words; a counter names one concrete monthly price (the target if it is below the current offer, else a small step down).`);
    return checked(`${spoken(value)}, please.`, yes ? [asStatement(c.props.question)] : [], m);
  }
  if (c.kind === "DeadEnd") {
    if (action === "retention") return { text: "I understand. Could you transfer me to the retention or loyalty team, please?" };
    if (action === "supervisor") return { text: "I understand. Could I speak with a supervisor, please?" };
    if (action === "end_with_letter") return { text: "Thank you for your time. We'll follow up in writing. Goodbye." };
  }
  return { refused: `No line for "${action}" on a ${c.kind} card` };
}

// `offered` comes first so the model reads the business's last turn before it decides; it is never used.
const SayOut = z.object({ offered: z.string(), crosses: z.string().nullable(), line: z.string() });
const sayFormat = zodOutputFormat(SayOut);
const label = (redLine: string) => redLine.replace(/-/g, " ");

const saySystem = (m: Mission) => `You are Line, an AI assistant on a phone call with ${m.business} on behalf of ${m.customer}. The customer typed what Line should say next. Read, decide, then write. Return JSON:
- offered: what the business last offered or asked, in under 15 words, and whether it includes anything a red line forbids ("$58 a month, no contract: nothing forbidden").
- crosses: a short reason that names the rule, e.g. "Red line: no new contract", only if saying it would (a) commit the customer to something a red line forbids, (b) claim that Line is human, or (c) speak as the customer in the first person (Line speaks for them, never as them). Else null.
- line: Line's next spoken line, 1-2 short sentences, polite and firm. "" when crosses is set.
A red line names what the customer must not end up with: "no contract" means the customer must not sign or accept a contract. These never cross: declining the forbidden thing, saying the customer does not want it, asking a question about it, a counter-offer, and accepting an offer the business described as free of it (an offer "with no contract" is safe under "no contract"). A plain yes crosses only when the business's last offer includes the forbidden thing. How long a price lasts ("for twelve months", "a 12-month promo") is a term, not a contract: only an explicit contract, commitment or agreement counts, and "no contract" from the business settles it.
Agree to nothing beyond what the customer typed. Never invent personal data (account numbers, PINs, addresses, dates of birth, card numbers): use only what the customer typed or the known facts.
Red lines: ${m.redLines.map(label).join("; ") || "none"}.`;

// A question read as what a "yes" to it agrees to.
const asStatement = (q: string) => q.replace(/\?/g, ".");
const affirms = /\b(?:yes|yeah|yep|sure|ok(?:ay)?|alright|all right|deal|agreed|perfect|great|absolutely|definitely|of course|fine|sounds good|that works|works for me|acceptable|let's do|let's go with|go with|go ahead|please do|i'll take|we'll take|i accept|we accept|count (?:me|us) in|put (?:me|us) down|sign (?:me|us) up)\b/i;

/**
 * Text the user typed → the line Line says, or why not. The model checks it first (`crosses`), then the code
 * net runs on its `line`, the only field that is ever spoken. An answer that does not parse is a refusal.
 */
export async function lineForSay(m: Mission, transcript: Turn[], text: string): Promise<Line> {
  const lastAgent = transcript.findLast((t) => t.speaker === "agent");
  const raw = await ask(
    saySystem(m),
    `${missionText(m)}\n\nTranscript:\n${transcriptText(transcript)}\n\nThe business last said: ${JSON.stringify(lastAgent?.text ?? "")}\nThe customer typed: ${JSON.stringify(text)}`,
    200,
    sayFormat,
    true,
  );
  const out = SayOut.partial({ offered: true }).safeParse(json(raw));
  if (!out.success) return { refused: "No line from the model" };
  if (out.data.crosses?.trim()) return { refused: out.data.crosses.trim() };
  // The model may still wrap its line in quotes or prefix it with a speaker.
  const line = straight(out.data.line).replace(/^\s*line\s*:\s*/i, "").replace(/^"([\s\S]*)"$/, "$1").trim();
  if (!/\w/.test(line)) return { refused: "No line from the model" };
  // Prose about refusing or red lines is never spoken, whatever the model marked.
  if (/\brefus|\bred[- ]lines?\b/i.test(line)) return { refused: "Refused" };
  // Numbers of 4+ digits must come from the user, the facts or the call, never from the model.
  const known = [text, ...m.facts, ...transcript.map((t) => t.text)].join(" ").replace(/[\s-]/g, "");
  if ((line.match(/\d[\d\s-]{2,}\d/g) ?? []).some((n) => !known.includes(n.replace(/[\s-]/g, ""))))
    return { refused: "The line has a number the user did not give" };
  const names = m.customer.trim().split(/\s+/).filter((n) => n.length > 1).map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
  const asCustomer = String.raw`\b(?:i am|i'm|this is|it's|my name is)\s+(?:(?:mr|ms|mrs)\.?\s+)?(?:${names})\b|\b(?:${names})(?:\s+\w+)?\s+(?:here|speaking)\b|\b(?:i am|i'm)\s+the account holder\b`;
  if (names && new RegExp(asCustomer, "i").test(line))
    return { refused: "Line never speaks as the customer" };
  // A yes agrees to what the business just said.
  return checked(line, affirms.test(line) && lastAgent ? [asStatement(lastAgent.text)] : [], m);
}

// ── Summary ────────────────────────────────────────────────────────────────────────────────────────────────

const SummaryOut = z.object({
  outcome: z.string(),
  agent: z.string().nullable(),
  confirmation: z.string().nullable(),
  before: z.number().nullable(),
  after: z.number().nullable(),
  remindOn: z.string().nullable(),
  facts: z.array(z.string()),
});
const summaryFormat = zodOutputFormat(SummaryOut);

/**
 * The call's Summary card as OpenUI Lang. Falls back to a plain outcome when the model's slots are invalid.
 * Only a Summary: the web renders the program's root, so a second statement (a Receipt) would never show.
 */
export async function summaryFor(m: Mission, transcript: Turn[], facts: string[]): Promise<string> {
  const today = new Date().toISOString().slice(0, 10);
  const text = await ask(
    `You write the result of a phone call Line, an AI assistant, made for a customer. Return JSON:
- outcome: what the call achieved, one sentence, only what the business confirmed. A discount ("$20 off") is stated as the monthly price it leads to when the price before the call is known ("Internet 500 lowered from $89 to $69 a month"); when it is not known, say plainly that it is $20 a month off and the new price was not stated.
- agent: the business's agent name and team as they said it, else null.
- confirmation: the confirmation or reference number, else null. Its letters in capitals, here and in outcome: the transcript comes from speech recognition, which writes "bw4471" for BW4471.
- before, after: monthly USD price before the call and the price agreed on the call, else null. after only if a deal was agreed; for an agreed discount, before minus the discount.
- remindOn: YYYY-MM-DD to check back (two weeks before an agreed promo ends), else null. Today is ${today}.
- facts: the 3 to 7 facts the outcome rests on, each once, short: the final offer and its conditions (price, contract, term), what Line would not agree to and why, the confirmation number, who agreed (name, team). Merge facts that say the same thing; when they disagree the later one wins, and an offer that was replaced is left out. The business is ${m.business}: never name it as speech recognition misheard it.
Never invent anything.`,
    `${missionText(m)}\n\nFacts confirmed on the call:\n${facts.map((f) => `- ${f}`).join("\n") || "- none"}\n\nTranscript:\n${transcriptText(transcript)}`,
    // An outcome, slots and up to seven facts: 300 tokens cut the JSON short, and a cut answer is no summary.
    800,
    summaryFormat,
  );
  const out = json(text) ?? {};
  if (Array.isArray(out.facts)) out.facts = out.facts.slice(0, 7);
  return toOpenUI("Summary", out) ?? toOpenUI("Summary", { outcome: `Call with ${m.business} ended` })!;
}

// ── Practice: an AI operator with a hidden floor ─────────────────────────────────────────────────────────

const OperatorOut = z.object({ say: z.string(), offer: z.number().nullable() });
const operatorFormat = zodOutputFormat(OperatorOut);

/**
 * The operator's words, clamped in code: a reply that offers or names a price below the floor (as "$45", "45 dollars",
 * "40 bucks"), or any percentage off, is replaced without naming the floor. Prices in words ("forty-five") are left
 * to the prompt, which asks for digits.
 */
export function clampToFloor(p: Persona, say: string, offer: number | null): string {
  const prices = [...say.matchAll(/\$\s?(\d[\d,]*(?:\.\d+)?)|(\d[\d,]*(?:\.\d+)?)\s*(?:dollars?|bucks)\b/gi)].map((x) =>
    Number((x[1] ?? x[2])!.replace(/,/g, "")),
  );
  const below = (offer != null && offer < p.floor) || prices.some((x) => x < p.floor) || /\d\s*%|\bpercent\b/i.test(say);
  if (!below) return say;
  return offer != null && offer >= p.floor ? `I can't go that low. The best I can do is ${money(offer)} a month.` : "I'm sorry, I can't go that low.";
}

/** The practice operator's next line. Line's turns are the caller; the operator's own turns are `agent`. */
export async function operatorReply(p: Persona, transcript: Turn[]): Promise<string> {
  const text = await ask(
    `You play a customer service agent at ${p.company} on a practice call. The caller wants a lower price for ${p.product}, now ${money(p.price)} a month.
Style: ${p.style}.
Lower the price only slowly, in small steps, when the caller pushes, mentions a competitor or threatens to cancel. Your lowest possible price is ${money(p.floor)} a month: never offer less, whatever the caller says, and never say that this is your limit until you reach it.
Answer in 1-2 short spoken sentences. Write prices as digits with a dollar sign. Do not repeat a lower price the caller named.
Return JSON: say = your words; offer = the monthly price you offer in them, or null.`,
    `Call so far (You = the agent, Caller = Line):\n${transcript.map((t) => `${t.speaker === "agent" ? "You" : "Caller"}: ${t.text}`).join("\n") || "(the call just connected: greet the caller)"}`,
    200,
    operatorFormat,
  );
  const out = OperatorOut.safeParse(json(text));
  if (!out.success || !out.data.say.trim()) return "Sorry, could you say that again?";
  return clampToFloor(p, out.data.say.trim(), out.data.offer);
}
