// The brain's functions with fixed rules instead of a model, injected into the call server by the tests.
import type { Card, Heard, Mission, Persona, Turn } from "@line/brain";

type Line = { text: string } | { refused: string };

let cards = 0;

export const openingLine = (m: Mission) =>
  `Hi, this is an AI assistant calling on behalf of ${m.customer}. This call may be recorded. ${m.goal}.`;

export const holdPhrase = () => "One moment, please.";
export { quickLine } from "@line/brain";

export async function hear(_m: Mission, _transcript: Turn[], utterance: string): Promise<Heard> {
  const digits = /press (\d)/i.exec(utterance)?.[1];
  if (digits) return { state: "menu", menu: { digits, step: `pressed ${digits}` }, facts: [] };
  if (/please hold|on hold|transfer you/i.test(utterance)) return { state: "hold", facts: [] };
  const price = /\$(\d+)/.exec(utterance)?.[1];
  const name = /\bthis is (\w+)/i.exec(utterance)?.[1];
  if (!price) return { state: "human", facts: [], ...(name && { newPerson: name }) };
  return {
    state: "human",
    facts: [`Offered $${price}/mo`],
    card: { id: `offer-${++cards}`, openui: `root = Offer("Offer", ${price})` },
  };
}

export async function lineForTap(_m: Mission, _t: Turn[], _card: Card, action: string, value?: string | number): Promise<Line> {
  if (action === "accept") return { text: "Yes, let's do that." };
  if (action === "counter") return { text: `Could you do ${value} dollars a month?` };
  return { text: value === undefined ? action : `${action}: ${value}` };
}

export async function lineForSay(_m: Mission, _t: Turn[], text: string): Promise<Line> {
  return { text };
}

export async function summaryFor(m: Mission, _t: Turn[], facts: string[]): Promise<string> {
  return `root = Summary(${JSON.stringify(facts.at(-1) ?? `Called ${m.business}`)})`;
}

export async function operatorReply(p: Persona, transcript: Turn[]): Promise<string> {
  const said = transcript.filter((t) => t.speaker === "agent").length;
  if (said === 0) return `Thanks for calling ${p.company}. I see ${p.product} at $${p.price} a month. How can I help?`;
  return `The best I can do is $${Math.max(p.floor, p.price - 10 * said)} a month.`;
}
