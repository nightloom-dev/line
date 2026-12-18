import { createLibrary, createParser, defineComponent } from "@openuidev/lang-core";
import { readFileSync, readdirSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cardProps, readCard } from "../src/cards.ts";
import {
  clampToFloor,
  hear,
  holdPhrase,
  lineForSay,
  lineForTap,
  openingLine,
  operatorReply,
  redLineHit,
  setClient,
  summaryFor,
  type Card,
  type Mission,
  type Persona,
} from "../src/index.ts";

// No network: every model call goes to this mock, which answers with the queued texts in order.
const create = vi.fn();
const answer = (text: string | object) =>
  create.mockResolvedValueOnce({ content: [{ type: "text", text: typeof text === "string" ? text : JSON.stringify(text) }] });
let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  create.mockReset();
  setClient({ messages: { create } } as never);
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

const mission: Mission = {
  goal: "Lower the internet bill",
  business: "Brightwave Internet",
  customer: "Alex Rivera",
  target: 55,
  redLines: ["No new contract", "no autopay", "No TV or phone bundle"],
  facts: ["Cascade Fiber sells 500 Mbps for $45/mo at this address, no contract."],
};
const card = (openui: string): Card => ({ id: "c-1", openui });
const offer = (contract: boolean) => card(`root = Offer("Internet 500", 65, "12 months", ${contract}, 89, [55, 60])`);

// The web's renderer runs on the same OpenUI parser (lang-core); this library has the same names and props in the same order.
const parser = createParser(
  createLibrary({
    components: Object.entries(cardProps).map(([name, props]) => defineComponent({ name, props, description: name, component: null })),
  }).toJSONSchema(),
);
const parse = (openui: string) => {
  const r = parser.parse(openui);
  expect(r.meta.errors).toEqual([]);
  return r.root!;
};

describe("red lines", () => {
  it("refuses accepting an offer that needs a contract when the user ruled contracts out", async () => {
    expect(await lineForTap(mission, [], offer(true), "accept")).toEqual({ refused: "Red line: No new contract" });
    expect(await lineForTap(mission, [], offer(false), "accept")).toEqual({
      text: "That works: Internet 500 at $65 a month. Please apply it, and could you give me a confirmation number?",
    });
  });

  it("refuses agreeing to a red-line topic but not refusing it or asking about it", () => {
    expect(redLineHit(["Sure, set up autopay for me."], mission.redLines)).toBe("Red line: no autopay");
    expect(redLineHit(["Yes, add the TV bundle."], mission.redLines)).toBe("Red line: No TV or phone bundle");
    expect(redLineHit(["I'd like it without autopay.", "Does it need a contract?", "No new contract, please."], mission.redLines)).toBeUndefined();
    expect(redLineHit(["Sure, sign the contract."], ["no-contract"])).toBe("Red line: no-contract");
  });

  it("never says an SSN, a card number or that it is human, whatever the red lines", () => {
    expect(redLineHit(["It's 123-45-6789."], [])).toBe("Line never says an SSN");
    expect(redLineHit(["The card is 4111 1111 1111 1111."], [])).toBe("Line never says a payment card number");
    expect(redLineHit(["I'm a real person, not a bot."], [])).toBe("Line never claims to be human");
    expect(redLineHit(["The account is 8802 4471."], [])).toBeUndefined();
  });

  it("speaks a secret once and keeps it out of a refusal", async () => {
    const info = card('root = InfoRequest("Account number")');
    expect(await lineForTap(mission, [], info, "send", "8802 4471")).toEqual({ text: "It's 8 8 0 2, 4 4 7 1." });
    const refused = await lineForTap(mission, [], info, "send", "123-45-6789");
    expect(refused).toEqual({ refused: "Line never says an SSN" });
    expect(JSON.stringify(refused)).not.toContain("6789");
  });

  it("says no more than the tap: counters below the offer, options from the card", async () => {
    expect(await lineForTap(mission, [], offer(false), "counter", "55")).toEqual({ text: "Could you do $55 a month?" });
    expect(await lineForTap(mission, [], offer(false), "counter", "70")).toHaveProperty("refused");
    const choice = card('root = Choice("Which cassette?", ["12-speed, $89", "11-speed, $64"])');
    expect(await lineForTap(mission, [], choice, "choose", "12-speed, $89")).toEqual({ text: "12-speed, $89, please." });
    expect(await lineForTap(mission, [], choice, "choose", "both")).toEqual({ refused: "Not an option on the card" });
  });

  it("checks typed text after the model: red lines, refusals and invented numbers", async () => {
    answer("Okay, please go ahead and sign me up for the two-year contract.");
    expect(await lineForSay(mission, [], "take the 2 year deal")).toEqual({ refused: "Red line: No new contract" });
    answer("REFUSE: needs the account PIN");
    expect(await lineForSay(mission, [], "give them my PIN")).toEqual({ refused: "needs the account PIN" });
    answer("Sure, the account number is 5551 2345.");
    expect(await lineForSay(mission, [], "give them the account number")).toEqual({ refused: "The line has a number the user did not give" });
    answer("Do you have any cheaper plans without a contract?");
    expect(await lineForSay(mission, [], "ask about cheaper plans")).toEqual({ text: "Do you have any cheaper plans without a contract?" });
  });
});

