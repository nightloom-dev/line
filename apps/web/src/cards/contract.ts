// Call events and card props from the call contract (SPEC §4).
// These move to packages/contract when it lands: the brain needs the same
// schemas to write cards, and the web needs them to render.
// Props are positional in OpenUI Lang, so their order here is the call order.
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
  z.object({ type: z.literal("summary"), openui: z.string(), at }),
]);
export type ServerEvent = z.infer<typeof ServerEvent>;

/** web → server. `tap`: the user tapped a button on a card; `say`: free text fallback. */
export const ClientEvent = z.discriminatedUnion("type", [
  z.object({ type: z.literal("tap"), cardId: z.string(), action: z.string(), value: z.union([z.string(), z.number()]).optional() }),
  z.object({ type: z.literal("say"), text: z.string() }),
  z.object({ type: z.literal("join") }),
  z.object({ type: z.literal("hangup") }),
]);
export type ClientEvent = z.infer<typeof ClientEvent>;
export type Tap = Extract<ClientEvent, { type: "tap" }>;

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
});
