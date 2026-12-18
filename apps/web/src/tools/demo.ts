// Demo stand-in for the tools API, for development when the tools service is not running.
// Everything here is made up and says so: businesses use 555 numbers, receipts read "Demo data" and cost
// nothing, and no call is placed. Calls move dialing → live → done on a timer, like a Monid run does.
// Texts get scripted answers after a pause; letters and emails preview but are never sent.
import type { Business, ScoutCall, SmsMessage } from "@line/tools-api";
import type { SampleName } from "../call/client";
import { ToolsError, type Tools } from "./client";

/** A made-up call: when it connects and ends (ms at speed 1), and what the business says. */
type Script = { connectMs: number; endMs: number; outcome?: string; says?: string[]; cannotStart?: string };
type DemoBusiness = Business & { script: Script };

const place = (n: number, name: string, category: string, rating: number, script: Script): DemoBusiness => ({
  name,
  address: `${100 + n * 12} Congress Ave, Austin, TX 78701`,
  phone: `+1512555010${n}`,
  rating,
  category,
  placeId: `demo-place-${n}`,
  script,
});

// Names, prices and answers are invented for development; none of them is a real business or a real quote.
const data: Record<SampleName, DemoBusiness[]> = {
  "internet-bill": [
    place(1, "Cascade Fiber", "Internet service provider", 4.5, {
      connectMs: 1500,
      endMs: 6000,
      says: ["Cascade Fiber, how can I help?", "500 megabit fiber is $45 a month at that address.", "No contract, and the price holds for 24 months."],
    }),
    place(2, "Northline Cable", "Internet service provider", 3.6, {
      connectMs: 2500,
      endMs: 9000,
      says: ["Northline, this is Dana.", "We can do 500 megabits for $60 a month for 12 months, then $85.", "That one needs a one-year contract."],
    }),
    place(3, "Pinecrest Wireless", "Internet service provider", 4.1, {
      connectMs: 2000,
      endMs: 7500,
      says: ["Pinecrest Wireless.", "Our 5G home internet is $50 a month, all taxes included.", "Speeds run about 300 megabits there."],
    }),
    place(4, "Metro Fiber Co", "Internet service provider", 4.3, { connectMs: 3000, endMs: 5000, outcome: "no-answer" }),
    place(5, "Lone Star Broadband", "Internet service provider", 3.9, { connectMs: 0, endMs: 0, cannotStart: "Demo: this call could not be placed" }),
  ],
  "stock-check": [
    place(1, "Riverside Cycles", "Bicycle shop", 4.8, {
      connectMs: 1500,
      endMs: 7000,
      says: ["Riverside Cycles, this is Sam.", "Yes, the 105 cassette in 11-34 is $89 for the 12-speed.", "We can hold it until 6 pm today."],
    }),
    place(2, "Hill Street Bikes", "Bicycle shop", 4.4, {
      connectMs: 2500,
      endMs: 8000,
      says: ["Hill Street Bikes.", "We have one 12-speed 11-34 at $92.", "Fitting is included if you buy it here."],
    }),
    place(3, "Spoke & Chain", "Bicycle shop", 4.6, {
      connectMs: 2000,
      endMs: 9500,
      says: ["Spoke and Chain, hi.", "Not in stock right now.", "We can order it for Thursday at $85 with a $20 deposit."],
    }),
    place(4, "Northside Bicycle Co", "Bicycle shop", 4.2, { connectMs: 3000, endMs: 5000, outcome: "no-answer" }),
    place(5, "Lakeshore Cycle Works", "Bicycle shop", 4.0, { connectMs: 0, endMs: 0, cannotStart: "Demo: this call could not be placed" }),
  ],
};

