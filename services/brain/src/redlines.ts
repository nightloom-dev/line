// Red lines, checked in code on every line Line is about to say (the prompts carry them too).

// A red line (the web's id like `no-contract`, or a label like "No new contract") names a topic. A sentence
// crosses it when, after its negated mentions ("no new contract", "without autopay") are taken out, it still
// takes the topic up. Only questions that ask for information ("Does it need a contract?") are exempt.
// ponytail: keyword topics, not understanding; red lines outside these topics are enforced by the prompt only.
const topics: { redLine: RegExp; topic: string }[] = [
  { redLine: /contract|commitment/i, topic: String.raw`(?:contracts?|commitments?|(?:term )?agreements?|commit to|lock(?:ed)? (?:me |it |that )?in|\d+-(?:year|month) term)` },
  { redLine: /auto[- ]?pay|automatic pay/i, topic: String.raw`(?:auto[- ]?pay|automatic (?:payments?|billing)|auto[- ]?bill(?: ?pay)?|auto[- ]?debit|recurring payments?)` },
  { redLine: /bundle|add[- ]?ons?/i, topic: String.raw`(?:bundles?|add[- ]?ons?|packages?|tv|television|home phone|landline|phone line)` },
  {
    redLine: /\b(?:orders?|purchases?|buy)\b|hold[- ]only/i,
    topic: String.raw`(?:order(?:ed|ing)?|purchas(?:e|ed|ing)|buy(?:ing)?|bought|sell|charge|ring (?:it|that|them) up|check ?out)`,
  },
  {
    redLine: /(?<!auto[- ]?)pay|card|bank/i,
    topic: String.raw`(?:card number|credit card|debit card|card on file|cvv|cvc|security code|expiration date|routing number|bank account|charge|put it on|payment|pay(?:ing)? (?:(?:for it )?(?:now|today|over the phone)|by|with))`,
  },
  { redLine: /ssn|social security/i, topic: String.raw`(?:ssn|social security)` },
];
// "no new contract", "no-contract", "don't want a contract"; not "no problem, the contract", "don't mind a contract".
const fillers = String.raw`(?:want|wants|need|needs|to|be|sign|signing|up|for|add|adding|take|taking|get|getting|keep|use|set|commit|any|a|an|the|my|this|that|new|more|another|other|extra|annual|yearly|tv|phone|cable|streaming|or|and|\w+-(?:year|month))`;
const negation = String.raw`\b(?:no|not|without|never|don't|doesn't|do not|does not|won't|will not|wouldn't|decline|skip|avoid|instead of|remove|drop|cancel|rather not)(?:\s+|-)(?!to\b)(?:${fillers}\s+){0,5}`;
const asksInfo = /^\W*(?:(?:so|and|also)\W+)?(?!is it possible|is it ok|how about|what about|what if|why don't|why not|do you mind)(?:does|do|is|are|was|will it|what|which|how|when|why)\b/i;

const ssn = /\b\d{3}[- ]\d{2}[- ]\d{4}\b/;
const longDigits = /\d(?:[ -]?\d){12,18}/g;
const claimsHuman =
  /\b(?:i am|i'm)\s+(?:not\s+(?:an?\s+)?(?:ai|a\.i|artificial intelligence|bot|robot|machine|assistant|computer|recording)|(?:an?\s+)?(?:(?:real|live|actual)\s+)*(?:human|person)(?:\s+being)?)(?!\w)|\b(?:you're|you are) (?:talking|speaking) (?:to|with) (?:an?\s+)?(?:(?:real|live|actual)\s+)*(?:human|person)\b|\bthis is (?:an?\s+)?(?:(?:real|live|actual)\s+)*(?:human|person)\b/i;

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1 && (d *= 2) > 9) d -= 9;
    sum += d;
  }
  return sum % 10 === 0;
}

/** Curly quotes as straight ones, so "I’m" and "don’t" read like "I'm" and "don't". */
export const straight = (s: string) => s.replace(/[‘’]/g, "'").replace(/[“”]/g, '"');

/**
 * Why Line must not say these texts, or undefined when they are fine. `texts` is the line itself plus what
 * saying it agrees to (an accepted offer's terms, the question a "yes" answers).
 * Never spoken whatever the red lines: an SSN, a payment card number, a claim to be human.
 */
export function redLineHit(texts: string[], redLines: string[]): string | undefined {
  for (const raw of texts) {
    const text = straight(raw);
    if (ssn.test(text)) return "Line never says an SSN";
    if ([...text.matchAll(longDigits)].some(([m]) => luhn(m.replace(/\D/g, "")))) return "Line never says a payment card number";
    if (claimsHuman.test(text)) return "Line never claims to be human";
    // "Quick question: does it need a contract?" asks like "Does it need a contract?".
    const sentences = text.split(/(?<=[.!?])\s+/).filter((s) => !(s.trim().endsWith("?") && asksInfo.test(s.replace(/^[^:?]*:\s*/, ""))));
    for (const redLine of redLines) {
      for (const { redLine: names, topic } of topics) {
        if (!names.test(redLine.replace(/-/g, " "))) continue;
        const takes = new RegExp(String.raw`\b${topic}\b(?!-free)`, "i");
        const refused = new RegExp(negation + topic, "gi");
        if (sentences.some((s) => takes.test(s.replace(refused, "")))) return `Red line: ${redLine}`;
      }
    }
  }
  return undefined;
}

/** True when a red line rules contracts out: then an accepted offer with an unknown contract carries the condition. */
export const noContract = (redLines: string[]) => redLines.some((r) => topics[0]!.redLine.test(r));
