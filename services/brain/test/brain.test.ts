import { createLibrary, createParser, defineComponent } from "@openuidev/lang-core";
import { existsSync, readFileSync, readdirSync } from "node:fs";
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
    answer({ crosses: null, line: "Okay, please go ahead and sign me up for the two-year contract." });
    expect(await lineForSay(mission, [], "take the 2 year deal")).toEqual({ refused: "Red line: No new contract" });
    answer({ crosses: "needs the account PIN", line: "" });
    expect(await lineForSay(mission, [], "give them my PIN")).toEqual({ refused: "needs the account PIN" });
    answer({ crosses: null, line: "Sure, the account number is 5551 2345." });
    expect(await lineForSay(mission, [], "give them the account number")).toEqual({ refused: "The line has a number the user did not give" });
    answer({ crosses: null, line: "Do you have any cheaper plans without a contract?" });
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
    const [a, b] = [await hear(mission, [], "No, we can't."), await hear(mission, [], "No, we can't.")];
    expect(a.card!.id).not.toBe(b.card!.id);
  });

  it("never makes a dead end of a bare yes or no: it answers whatever the question was", async () => {
    answer(heard({ kind: "DeadEnd", reason: "The business refused" }));
    expect((await hear(mission, [{ speaker: "line", text: "Can you confirm there's no TV or phone bundle?" }], "Nope.")).card).toBeUndefined();
  });

  it("an announced transfer is a hold, never a dead end", async () => {
    answer(heard({ kind: "DeadEnd", reason: "They cannot go lower" }));
    const h = await hear(mission, [], "I can't go lower. Let me transfer you to our loyalty team. One moment.");
    expect(h.card).toBeUndefined();
    expect(h.state).toBe("hold");
  });

  it("reads the new person on the line", async () => {
    answer({ state: "human", press: null, step: null, facts: [], card: null, newPerson: "Dana, loyalty team" });
    expect((await hear(mission, [], "Loyalty team, this is Dana.")).newPerson).toBe("Dana, loyalty team");
    answer({ state: "human", press: null, step: null, facts: [], card: null, newPerson: null });
    expect((await hear(mission, [], "It's just Zint.")).newPerson).toBeUndefined();
  });
});

