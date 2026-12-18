// Demo stand-in for the tools API, for development when the tools service is not running.
// Everything here is made up and says so: businesses use 555 numbers, receipts read "Demo data" and cost
// nothing, and no call is placed. Calls move dialing → live → done on a timer, like a Monid run does.
import type { Business, ScoutCall } from "@line/tools-api";
import type { SampleName } from "../call/client";
import type { Tools } from "./client";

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

const receipt = { source: "Demo data", tool: "demo", costUsd: 0 };
let lastId = 0;
const callId = () => `01DEM${String(++lastId).padStart(21, "0")}`; // shaped like a Monid run id

/** Demo tools for one mission sample; `speed` > 1 plays the calls faster. */
export function demoTools(sample: SampleName, speed = 1): Tools {
  const calls = new Map<string, { script: Script; startedAt: number; opening: string; stopped?: boolean }>();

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
  };
}
