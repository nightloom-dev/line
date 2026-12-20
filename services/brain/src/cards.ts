// Cards as OpenUI Lang. The model fills slots, code writes the program: `root = Offer("Internet 500", 65, ...)`.
import { z } from "zod";

// Props are positional in OpenUI Lang, so the key order here is the order the web reads them in
// (apps/web/src/cards/contract.ts). ponytail: a copy of the web's card schemas, the brain may not import
// apps/web; import them from packages/contract once it carries them.
export const cardProps = {
  Offer: z.object({
    title: z.string().min(1),
    price: z.number().positive(),
    term: z.string().min(1).optional(),
    contract: z.boolean().optional(),
    afterPromo: z.number().positive().optional(),
    counters: z.array(z.number().positive()).optional(),
    leverage: z.string().min(1).optional(),
  }),
  InfoRequest: z.object({
    label: z.string().min(1),
    hint: z.string().min(1).optional(),
    digits: z.number().int().positive().optional(),
  }),
  Choice: z.object({
    question: z.string().min(1),
    options: z.array(z.string().min(1)).min(1),
  }),
  DeadEnd: z.object({
    reason: z.string().min(1),
  }),
  Summary: z.object({
    outcome: z.string().min(1),
    agent: z.string().min(1).optional(),
    confirmation: z.string().min(1).optional(),
    before: z.number().positive().optional(),
    after: z.number().positive().optional(),
    remindOn: z.iso.date().optional(),
    facts: z.array(z.string().min(1)).max(7).optional(),
  }),
};
export type Kind = keyof typeof cardProps;
export type PropsOf<K extends Kind> = z.infer<(typeof cardProps)[K]>;

// A skipped slot: null, undefined or an empty string (the model writes "" for an optional text it has not got).
const dropNulls = (o: object) => Object.fromEntries(Object.entries(o).filter(([, v]) => v != null && v !== ""));

/**
 * One OpenUI Lang statement for a card, or undefined (with a warning) when a required prop does not fit the card.
 * Arguments are positional: skipped ones in the middle are `null`, trailing ones are left off.
 */
export function toOpenUI<K extends Kind>(kind: K, props: unknown): string | undefined {
  const slots: Record<string, unknown> | undefined = props && typeof props === "object" ? dropNulls(props) : undefined;
  let parsed = cardProps[kind].safeParse(slots);
  // One bad optional slot (a summary's date) costs only that slot: drop the failing slots and try once more.
  if (!parsed.success && slots) {
    for (const issue of parsed.error.issues) delete slots[String(issue.path[0])];
    parsed = cardProps[kind].safeParse(slots);
  }
  if (!parsed.success) {
    console.warn(`brain: dropped an invalid ${kind} card: ${parsed.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ")}`);
    return undefined;
  }
  const args = Object.keys(cardProps[kind].shape).map((key) => (parsed.data as Record<string, unknown>)[key] ?? null);
  while (args.length > 0 && args.at(-1) === null) args.pop();
  // OpenUI Lang literals (strings, numbers, booleans, null, arrays) are written as JSON writes them.
  return `root = ${kind}(${args.map((a) => JSON.stringify(a)).join(", ")})`;
}

/** The kind and props of a one-statement card program, as `toOpenUI` writes it; undefined for anything else. */
export function readCard(openui: string): { [K in Kind]: { kind: K; props: PropsOf<K> } }[Kind] | undefined {
  const m = /^root\s*=\s*(\w+)\(([\s\S]*)\)$/.exec(openui.trim());
  if (!m || !(m[1]! in cardProps)) return undefined;
  const kind = m[1] as Kind;
  let args: unknown[];
  try {
    args = JSON.parse(`[${m[2]}]`);
  } catch {
    return undefined;
  }
  const keys = Object.keys(cardProps[kind].shape);
  const parsed = cardProps[kind].safeParse(dropNulls(Object.fromEntries(keys.map((k, i) => [k, args[i]]))));
  return parsed.success ? ({ kind, props: parsed.data } as never) : undefined;
}