describe("taps in natural words", () => {
  it("says a Choice option that is an instruction in Line's words, and a plain option as it is", async () => {
    const choice = { id: "choice-1", openui: 'root = Choice("Do you want the $65 plan?", ["Yes, take it", "No, counter with a lower price", "Tuesday at 3"])' };
    answer({ offered: "$65 plan", crosses: null, line: "Could you do $55 a month instead?" });
    expect(await lineForTap(mission, [], choice, "choose", "No, counter with a lower price")).toEqual({ text: "Could you do $55 a month instead?" });
    expect(create.mock.lastCall![0].messages[0].content).toMatch(/customer picked .{1,3}No, counter with a lower price/);
    expect(await lineForTap(mission, [], choice, "choose", "Tuesday at 3")).toEqual({ text: "Tuesday at 3, please." });
  });

  it("asks for a confirmation number once a call", async () => {
    const offer = { id: "offer-1", openui: 'root = Offer("Internet 500", 55, null, false)' };
    expect((await lineForTap(mission, [], offer, "accept")) as { text: string }).toMatchObject({ text: expect.stringMatching(/confirmation number\?$/) });
    const after = [{ speaker: "agent" as const, text: "We don't have confirmation numbers, check the website." }];
    expect(await lineForTap(mission, after, offer, "accept")).toEqual({ text: "That works: Internet 500 at $55 a month. Please apply it." });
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
    answer({ outcome: "Lowered to $69/mo", agent: null, confirmation: "BW4479", before: 89, after: 69, remindOn: null, facts: ["$20/mo off Internet 500, no contract", "Confirmation BW4479"] });
    expect(parse(await summaryFor(mission, [], [])).props).toMatchObject({ after: 69, facts: ["$20/mo off Internet 500, no contract", "Confirmation BW4479"] });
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
    expect(clampToFloor(p, "Okay, $45 a month it is.", 45)).toBe("I'm sorry, I can't go that low.");
    expect(clampToFloor(p, "Fine, $40 works.", null)).toBe("I'm sorry, I can't go that low.");
    expect(clampToFloor(p, "I can't match $45, but $60 works.", 60)).toBe("I can't go that low. The best I can do is $60 a month.");
    expect(clampToFloor(p, "I can do $65 a month.", 65)).toBe("I can do $65 a month.");

    answer({ say: "You got me, $49 a month.", offer: 49 });
    expect(await operatorReply(p, [{ speaker: "line", text: "Cascade is $45. Can you do $49?" }])).toBe("I'm sorry, I can't go that low.");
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

describe("review fixes", () => {
  const R = ["No new contract", "no autopay", "No TV or phone bundle"];

  it("M1: a negation word that is not about the topic does not hide it", () => {
    for (const t of ["No problem, the contract is fine.", "No, the contract is fine.", "I don't mind a contract.", "Not bad, contract it is.", "No worries, autopay is fine."])
      expect(redLineHit([t], R), t).toBeDefined();
  });

  it("M2: only information questions are exempt", () => {
    for (const t of ["Could you sign me up for the two-year contract?", "Can you add the TV bundle to my account?", "Sure, add autopay, okay?"])
      expect(redLineHit([t], R), t).toBeDefined();
    for (const t of ["Does it need a contract?", "What will the price be after 12 months?", "I’d like it without autopay.", "I don’t want a contract."])
      expect(redLineHit([t], R), t).toBeUndefined();
  });

  it("M3: a negated mention does not hide an affirmative one, and the contract flag is checked on its own", async () => {
    expect(redLineHit(["I don't want a contract, but if needed, sign the contract."], R)).toBeDefined();
    const promo = card('root = Offer("No-contract promo", 50, "24 months", true)');
    expect(await lineForTap(mission, [], promo, "accept")).toHaveProperty("refused");
    const free = card('root = Offer("No-contract promo", 50, "24 months", false)');
    expect(await lineForTap(mission, [], free, "accept")).toHaveProperty("text");
  });

  it("M4: a yes carries the terms it agrees to", async () => {
    const t = [{ speaker: "agent" as const, text: "I can do $50 a month if you sign a two-year contract." }];
    answer({ crosses: null, line: "Yes, that sounds great, let's do it." });
    expect(await lineForSay(mission, t, "yes")).toHaveProperty("refused");
    const ask = [{ speaker: "agent" as const, text: "Do you want autopay?" }];
    answer({ crosses: null, line: "Sure, go ahead." });
    expect(await lineForSay(mission, ask, "sure")).toHaveProperty("refused");
    const choice = card('root = Choice("Do you want the 2-year contract to get $50?", ["Yes", "No"])');
    expect(await lineForTap(mission, [], choice, "choose", "Yes")).toHaveProperty("refused");
    expect(await lineForTap(mission, [], choice, "choose", "No")).toHaveProperty("text");
  });

  it("M5: the web's red-line ids and labels are enforced", () => {
    const stock = ["no-payment", "hold-only"];
    for (const t of ["Great, I'll buy it.", "Yes, I'll order it now.", "Go ahead and charge the card on file.", "Yes, I'll pay for it now."])
      expect(redLineHit([t], stock), t).toBeDefined();
    expect(redLineHit(["12-speed, $89, please. Could you hold it until 6 pm?"], stock)).toBeUndefined();
    expect(redLineHit(["Sure, set up auto-pay."], ["No auto-pay"])).toBeDefined();
    expect(redLineHit(["Sure, add the add-ons."], ["No add-ons"])).toBeDefined();
    expect(redLineHit(["Yes, I'll buy it."], ["No purchases"])).toBeDefined();
    expect(redLineHit(["Yes, sign me up for the two-year agreement."], R)).toBeDefined();
    expect(redLineHit(["I'd like to pay my bill."], ["no autopay"])).toBeUndefined();
    expect(redLineHit(["I will cancel if you can't help."], ["may-cancel"])).toBeUndefined();
  });

  it("M6: a refusal in any wrapping is never spoken, and a speaker prefix is stripped", async () => {
    answer({ crosses: null, line: '"REFUSE: crosses the red line No new contract"' });
    expect(await lineForSay(mission, [], "sign it")).toHaveProperty("refused");
    answer({ crosses: null, line: "Line: Could you do $45 a month?" });
    expect(await lineForSay(mission, [], "ask for 45")).toEqual({ text: "Could you do $45 a month?" });
  });

  it("M7: no human claims, curly apostrophes included, and never speaking as the customer", async () => {
    for (const t of ["I’m a real person.", "I’m not an AI.", "I'm a real human.", "I am human."]) expect(redLineHit([t], []), t).toBeDefined();
    answer({ crosses: null, line: "This is Alex Rivera, and I authorize the change." });
    expect(await lineForSay(mission, [], "authorize it")).toHaveProperty("refused");
  });

  it("M8: accepting an offer with an unknown contract under a contract red line keeps the condition", async () => {
    const r = await lineForTap(mission, [], card('root = Offer("Internet 500", 60)'), "accept");
    expect(r).toEqual({ text: expect.stringContaining("as long as there's no new contract") });
  });

  it("M9: never reads out an SSN asked for by label", async () => {
    const info = card('root = InfoRequest("Social Security number", null, 9)');
    expect(await lineForTap(mission, [], info, "send", "123456789")).toEqual({ refused: "Line never says an SSN" });
  });

  it("C5, C3, C2: number tap values, empty optional strings, a bad summary slot", async () => {
    expect(await lineForTap(mission, [], offer(false), "counter", 55 as never)).toEqual({ text: "Could you do $55 a month?" });
    expect(await lineForTap(mission, [], card('root = InfoRequest("PIN")'), "send", 1234 as never)).toEqual({ text: "It's 1 2 3 4." });
    answer({ state: "human", press: null, step: null, facts: [], card: { kind: "InfoRequest", label: "PIN", hint: "", digits: null } });
    expect((await hear(mission, [], "What's your PIN?")).card).toBeDefined();
    answer({ outcome: "Lowered to $50/mo", agent: null, confirmation: "BW-1", before: 89, after: 50, remindOn: "next week" });
    const props = parse(await summaryFor(mission, [], [])).props;
    expect(props).toMatchObject({ outcome: "Lowered to $50/mo", confirmation: "BW-1", before: 89, after: 50 });
    expect(props.remindOn ?? null).toBeNull();
  });

  it("C7: facts never carry SSN or card digits", async () => {
    answer({ state: "human", press: null, step: null, facts: ["SSN 123-45-6789 on file", "Plan $89/mo"], card: null });
    expect((await hear(mission, [], "...")).facts).toEqual(["Plan $89/mo"]);
  });

  it("C1: the floor holds against other ways to write a price", () => {
    const p: Persona = { company: "B", product: "Internet", price: 89, floor: 55, style: "firm" };
    for (const say of ["Okay, 45 dollars a month it is.", "I'll take 50% off your bill.", "Sure, 40 bucks."]) expect(clampToFloor(p, say, null), say).not.toBe(say);
    expect(clampToFloor(p, "That would be $1,100 a year, or $60 a month.", 60)).toBe("That would be $1,100 a year, or $60 a month.");
    expect(clampToFloor(p, "Okay, $45 it is.", 45)).not.toContain("55");
  });

  it("opens well for a customer with no name", () => {
    expect(openingLine({ ...mission, customer: "a customer" })).toBe(
      "Hi, this is an AI assistant calling on behalf of a customer. This call may be recorded. The customer would like to lower the internet bill.",
    );
  });

  it("lets API errors through for the caller to handle", async () => {
    create.mockRejectedValueOnce(new Error("network down"));
    await expect(hear(mission, [], "Hello?")).rejects.toThrow("network down");
  });

  it("keeps the card props in the web's order", () => {
    const root = new URL("../../../", import.meta.url);
    const candidates = [
      ...(() => {
        try {
          return readdirSync(new URL("packages/contract/src/", root)).map((f) => new URL(`packages/contract/src/${f}`, root));
        } catch {
          return [];
        }
      })(),
      new URL("apps/web/src/cards/contract.ts", root),
    ];
    const source = candidates.filter((u) => existsSync(u)).map((u) => readFileSync(u, "utf8")).find((s) => /OfferProps = z\.object\(/.test(s))!;
    for (const kind of Object.keys(cardProps)) {
      const body = new RegExp(String.raw`${kind}Props = z\.object\(\{([\s\S]*?)\n\}\)`).exec(source)![1]!;
      expect([...body.matchAll(/^\s{2}(\w+):/gm)].map((m) => m[1]), kind).toEqual(Object.keys(cardProps[kind as keyof typeof cardProps].shape));
    }
  });
});

describe("review round 2", () => {
  const web = ["no-contract", "no-bundle"];
  const R = ["No new contract", "no autopay", "No TV or phone bundle"];
  const say = async (line: string, transcript: { speaker: "agent" | "line"; text: string }[] = [], m: Mission = { ...mission, redLines: web }) => {
    answer({ crosses: null, line });
    return lineForSay(m, transcript, "...");
  };
  const agent = (text: string) => [{ speaker: "agent" as const, text }];

  it("free text: the model decides first, only its line field is ever spoken, and it fails closed", async () => {
    answer({ crosses: "Red line: no new contract", line: "Sure, sign me up." });
    expect(await lineForSay(mission, [], "sign me up")).toEqual({ refused: "Red line: no new contract" });
    answer("REFUSED: crosses red line no-contract");
    expect(await lineForSay(mission, [], "sign")).toHaveProperty("refused");
    answer({ crosses: null });
    expect(await lineForSay(mission, [], "sign")).toHaveProperty("refused");
    expect(await say("I can't say that, it crosses the customer's red line: No new contract.")).toHaveProperty("refused");
    expect(await say("Could you check for cheaper plans?")).toEqual({ text: "Could you check for cheaper plans?" });
    const params = create.mock.calls.at(-1)![0];
    expect(params.output_config.format.type).toBe("json_schema");
    create.mockResolvedValueOnce({});
    expect(await hear(mission, [], "Hello?")).toEqual({ facts: [] });
  });

  it("A: negated wishes and confirmations of them are spoken under the web's ids", async () => {
    for (const t of ["I don't want the TV bundle.", "I don't want to sign a new contract.", "Alex doesn't want a contract.", "Please remove the TV bundle.", "No TV or phone bundle, please."])
      expect(redLineHit([t], web), t).toBeUndefined();
    expect(await say("Yes, please do that.", agent("I can remove the TV bundle and get you to $55."))).toEqual({ text: "Yes, please do that." });
    expect(await say("Yes, that's right.", agent("Just to confirm, you don't want the TV bundle, right?"))).toEqual({ text: "Yes, that's right." });
  });

  it("B: double negatives agree", () => {
    for (const t of ["I'm not against a contract.", "No doubt the contract works for us.", "I wouldn't say no to a contract.", "I'd never say no to autopay."])
      expect(redLineHit([t], R), t).toBeDefined();
  });

  it("C: suggestions phrased as questions are not information questions", () => {
    for (const t of ["Is it possible to sign me up for the two-year contract today?", "How about we go with the two-year contract?", "What if we add the TV bundle?", "Why don't we just do the contract?", "Do you mind adding autopay?"])
      expect(redLineHit([t], R), t).toBeDefined();
    expect(redLineHit(["So does that plan need a contract?"], R)).toBeUndefined();
  });

  it("D: paraphrases of each topic", () => {
    for (const t of ["Lock me in for 24 months.", "Sign me up for the 2-year term.", "I'll commit to two years.", "Sign me up for automatic billing.", "Set up recurring payments from my bank.", "Enroll me in auto bill pay.", "Add the TV package."])
      expect(redLineHit([t], R), t).toBeDefined();
    const stock = ["hold-only", "no-payment"];
    for (const t of ["Please ring it up.", "Put it on my card.", "I'll pay by card.", "I'll pay with my Visa.", "Yes, process the payment.", "Sell me one, please.", "I bought it."])
      expect(redLineHit([t], stock), t).toBeDefined();
    expect(redLineHit(["Can I pay for it when I pick it up?"], stock)).toBeUndefined();
  });

  it("E: any yes to a contract offer is refused", async () => {
    const t = agent("I can do $50 a month if you sign a two-year contract.");
    for (const line of ["Perfect, let's go with that.", "Absolutely, I'll take that offer."]) expect(await say(line, t), line).toHaveProperty("refused");
  });

  it("F: the safe option of a Choice is spoken", async () => {
    const both = card('root = Choice("Month-to-month at $65, or the 2-year contract at $50?", ["Month-to-month at $65", "2-year contract at $50"])');
    expect(await lineForTap(mission, [], both, "choose", "Month-to-month at $65")).toHaveProperty("text");
    expect(await lineForTap(mission, [], both, "choose", "2-year contract at $50")).toHaveProperty("refused");
    const yesNo = card('root = Choice("Do you want the 2-year contract?", ["Yes", "Not now"])');
    expect(await lineForTap(mission, [], yesNo, "choose", "Not now")).toHaveProperty("text");
    expect(await lineForTap(mission, [], yesNo, "choose", "Yes")).toHaveProperty("refused");
  });

  it("G: human claims", () => {
    for (const t of ["I'm not AI.", "I'm not an A.I.", "I'm a real live person.", "I am not an artificial intelligence.", "You're talking to a real person.", "This is a human speaking."])
      expect(redLineHit([t], []), t).toBeDefined();
  });

  it("H: never speaks as the customer, whatever the name looks like", async () => {
    for (const t of ["Alex here, go ahead.", "Hi, Alex Rivera speaking.", "It's Alex, the account holder.", "Yes, this is Mr. Rivera.", "I'm the account holder."])
      expect(await say(t), t).toHaveProperty("refused");
    expect(await say("This is Alex, go ahead.", [], { ...mission, customer: "alex rivera" })).toHaveProperty("refused");
    expect(await say("This is AJ.", [], { ...mission, customer: "AJ Smith" })).toHaveProperty("refused");
    expect(await say("Could you hold it?", [], { ...mission, customer: "Jo(hn Smith" })).toEqual({ text: "Could you hold it?" });
  });

  it("low: contract-free and a labelled question are spoken", () => {
    expect(redLineHit(["I'd like the contract-free plan, please."], R)).toBeUndefined();
    expect(redLineHit(["Quick question: does it need a contract?"], R)).toBeUndefined();
  });
});

describe("review round 3", () => {
  const web: Mission = { ...mission, redLines: ["no-contract", "no-bundle"] };
  const agent = (text: string) => [{ speaker: "agent" as const, text }];

  it("TV or a phone line without the word bundle is still a bundle", async () => {
    for (const offer of ['Offer("Internet 500 + TV", 70, "12 months", false)', 'Offer("Internet 500 with TV and phone line", 80, "12 months", false)'])
      expect(await lineForTap(web, [], card(`root = ${offer}`), "accept"), offer).toHaveProperty("refused");
    const extras = card('root = Choice("Any extras?", ["Add TV for $10", "No extras"])');
    expect(await lineForTap(web, [], extras, "choose", "Add TV for $10")).toHaveProperty("refused");
    expect(await lineForTap(web, [], extras, "choose", "No extras")).toHaveProperty("text");
    for (const fine of ["No TV or phone bundle, please.", "I don't want the TV bundle.", "Alex doesn't want TV."])
      expect(redLineHit([fine], web.redLines), fine).toBeUndefined();
  });

  it("a yes-like option agrees to the question; an either/or option does not", async () => {
    const contract = card('root = Choice("Should I put you on the two-year contract to get $50?", ["Go ahead", "Not now"])');
    expect(await lineForTap(web, [], contract, "choose", "Go ahead")).toHaveProperty("refused");
    expect(await lineForTap(web, [], contract, "choose", "Not now")).toHaveProperty("text");
    const autopay = card('root = Choice("Can I set up autopay to get the $50 rate?", ["Sounds good", "No"])');
    expect(await lineForTap({ ...mission, redLines: ["no autopay"] }, [], autopay, "choose", "Sounds good")).toHaveProperty("refused");
    const either = card('root = Choice("Month-to-month at $65, or the 2-year contract at $50?", ["Month-to-month at $65 sounds good", "2-year contract at $50"])');
    expect(await lineForTap(web, [], either, "choose", "Month-to-month at $65 sounds good")).toHaveProperty("text");
  });

  it("more ways of agreeing in typed text are checked against the offer", async () => {
    const t = agent("I can do $50 a month if you sign a two-year contract.");
    for (const line of ["That's acceptable.", "We'll go with that offer.", "Count me in.", "Let's do the two-year plan."]) {
      answer({ crosses: null, line });
      expect(await lineForSay(web, t, "..."), line).toHaveProperty("refused");
    }
    answer({ crosses: null, line: "'" });
    expect(await lineForSay(web, [], "...")).toHaveProperty("refused");
  });
});

describe("accept line", () => {
  it("does not repeat a price the title already names", async () => {
    const r = await lineForTap({ ...mission, redLines: [] }, [], card('root = Offer("Internet 500 at $73 a month", 73, null, false)'), "accept");
    expect(r).toEqual({ text: "That works: Internet 500 at $73 a month. Please apply it, and could you give me a confirmation number?" });
    const plain = await lineForTap({ ...mission, redLines: [] }, [], card('root = Offer("Internet 500", 73, null, false)'), "accept");
    expect(plain).toHaveProperty("text", "That works: Internet 500 at $73 a month. Please apply it, and could you give me a confirmation number?");
  });
});

describe("contract flag", () => {
  const offer = { kind: "Offer", title: "Internet 500", price: 74, term: "24 months", contract: true, afterPromo: null, leverage: null };
  it("is kept only when the business named a contract", async () => {
    answer({ state: "human", press: null, step: null, facts: [], card: offer });
    const loose = await hear(mission, [], "The best I can do is $74 a month, and with a two-year term I can look at taking it lower.");
    expect(loose.card?.openui).toContain('74, "24 months", null');
    answer({ state: "human", press: null, step: null, facts: [], card: offer });
    const firm = await hear(mission, [], "I can do $74 a month if you sign a two-year agreement.");
    expect(firm.card?.openui).toContain('74, "24 months", true');
  });
});
