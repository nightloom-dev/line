// One call: the web socket that steers it, and either a Twilio ConversationRelay socket (live) or the
// practice operator. Turns from the other side go through the brain into cards; taps come back as lines.
import type * as brainModule from "@line/brain";
import type { Card, Turn } from "@line/brain";
import { ClientEvent, ServerEvent, type Mission, type Persona, type Start } from "@line/contract";
import type { WebSocket } from "ws";
import { z } from "zod";
import { placeRetellCall, retellCallOver, retellEnv, stopRetellCall } from "./retell.ts";
import { hangUp, placeCall, relayTwiml, twilioEnv, type TwilioEnv } from "./twilio.ts";

/** What the call uses of services/brain; tests inject a scripted one. */
export type Brain = Pick<
  typeof brainModule,
  "openingLine" | "quickLine" | "holdPhrase" | "hear" | "lineForTap" | "lineForSay" | "summaryFor" | "operatorReply"
>;
export type Session = ReturnType<typeof createSession>;
// Capitalized words after "this is" / "I'm" that are not a person's name.
const notNames = new Set(["Not", "Just", "So", "Sorry", "Afraid", "Happy", "Glad", "Here", "Billing", "Customer", "Loyalty", "Retention", "Support", "Sales", "The"]);
/** LINE_PHONE=browser: the call rings on the /phone page of this service instead of going through Twilio. */
export type BrowserLine = { ring(id: string, greeting: string): void; over(id: string): void };
type Deps = {
  brain: Brain;
  env: NodeJS.ProcessEnv;
  holdMs: number;
  browserLine?: BrowserLine;
  /** Public mode: why this start is refused (a limit, a number Line will not dial), else undefined. */
  admit?: (start: Start) => string | undefined;
  onEnd: () => void;
};
type NoAt<T> = T extends unknown ? Omit<T, "at"> : never;
type State = Extract<ServerEvent, { type: "state" }>["state"];
type Line = { text: string } | { refused: string };

// The same statement in other words ("Internet 500 is $89 a month" / "Internet 500 plan currently $89 a month"):
// every word that only one of them has is filler (or in `ignore`, the business's name). A number, a negation,
// a date or a name is never filler, so a reversal ("not in stock") is always a new fact.
const filler = new Set("a an the is are was it its s currently current now today right plan price priced rate cost costs per month mo monthly at of for on".split(" "));
const words = (s: string) => new Set(s.toLowerCase().match(/[a-z]+|\d+(?:\.\d+)?/g) ?? []);
export function sameFact(a: string, b: string, ignore = ""): boolean {
  const [x, y, skip] = [words(a), words(b), words(ignore)];
  return [...x, ...y].every((t) => filler.has(t) || skip.has(t) || (x.has(t) && y.has(t)));
}

/** What ConversationRelay sends us (twilio.com: ConversationRelay WebSocket messages); others are ignored. */
const RelayMessage = z.discriminatedUnion("type", [
  z.object({ type: z.literal("setup"), callSid: z.string().optional() }),
  z.object({ type: z.literal("prompt"), voicePrompt: z.string(), last: z.boolean() }),
  z.object({ type: z.literal("interrupt"), utteranceUntilInterrupt: z.string().optional() }),
  z.object({ type: z.literal("dtmf"), digit: z.string() }),
  z.object({ type: z.literal("error"), description: z.string().optional() }),
  // Not ConversationRelay's: the Retell line's word for "they answered and have said nothing for a few seconds".
  z.object({ type: z.literal("silence") }),
]);
/** What we send ConversationRelay. Only these types: Twilio drops the socket after ten unknown ones. */
type RelayOut = { type: "text"; token: string; last: true } | { type: "sendDigits"; digits: string } | { type: "end" };

const finalStatuses = new Set(["completed", "busy", "failed", "no-answer", "canceled"]);

const parseJson = (data: unknown): unknown => {
  try {
    return JSON.parse(String(data));
  } catch {
    return undefined;
  }
};