/** The business answers each text with the next line, until the script runs out. Invented, like the rest. */
const replies: Record<SampleName, string[]> = {
  "internet-bill": [
    "Hi Alex, this is Jordan with Brightwave billing. I can offer Internet 500 at $65/mo for 12 months, no contract, then $89/mo.",
    "I checked with the loyalty team: $50/mo for 12 months, no contract, then $79/mo.",
    "Done. $50/mo starts on your next bill. Confirmation BW-48213-K.",
  ],
  "stock-check": [
    "Riverside Cycles here. We have the 105 cassette 11-34 in 12-speed ($89) and 11-speed ($64). Which one do you want?",
    "Sure, it's behind the counter under Alex until 6 pm today.",
  ],
};
/** How long (ms at speed 1) the demo business takes to answer a text. */
export const DEMO_REPLY_MS = 2000;

const receipt = { source: "Demo data", tool: "demo", costUsd: 0 };
const notSent = () => Promise.reject(new ToolsError({ code: "not_configured", message: "Demo data: nothing is sent" }));
let lastId = 0;
const callId = () => `01DEM${String(++lastId).padStart(21, "0")}`; // shaped like a Monid run id

/** Demo tools for one mission sample; `speed` > 1 plays the calls faster. */
export function demoTools(sample: SampleName, speed = 1): Tools {
  const calls = new Map<string, { script: Script; startedAt: number; opening: string; stopped?: boolean }>();
  const thread: SmsMessage[] = []; // texts, each shown once its `at` has passed
  const script = [...replies[sample]];
  const text = (direction: SmsMessage["direction"], body: string, at: number): SmsMessage => ({
    id: `demo-text-${thread.length + 1}`,
    direction,
    text: body,
    at: new Date(at).toISOString(),
  });

  const now = (id: string): ScoutCall => {
    const c = calls.get(id)!;
    const ms = (Date.now() - c.startedAt) * speed;
    if (c.stopped) return { callId: id, status: "failed", outcome: "stopped", transcript: [], receipt };
    if (ms < c.script.connectMs) return { callId: id, status: "dialing", transcript: [], receipt };
    if (ms < c.script.endMs) return { callId: id, status: "live", transcript: [], receipt };
    const says = c.script.says ?? [];
    const transcript = says.length ? [{ speaker: "line" as const, text: c.opening }, ...says.map((text) => ({ speaker: "agent" as const, text }))] : [];
    return { callId: id, status: "done", outcome: c.script.outcome ?? "completed", transcript, receipt };
  };

  return {
    demo: true,
    lookup: async () => ({ businesses: data[sample].map(({ script: _, ...business }) => business), receipt }),
    startScout: async ({ question, onBehalfOf, targets }) => ({
      calls: targets.map(({ placeId }) => {
        const script = data[sample].find((b) => b.placeId === placeId)?.script;
        if (!script || script.cannotStart)
          return { status: "failed", error: { code: "provider_error", message: script?.cannotStart ?? "Demo: unknown place" }, transcript: [] };
        const id = callId();
        const opening = `Hi, this is an AI assistant calling on behalf of ${onBehalfOf}. This call may be recorded. ${question}`;
        calls.set(id, { script, startedAt: Date.now(), opening });
        return now(id);
      }),
    }),
    pollScout: async (ids) => ({ calls: ids.map(now) }),
    stopScout: async (id) => {
      const { status } = now(id);
      const stopping = status === "dialing" || status === "live";
      if (stopping) calls.get(id)!.stopped = true;
      return { callId: id, stopping };
    },
    pollSms: async () => ({ messages: thread.filter((m) => Date.parse(m.at!) <= Date.now()), receipt }),
    sendSms: async ({ text: body }) => {
      const message = { ...text("out", body, Date.now()), status: "demo, not sent" };
      thread.push(message);
      const reply = script.shift();
      if (reply) thread.push(text("in", reply, Date.now() + DEMO_REPLY_MS / speed));
      return { message, receipt };
    },
    // The demo "proof" is the letter's own HTML: there is no PDF without Lob.
    previewLetter: async ({ html }) => ({ proofUrl: `data:text/html;charset=utf-8,${encodeURIComponent(html)}`, receipt }),
    previewEmail: async (email) => ({ from: "Demo inbox (nothing is sent)", ...email }),
    sendLetter: notSent,
    sendEmail: notSent,
  };
}
