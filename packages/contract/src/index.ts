// The call contract (SPEC §4): call events web ⇄ call service, and the card props the brain writes and the
// web renders. Props are positional in OpenUI Lang, so their order here is the call order.
import { z } from "zod";

// `at`: milliseconds on the call's clock. The web only uses differences, so epoch or call-relative both work.
const at = z.number();

/** server → web, one JSON object per line. */
export const ServerEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("state"), state: z.enum(["dialing", "menu", "hold", "human", "ended"]), at }),
  z.object({ type: z.literal("menu"), step: z.string(), at }),
  z.object({ type: z.literal("utterance"), speaker: z.enum(["agent", "line"]), text: z.string(), final: z.boolean(), at }),
  z.object({ type: z.literal("fact"), id: z.string(), text: z.string(), at }),
  z.object({ type: z.literal("card"), id: z.string(), openui: z.string(), expiresAt: at.optional(), at }),
  // Line will not say what a tap on this card asked for (a red line), or could not: the card is open again.
  z.object({ type: z.literal("refused"), cardId: z.string(), reason: z.string(), at }),
  z.object({ type: z.literal("summary"), openui: z.string(), at }),
  // The card no longer applies (someone new is on the line): the screen closes it, a tap on it is ignored.
  z.object({ type: z.literal("withdrawn"), cardId: z.string(), at }),
  // The call was not started (public site: Line is busy, a limit was reached, a number it will not dial).
  z.object({ type: z.literal("error"), message: z.string(), at }),
]);
export type ServerEvent = z.infer<typeof ServerEvent>;

/** What the call is for, as the brain reads it. `redLines`: the texts of the red lines the user kept on. */
export const Mission = z.object({
  goal: z.string(),
  business: z.string(),
  customer: z.string().describe("Who Line calls for; the opening line names them"),
  target: z.number().optional().describe("Target monthly price in USD"),
  redLines: z.array(z.string()),
  facts: z.array(z.string()).describe("What the user already knows: plan, price, leverage"),
});
export type Mission = z.infer<typeof Mission>;

/** The AI operator of a practice: a company with a hidden floor price. */
export const Persona = z.object({
  company: z.string(),
  product: z.string(),
  price: z.number().describe("Monthly price in USD the operator starts from"),
  floor: z.number().describe("Lowest monthly price in USD the operator may agree to; never shown"),
  style: z.string().describe('How the operator talks, e.g. "friendly but firm"'),
});
export type Persona = z.infer<typeof Persona>;

/** E.164, e.g. +12125550147. */
const phone = z.string().regex(/^\+[1-9]\d{6,14}$/, "phone must be E.164, e.g. +12125550147");

/**
 * web → server. `start` comes first on the socket: a live call to `mission.phone`, or a practice against
 * an AI operator. `tap`: the user tapped a button on a card; `say`: free text fallback.
 */
export const ClientEvent = z.union([
  z.object({ type: z.literal("start"), mission: Mission.extend({ phone }) }),
  z.object({
    type: z.literal("start"),
    practice: Persona,
    target: z.number().positive().optional().describe("The user's own target monthly price in USD: the counter buttons start there"),
    redLines: z.array(z.string()).optional().describe("The mission's red lines: a practice refuses to cross them like a real call"),
  }),
  z.object({ type: z.literal("tap"), cardId: z.string(), action: z.string(), value: z.union([z.string(), z.number()]).optional() }),
  z.object({ type: z.literal("say"), text: z.string() }),
  z.object({ type: z.literal("join") }),
  z.object({ type: z.literal("hangup") }),
]);
export type ClientEvent = z.infer<typeof ClientEvent>;
export type Tap = Extract<ClientEvent, { type: "tap" }>;
export type Start = Extract<ClientEvent, { type: "start" }>;

export const OfferProps = z.object({
  title: z.string().describe("Plan or deal as the agent named it"),
  price: z.number().describe("Monthly price in USD"),
  term: z.string().optional().describe('How long the price holds, e.g. "12 months"'),
  contract: z.boolean().optional().describe("True if the offer needs a contract"),
  afterPromo: z.number().optional().describe("Monthly price in USD after the term, if the agent said it"),
  counters: z.array(z.number()).optional().describe("Counter prices in USD to offer as buttons"),
  leverage: z.string().optional().describe("One fact Line can mention, e.g. a competitor price"),
});

export const InfoRequestProps = z.object({
  label: z.string().describe('What the agent asks for, e.g. "Account PIN"'),
  hint: z.string().optional().describe("Why the agent needs it or the expected format"),
  digits: z.number().int().optional().describe("Length when the value is all digits"),
});

export const ChoiceProps = z.object({
  question: z.string().describe("What the user picks"),
  options: z.array(z.string()).describe("Options as the agent offered them, e.g. time slots"),
});

export const DeadEndProps = z.object({
  reason: z.string().describe("What the agent said that blocks the goal"),
});

export const FactListProps = z.object({
  facts: z.array(z.string()).describe("Facts the agent confirmed, oldest first"),
  title: z.string().optional(),
});

export const ReceiptProps = z.object({
  source: z.string().describe("Where the data came from"),
  cost: z.number().describe("What the lookup cost in USD"),
  detail: z.string().optional().describe("What was looked up"),
});

export const SummaryProps = z.object({
  outcome: z.string().describe("What the call achieved, one sentence"),
  agent: z.string().optional().describe('Agent name and team, e.g. "Maria, loyalty team"'),
  confirmation: z.string().optional().describe("Confirmation or reference number the agent gave"),
  before: z.number().optional().describe("Monthly price in USD before the call"),
  after: z.number().optional().describe("Monthly price in USD agreed on the call"),
  remindOn: z.string().optional().describe("Date to check back, YYYY-MM-DD, e.g. two weeks before a promo ends"),
  facts: z.array(z.string()).optional().describe("The few facts the outcome rests on, merged, each once; shown beside the card"),
});