export function createSession(id: string, web: WebSocket, { brain, env, holdMs, browserLine, admit, onEnd }: Deps) {
  let mission: Mission | undefined;
  let persona: Persona | undefined; // set in practice: no phone, the brain plays the operator
  let relay: WebSocket | undefined;
  let placed: { hangUp: () => Promise<void> } | undefined;
  let retellCallId: string | undefined; // LINE_PHONE=retell: Retell's id, the path its LLM socket comes to
  let answered = false; // Twilio fetched the TwiML (Retell: the call is placed): only then may the relay connect
  let state: State | undefined;
  let ended = false;
  let holdTimer: ReturnType<typeof setTimeout> | undefined;
  let longestPartial = 0; // words in the longest partial prompt of the turn being heard
  let lastHold = 0; // when Line last said a hold phrase
  let lastCard: string | undefined; // the card shown last: while it is not tapped, the user is deciding
  let greetPending = false; // Retell line: the greeting waits until the other side is on the line
  let turnsHeard = 0; // turns the other side finished, counted as they arrive (before the brain reads them)
  let linesSaid = 0; // lines Line has said: a reply prepared before the latest one is not said
  const people = new Set<string>(); // who has been on the line, by first name or team, lower case
  const transcript: Turn[] = [];
  const facts: string[] = [];
  const cards = new Map<string, Card>();
  const masked = new WeakSet<Turn>(); // turns that hide a secret: an interrupt must not write it back
  const spent = new Set<string>(); // cards whose tap became a line: a second tap (a double send) is ignored
  // Browser line: what the phone page was told to say, in order, so it can ask for line n as audio. Unlike the
  // transcript this holds a spoken secret unmasked: it lives only as long as the call.
  const spoken: string[] = [];
  const voiced: number[] = []; // how many times each of them was given out to be voiced
  // Turns from the other side are heard one at a time, so their events keep the order they were said in.
  let turns = Promise.resolve();

  /** Every event is checked against the contract before it leaves; `at` is epoch milliseconds. */
  const emit = (event: NoAt<ServerEvent>) => {
    const parsed = ServerEvent.safeParse({ ...event, at: Date.now() });
    if (!parsed.success) return console.error("call: dropped an invalid event", event.type, parsed.error.issues);
    if (web.readyState === web.OPEN) web.send(JSON.stringify(parsed.data));
  };
  const toRelay = (message: RelayOut) => {
    if (!relay || relay.readyState !== relay.OPEN) return;
    if (browserLine && message.type === "text") spoken.push(message.token);
    relay.send(JSON.stringify(message));
  };
  const setState = (next: State) => {
    if (next !== state) emit({ type: "state", state: (state = next) });
  };
  const addFact = (text: string) => {
    facts.push(text);
    emit({ type: "fact", id: `fact-${facts.length}`, text });
  };

  /**
   * Line says `text`: into the call, or to the practice operator, who then answers (unless `answer` is
   * false). The screen and the transcript get `shown`, so a secret is spoken once and never kept.
   */
  const speak = (text: string, { shown = text, answer = true } = {}) => {
    const said: Turn = { speaker: "line", text: shown };
    linesSaid++;
    if (shown !== text) masked.add(said);
    transcript.push(said);
    emit({ type: "utterance", speaker: "line", text: shown, final: true });
    if (!persona) return toRelay({ type: "text", token: text, last: true });
    const p = persona;
    if (answer) turn(() => brain.operatorReply(p, [...transcript]));
  };
  /** A hold phrase, unless one was said in the last few seconds: a silent card and a failed step can coincide. */
  const hold = () => {
    // Not while the business has put us on hold itself (a transfer): nobody is there to hear it.
    if (ended || state === "hold" || Date.now() - lastHold < 3000) return;
    lastHold = Date.now();
    speak(brain.holdPhrase(), { answer: false });
  };
  /** The greeting (the AI and recording disclosure, SPEC §6) said now, once the other side is on the line. */
  const greet = () => {
    greetPending = false;
    const greeting = brain.openingLine(mission!);
    transcript.push({ speaker: "line", text: greeting });
    linesSaid++;
    emit({ type: "utterance", speaker: "line", text: greeting, final: true });
    toRelay({ type: "text", token: greeting, last: true });
  };

  /** The brain threw (network, auth, rate limit): stall once and keep the call going. */
  const stall = (error: unknown) => {
    console.error("call: the brain failed", error instanceof Error ? error.message : error);
    hold();
  };

  /**
   * The other side finished a turn: show it and answer at once where the words alone say what to answer (the
   * greeting, someone new, "Hello?"), then let the brain read it and show what it found. A relay's words are
   * handled as they arrive, not behind the brain's reading of the turn before.
   */
  const turn = (said: string | (() => Promise<string>)) => {
    turnsHeard++;
    const now = typeof said === "string" ? heardNow(said) : undefined;
    turns = turns
      .then(async () => read(typeof said === "string" ? now : heardNow(await said())))
      .catch(stall);
  };

  const heardNow = (text: string) => {
    if (ended || !mission) return;
    const m = mission;
    emit({ type: "utterance", speaker: "agent", text, final: true });
    const before = [...transcript];
    transcript.push({ speaker: "agent", text });
    // Their first words ("Hello?", "Brightwave, this is Sam") are answered with the greeting, not a reply.
    const greeted = greetPending && (greet(), true);
    const name = /\b(?:[Tt]his is|[Mm]y name is|I'm|I am)\s+([A-Z][a-z]+)\b/.exec(text)?.[1];
    const who = name && !notNames.has(name) && !m.business.toLowerCase().includes(name.toLowerCase()) ? name : undefined;
    const newcomer = Boolean(who && !people.has(who.toLowerCase()) && (people.size > 0 || state === "hold" || turnsHeard > 2));
    if (who) people.add(who.toLowerCase());
    if (greeted || persona) return { text, before, greeted, quick: false };
    const back = state === "hold"; // after a transfer or a hold whoever speaks may be someone new
    const asked = /\bwho (?:am I|are you) (?:speaking|talking) (?:with|to)\b|\bwho(?:'s| is) (?:this|calling)\b/i.test(text) || (back && /\bhow (?:can|may) I help\b/i.test(text));
    const hello = /^(?:(?:hello|hi|hey)[\s,.!?]*)+(?:(?:are )?you (?:still )?there[\s,.!?]*)?$|^(?:are )?(?:you|anyone) (?:still )?there[\s,.!?]*$/i.test(text.trim());
    const bye = /\b(?:have a (?:nice|good|great) (?:day|one|evening|night)|good ?bye|bye now)\b/i.test(text);
    if (!newcomer && !asked && !hello && !bye) return { text, before, greeted, quick: false };
    if (newcomer) withdraw(); // what the last person offered or asked is not this person's to answer
    if (back) setState("human");
    const waiting = lastCard !== undefined && !spent.has(lastCard);
    const kind = bye ? "bye" : newcomer || asked || back ? "intro" : "here";
    speak(brain.quickLine(m, facts, kind, { name: who, waiting }), { answer: false });
    return { text, before, greeted, quick: true };
  };

  const read = async (now: ReturnType<typeof heardNow>) => {
    if (!now || ended || !mission) return;
    const { text, before, greeted, quick } = now;
    // A slow or failed answer from the model must not lose what the business said: a hold phrase covers
    // one more try at the same words, with more time.
    const m = mission;
    // The facts heard so far count as known, so the brain does not report them again in other words.
    const known = { ...m, facts: [...m.facts, ...facts] };
    const heard = await brain.hear(known, before, text).catch((error) => {
      stall(error);
      if (ended) return;
      return brain.hear(known, before, text, true).catch((again) => {
        console.error("call: the brain failed twice on one turn", again instanceof Error ? again.message : again);
      });
    });
    if (ended || !heard) return;
    if (heard.state && !(quick && heard.state === "hold")) setState(heard.state);
    if (heard.menu) emit({ type: "menu", step: heard.menu.step });
    const business = mission?.business;
    heard.facts.filter((f) => !facts.some((known) => sameFact(known, f, business))).forEach(addFact);
    // Someone new is introduced to the call once (the words alone usually tell, above); only the person who
    // answered heard the greeting.
    const who = heard.newPerson?.toLowerCase().match(/[a-z]+/)?.[0];
    const newcomer = Boolean(!quick && who && !people.has(who) && (people.size > 0 || turnsHeard > 2));
    if (who) people.add(who);
    if (state === "hold") clearTimeout(holdTimer); // on hold: no hold phrases into the music
    if (newcomer) withdraw(); // what the last person offered or asked is not this person's to answer
    if (heard.card) show(heard.card);
    if (newcomer) {
      if (!persona) speak(brain.quickLine(m, facts, "intro"), { answer: false });
    } else if (!greeted && !quick && !heard.card && !persona && !heard.menu && state !== "menu" && state !== "hold") reply(m, text);
    // Keys only in a phone menu: "to accept this offer, press 1" is for the user to decide, not the keypad.
    const digits = heard.menu?.digits.replace(/[^0-9w#*]/g, ""); // all ConversationRelay accepts
    if (digits && state === "menu") toRelay({ type: "sendDigits", digits });
  };

  /**
   * A finished turn with no card is never left unanswered (live calls; the practice operator always goes on).
   * While the user decides on a card, Line holds; with no card waiting it answers briefly and steers back to
   * the goal.
   */
  const reply = (m: Mission, said: string) => {
    const deciding = lastCard !== undefined && !spent.has(lastCard);
    // A question to Line ("Who am I speaking with?") is answered, never held.
    if (deciding && !/\?\s*$/.test(said)) return hold();
    const want = [m.goal, m.target && `$${m.target} a month`, ...m.redLines].filter(Boolean).join(", ");
    say(
      m,
      `Answer what they just said in one short sentence and keep the call moving toward what we want (${want}). Answer a question only from the known facts; when their answer could mean either, ask one short question to make it clear. Do not accept or refuse an offer. Do not ask again for anything they already answered or said they cannot give; when they just gave what Line asked for (a confirmation number), thank them and read it back once. If Line's last line already answers it, say nothing.`,
    );
  };

  /**
   * One line from the brain on Line's own initiative, through lineForSay, so red lines hold. It is dropped when the
   * other side said more, or Line said something else, while it was prepared: one line per turn.
   */
  const say = (m: Mission, ask: string, orElse?: () => void) => {
    const [turnsAt, linesAt] = [turnsHeard, linesSaid];
    brain
      .lineForSay(m, [...transcript], ask)
      .then((line) => {
        if (ended || turnsHeard !== turnsAt || linesSaid !== linesAt) return;
        if ("text" in line) speak(line.text);
        else orElse?.();
      })
      .catch(stall);
  };

  /** The card waiting for a tap no longer applies: the screen closes it, and a tap on it is ignored. */
  const withdraw = () => {
    if (!lastCard || spent.has(lastCard)) return;
    clearTimeout(holdTimer);
    cards.delete(lastCard);
    emit({ type: "withdrawn", cardId: lastCard });
    lastCard = undefined;
  };

  const show = (card: Card) => {
    cards.set(card.id, card);
    lastCard = card.id;
    const expiresAt = card.expiresAt ? Date.parse(card.expiresAt) : NaN;
    emit({ type: "card", id: card.id, openui: card.openui, ...(Number.isFinite(expiresAt) && { expiresAt }) });
    // SPEC §5: no tap within 3 s → a hold phrase. While the user still decides, every few seconds after that Line
    // keeps the line alive with something that says where things are, so the other side never waits in silence.
    // ponytail: live calls only, the practice operator never hangs up on silence; six at most (about a minute),
    // after that the user has walked away and the call waits.
    clearTimeout(holdTimer);
    if (persona) return;
    let kept = 0;
    const keepAlive = () => {
      if (ended || spent.has(card.id) || lastCard !== card.id || state === "hold") return;
      const m = mission!;
      say(m, "The customer is still deciding. Keep the line alive in one short sentence: what Line is checking with the customer, or where things stand. Do not accept, refuse or counter anything, and do not repeat Line's last line.", hold);
      if (++kept < 6) holdTimer = setTimeout(keepAlive, holdMs + 5000);
    };
    holdTimer = setTimeout(() => {
      hold();
      holdTimer = setTimeout(keepAlive, holdMs + 5000);
    }, holdMs);
  };

  /** A tap or free text became a line: speak it, or show why Line will not say it. */
  const steer = async (line: Promise<Line>, { secret = false, cardId = "" } = {}) => {
    clearTimeout(holdTimer);
    const result = await line.catch((error) => void stall(error));
    if (!result || "refused" in result) spent.delete(cardId); // nothing was said: the card can be tapped again
    if (ended) return;
    // A tap that was not spoken opens its card again on the screen, with the reason; typed text has no card.
    if (!result) return void (cardId && emit({ type: "refused", cardId, reason: "Line could not prepare that line. Tap again." }));
    if (!("refused" in result)) return speak(result.text, secret ? { shown: "It's ••••" } : {});
    if (cardId) emit({ type: "refused", cardId, reason: result.refused });
    else addFact(result.refused);
  };

  const start = async (event: Start) => {
    const refused = admit?.(event);
    if (refused) {
      emit({ type: "error", message: refused });
      return void web.close();
    }
    if ("practice" in event) {
      persona = event.practice;
      mission = {
        goal: `Lower the ${persona.product} price from $${persona.price} a month`,
        business: persona.company,
        customer: "a customer",
        // Counter buttons need a target; never the floor, which would put the hidden price on a button.
        target: event.target ?? Math.round(persona.price * 0.5),
        redLines: event.redLines ?? [],
        facts: [],
      };
      setState("human");
      return speak(brain.openingLine(mission));
    }
    const { phone, ...m } = event.mission;
    mission = m;
    setState("dialing"); // until the brain hears a menu, hold music or a person
    if (browserLine) {
      answered = true; // no TwiML on this line: the phone page opens the relay when someone answers
      spoken.push(brain.openingLine(mission)); // line 0: the page says the greeting itself
      return browserLine.ring(id, spoken[0]!);
    }
    try {
      if (env.LINE_PHONE === "retell") {
        const r = retellEnv(env);
        if ("missing" in r) return end(`The call service is missing ${r.missing.join(", ")}`);
        const callId = (retellCallId = await placeRetellCall(r, phone));
        placed = { hangUp: () => stopRetellCall(r, callId) };
        answered = true; // no TwiML: Retell opens the LLM socket when someone answers
        void watch(() => retellCallOver(r, callId));
      } else {
        const twilio = twilioEnv(env);
        if ("missing" in twilio) return end(`The call service is missing ${twilio.missing.join(", ")}`);
        const sid = await placeCall(twilio, id, phone);
        placed = { hangUp: () => hangUp(twilio, sid) };
      }
      if (ended) await placed.hangUp(); // the user hung up while it was being placed
    } catch (error) {
      await end(`The call did not go through: ${(error as Error).message}`);
    }
  };

  /**
   * Retell tells only a webhook about a call that was never answered (busy, no answer, failed): ask every few
   * seconds while it rings instead, so the screen does not wait on a call that is over.
   */
  const watch = async (over: () => Promise<string | undefined>) => {
    while (!ended && !relay) {
      await new Promise((resolve) => setTimeout(resolve, 3000).unref());
      const reason = ended || relay ? undefined : await over().catch(() => undefined);
      if (reason && !relay) {
        placed = undefined; // already over at Retell: nothing to stop
        return void end(`The call ended: ${reason.replace(/_/g, " ")}`);
      }
    }
  };

  const end = async (reason?: string) => {
    if (ended) return;
    ended = true;
    clearTimeout(holdTimer);
    toRelay({ type: "end" }); // nothing follows <Connect> in the TwiML, so Twilio hangs up
    // Still ringing (no relay yet): cancel it rather than let it ring into a call nobody steers.
    if (placed && !relay) placed.hangUp().catch((error) => console.error("call: hang-up failed", error.message));
    browserLine?.over(id);
    if (reason) addFact(reason);
    setState("ended");
    if (mission) {
      const openui = await brain.summaryFor(mission, [...transcript], [...facts]).catch((error) => {
        console.error("call: no summary", error);
        return `root = Summary(${JSON.stringify(reason ?? "The call ended")})`;
      });
      emit({ type: "summary", openui });
    }
    onEnd();
  };

  web.on("message", (data) => {
    const parsed = ClientEvent.safeParse(parseJson(data));
    if (!parsed.success) return console.warn("call: the web sent an invalid event", parsed.error.issues);
    const event = parsed.data;
    if (event.type === "start") return mission ? undefined : void start(event);
    if (!mission || ended) return;
    if (event.type === "hangup") return void end();
    if (event.type === "say") return void steer(brain.lineForSay(mission, [...transcript], event.text));
    if (event.type === "join") return; // not built yet: the button says so
    const card = cards.get(event.cardId);
    if (!card) return console.warn("call: a tap on an unknown card", event.cardId);
    if (spent.has(card.id)) return console.warn("call: a second tap on", card.id);
    spent.add(card.id);
    const value = event.value === undefined ? undefined : String(event.value);
    // An InfoRequest value (a PIN, the last digits) is spoken once and masked everywhere else (SPEC §6).
    const secret = value !== undefined && (event.action === "send" || /^\s*root\s*=\s*InfoRequest\(/.test(card.openui));
    void steer(brain.lineForTap(mission, [...transcript], card, event.action, value), { secret, cardId: card.id });
  });
  web.on("error", (error) => console.warn("call: web socket error", error.message)); // `close` follows
  // Only the user can agree to anything, so a call they left hangs up.
  web.on("close", () => void end());

  return {
    /**
     * Browser line: line `n` the phone page was told to say (0 is the greeting), to be voiced. Each time is a
     * paid request to the voice service, so a line is given out twice at most, and a long one never.
     */
    spokenLine(n: number) {
      const text = ended ? undefined : spoken[n];
      if (!text || text.length > 600 || (voiced[n] = (voiced[n] ?? 0) + 1) > 2) return undefined;
      return text;
    },
    /** LINE_PHONE=retell: Retell's id for this call, once placed. */
    retellCallId: () => retellCallId,
    /** A live call that was answered (its TwiML fetched) and has no relay socket yet. */
    awaitsRelay: () => Boolean(mission && !persona && answered && !relay && !ended),
    twiml(twilio: TwilioEnv) {
      if (!mission || persona || ended) return undefined;
      answered = true;
      return relayTwiml(twilio, id, brain.openingLine(mission));
    },
    /** Twilio's status callback: a final status ends the call. */
    status(callStatus: string) {
      if (!finalStatuses.has(callStatus)) return;
      placed = undefined; // already over at Twilio: nothing to hang up
      void end(callStatus === "completed" ? undefined : `The call ended: ${callStatus}`);
    },
    attachRelay(ws: WebSocket) {
      relay = ws;
      ws.on("message", (data) => {
        const parsed = RelayMessage.safeParse(parseJson(data));
        if (!parsed.success || !mission || ended) return; // `info` and message types we do not use
        const message = parsed.data;
        if (message.type === "setup") {
          // Retell opens its socket while the phone still rings: Line greets once the other side speaks, or has
          // answered and stays silent (`silence`), never into the ringing.
          if (env.LINE_PHONE === "retell") return void (greetPending = true);
          // Twilio speaks the welcome greeting from the TwiML as the call connects.
          const greeting = brain.openingLine(mission);
          transcript.push({ speaker: "line", text: greeting });
          emit({ type: "utterance", speaker: "line", text: greeting, final: true });
          // On the browser line a person pressed Answer: there is no menu or hold music to wait out.
          if (browserLine) setState("human");
        } else if (message.type === "silence") {
          if (!greetPending) return;
          setState("human"); // someone picked up and is waiting
          greet();
        } else if (message.type === "prompt") {
          // Twilio's docs do not say whether the final prompt carries the whole turn or its tail: the two
          // lengths in the log tell (a partial longer than the final means a tail).
          const words = message.voicePrompt.trim().split(/\s+/).length;
          if (message.last) {
            console.log(`call: heard a turn of ${words} words, longest partial ${longestPartial}`);
            longestPartial = 0;
            turn(message.voicePrompt);
          } else {
            longestPartial = Math.max(longestPartial, words);
            emit({ type: "utterance", speaker: "agent", text: message.voicePrompt, final: false });
          }
        } else if (message.type === "interrupt") {
          // The other side cut Line off: the transcript keeps only what was heard.
          const cut = transcript.findLast((t) => t.speaker === "line");
          if (cut && !masked.has(cut) && message.utteranceUntilInterrupt !== undefined) cut.text = message.utteranceUntilInterrupt;
        } else if (message.type === "error") console.error("call: relay error", message.description);
        // dtmf: the other side pressed a key; nothing to do with it.
      });
      ws.on("error", (error) => console.warn("call: relay socket error", error.message)); // `close` follows
      // Without applicationReconnect a dropped socket ends the call, so this is the end either way.
      ws.on("close", () => void end());
    },
  };
}