describe("hear", () => {
  const heard = (card: object | null, extra: object = {}) => ({ state: "human", press: null, step: null, facts: ["Offer $65/mo"], card, ...extra });

  it("turns an offer into an Offer card the web's parser reads, with counters from the target and leverage from the facts", async () => {
    answer(
      heard({
        kind: "Offer",
        title: 'Internet 500 "loyalty"',
        price: 65,
        term: "12 months",
        contract: false,
        afterPromo: 89,
        leverage: "Cascade Fiber sells 500 Mbps for $45/mo at this address, no contract",
      }),
    );
    const h = await hear(mission, [], "I can do sixty-five a month for twelve months, no contract, then eighty-nine.");
    expect(h.state).toBe("human");
    expect(h.facts).toEqual(["Offer $65/mo"]);
    expect(h.card!.id).toMatch(/^offer-[0-9a-f]{8}$/);
    expect(parse(h.card!.openui)).toMatchObject({
      typeName: "Offer",
      props: { title: 'Internet 500 "loyalty"', price: 65, contract: false, afterPromo: 89, counters: [55, 60], leverage: mission.facts[0] },
    });
  });

  it("drops leverage the model made up", async () => {
    answer(heard({ kind: "Offer", title: "Internet 500", price: 65, term: null, contract: null, afterPromo: null, leverage: "Verizon is $20" }));
    const h = await hear(mission, [], "Sixty-five a month.");
    expect(parse(h.card!.openui).props).toEqual({ title: "Internet 500", price: 65, term: null, contract: null, afterPromo: null, counters: [55, 60] });
  });

  it("drops an invalid card with a warning and keeps the rest", async () => {
    answer(heard({ kind: "Offer", title: "Internet 500", price: "sixty-five" }));
    const h = await hear(mission, [], "Sixty-five a month.");
    expect(h).toEqual({ state: "human", facts: ["Offer $65/mo"] });
    expect(warn).toHaveBeenCalledOnce();

    answer(heard({ kind: "Choice", question: "Which day?", options: [] }));
    expect((await hear(mission, [], "Which day works?")).card).toBeUndefined();

    answer("not json at all");
    expect(await hear(mission, [], "Hello?")).toEqual({ facts: [] });
  });

  it("presses menu digits and nothing else", async () => {
    answer(heard(null, { state: "menu", press: "2", step: "pressed 2 — billing", facts: [] }));
    expect(await hear(mission, [], "For billing, press 2.")).toEqual({ state: "menu", menu: { digits: "2", step: "pressed 2 — billing" }, facts: [] });
    answer(heard(null, { state: "menu", press: "two", step: "x", facts: [] }));
    expect((await hear(mission, [], "For billing, press 2.")).menu).toBeUndefined();
  });

  it("gives cards ids that differ within a call", async () => {
    const dead = heard({ kind: "DeadEnd", reason: "We can't lower it." });
    answer(dead);
    answer(dead);
    const [a, b] = [await hear(mission, [], "No."), await hear(mission, [], "No.")];
    expect(a.card!.id).not.toBe(b.card!.id);
  });
});

