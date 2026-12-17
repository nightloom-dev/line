// Card props and the tap event from the call contract (SPEC §4).
// These move to packages/contract when it lands: the brain needs the same
// schemas to write cards, and the web needs them to render.
// Props are positional in OpenUI Lang, so their order here is the call order.
import { z } from "zod";

/** web → server: the user tapped a button on a card. */
export type Tap = { type: "tap"; cardId: string; action: string; value?: string | number };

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
