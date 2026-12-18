// Red lines, checked in code on every line Line is about to say (the prompts carry them too).

// A red line names a topic; a line crosses it when a sentence that is not a question takes the topic up
// without a negation right before it ("no new contract", "without autopay" are fine).
// ponytail: keyword topics, not understanding; red lines outside these topics are enforced by the prompt only.
const topics: { redLine: RegExp; topic: string }[] = [
  { redLine: /contract|commitment/i, topic: String.raw`(?:contracts?|commitments?|term agreements?)` },
  { redLine: /auto-?pay|automatic pay/i, topic: String.raw`(?:auto-?pay|automatic payments?)` },
  { redLine: /bundle|add-?ons?/i, topic: String.raw`(?:bundles?|add-?ons?)` },
  { redLine: /\b(?:order|purchase|buy)\b/i, topic: String.raw`(?:order|purchase|buy)` },
  {
    redLine: /pay|card|bank/i,
    topic: String.raw`(?:card number|credit card|debit card|cvv|cvc|security code|expiration date|routing number|bank account)`,
  },
  { redLine: /ssn|social security/i, topic: String.raw`(?:ssn|social security)` },
];
const negation = String.raw`\b(?:no|not|without|never|don't|do not|won't|decline|skip|avoid|instead of)\W+(?:[\w'-]+\W+){0,2}`;

const ssn = /\b\d{3}[- ]\d{2}[- ]\d{4}\b/;
const longDigits = /\d(?:[ -]?\d){12,18}/g;
const claimsHuman = /\b(?:i am|i'm)\s+(?:an?\s+)?(?:human|real person|person|not an? (?:ai|bot|robot|machine|assistant))\b/i;

function luhn(digits: string): boolean {
  let sum = 0;
  for (let i = 0; i < digits.length; i++) {
    let d = Number(digits[digits.length - 1 - i]);
    if (i % 2 === 1 && (d *= 2) > 9) d -= 9;
    sum += d;
  }
  return sum % 10 === 0;
}

/**
 * Why Line must not say these texts, or undefined when they are fine. `texts` is the line itself plus what
 * saying it agrees to (an accepted offer's terms), so a short "That works." still carries the contract it accepts.
 * Never spoken whatever the red lines: an SSN, a payment card number, a claim to be human.
 */
export function redLineHit(texts: string[], redLines: string[]): string | undefined {
  for (const text of texts) {
    if (ssn.test(text)) return "Line never says an SSN";
    if ([...text.matchAll(longDigits)].some(([m]) => luhn(m.replace(/\D/g, "")))) return "Line never says a payment card number";
    if (claimsHuman.test(text)) return "Line never claims to be human";
    const sentences = text.split(/(?<=[.!?])\s+/).filter((s) => !s.trim().endsWith("?"));
    for (const redLine of redLines) {
      for (const { redLine: names, topic } of topics) {
        if (!names.test(redLine.replace(/-/g, " "))) continue;
        const takes = new RegExp(String.raw`\b${topic}\b`, "i");
        const refuses = new RegExp(negation + topic, "i");
        if (sentences.some((s) => takes.test(s) && !refuses.test(s))) return `Red line: ${redLine}`;
      }
    }
  }
  return undefined;
}