describe("cards in the web's syntax", () => {
  // The web owner's sample logs are what the renderer is tested on; every card in them must read the same here.
  const dir = new URL("../../../apps/web/src/call/samples/", import.meta.url);
  const programs = readdirSync(dir)
    .flatMap((f) => readFileSync(new URL(f, dir), "utf8").trim().split("\n"))
    .map((l) => JSON.parse(l) as { type: string; openui?: string })
    .filter((e) => e.openui)
    .map((e) => e.openui!);

  it("reads every sample card and summary with the same props as the parser", () => {
    expect(programs.length).toBeGreaterThan(5);
    for (const openui of programs) {
      const root = parse(openui);
      const ours = readCard(openui);
      expect(ours?.kind).toBe(root.typeName);
      expect(ours?.props).toEqual(Object.fromEntries(Object.entries(root.props).filter(([, v]) => v != null)));
    }
  });
});

describe("summary", () => {
  it("writes a Summary the parser reads, and falls back when the slots are invalid", async () => {
    answer({ outcome: "Internet 500 lowered to $50/mo", agent: "Maria, loyalty team", confirmation: "BW-48213-K", before: 89, after: 50, remindOn: "2027-12-14" });
    expect(parse(await summaryFor(mission, [], []))).toMatchObject({
      typeName: "Summary",
      props: { outcome: "Internet 500 lowered to $50/mo", confirmation: "BW-48213-K", before: 89, after: 50, remindOn: "2027-12-14" },
    });
    answer({ outcome: "", agent: null, confirmation: null, before: null, after: null, remindOn: "next week" });
    expect(await summaryFor(mission, [], [])).toBe('root = Summary("Call with Brightwave Internet ended")');
  });
});

describe("disclosure", () => {
  it("opens as an AI calling for the customer, with the goal", () => {
    expect(openingLine(mission)).toBe(
      "Hi, this is an AI assistant calling on behalf of Alex Rivera. This call may be recorded. Alex would like to lower the internet bill.",
    );
    expect(holdPhrase()).toMatch(/moment|second/);
  });
});

describe("practice operator", () => {
  const p: Persona = { company: "Brightwave", product: "Internet 500", price: 89, floor: 55, style: "friendly, firm" };

  it("never goes below the floor, whatever the model says", async () => {
    expect(clampToFloor(p, "Okay, $45 a month it is.", 45)).toBe("The best I can do is $55 a month.");
    expect(clampToFloor(p, "Fine, $40 works.", null)).toBe("I'm sorry, I can't go that low.");
    expect(clampToFloor(p, "I can't match $45, but $60 works.", 60)).toBe("I can't go that low. The best I can do is $60 a month.");
    expect(clampToFloor(p, "I can do $65 a month.", 65)).toBe("I can do $65 a month.");

    answer({ say: "You got me, $49 a month.", offer: 49 });
    expect(await operatorReply(p, [{ speaker: "line", text: "Cascade is $45. Can you do $49?" }])).toBe("The best I can do is $55 a month.");
    answer("garbage");
    expect(await operatorReply(p, [])).toBe("Sorry, could you say that again?");
  });
});

it("calls the fast model with no thinking and structured output for hear", async () => {
  answer({ state: null, press: null, step: null, facts: [], card: null });
  await hear(mission, [], "Hello?");
  const params = create.mock.calls[0]![0];
  expect(params).toMatchObject({ model: "claude-haiku-5-5", thinking: { type: "disabled" }, output_config: { effort: "low", format: { type: "json_schema" } } });
  expect(params.max_tokens).toBeLessThanOrEqual(400);
});
