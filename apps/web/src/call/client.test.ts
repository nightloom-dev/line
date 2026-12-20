import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ServerEvent } from "@line/contract";
import { connectCall, parseEvent, practiceLog, replayCall, sampleLogs } from "./client";

const lines = (...events: object[]) => events.map((e) => JSON.stringify(e)).join("\n");

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => {
  vi.restoreAllMocks();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("parseEvent", () => {
  it("passes every event type from SPEC §4", () => {
    const events = [
      { type: "state", state: "hold", at: 1 },
      { type: "menu", step: "pressed 2 — billing", at: 2 },
      { type: "utterance", speaker: "agent", text: "Hi", final: false, at: 3 },
      { type: "fact", id: "plan", text: "$89/mo", at: 4 },
      { type: "card", id: "c1", openui: "root = DeadEnd(\"No\")", expiresAt: 9, at: 5 },
      { type: "summary", openui: "root = Summary(\"Done\")", at: 6 },
    ];
    expect(events.map((e) => parseEvent(JSON.stringify(e)))).toEqual(events);
    expect(warn).not.toHaveBeenCalled();
  });

  it("drops invalid lines with a warning", () => {
    for (const line of [
      "not json",
      JSON.stringify({ type: "state", state: "ringing", at: 1 }),
      JSON.stringify({ type: "fact", id: "x", at: 1 }),
      JSON.stringify({ type: "card", id: "c1", openui: "x" }),
      JSON.stringify({ type: "tap", cardId: "c1", action: "accept" }),
    ]) {
      expect(parseEvent(line)).toBeNull();
    }
    expect(warn).toHaveBeenCalledTimes(5);
  });

  it("every line of the sample logs is valid", () => {
    for (const log of [...Object.values(sampleLogs), practiceLog]) {
      for (const line of log.split("\n").filter(Boolean)) {
        const json = JSON.parse(line);
        if (json.type !== "tap") expect(parseEvent(line)).not.toBeNull();
      }
    }
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("replayCall", () => {
  const log = lines(
    { type: "state", state: "dialing", at: 1000 },
    { type: "state", state: "human", at: 3000 },
    { type: "card", id: "c1", openui: 'root = Choice("Pick", ["a", "b"])', at: 4000 },
    { type: "tap", cardId: "c1", action: "choose", value: "a", at: 9000 },
    { type: "fact", id: "picked", text: "Picked a", at: 9500 },
    { type: "state", state: "ended", at: 10000 },
  );

  it("keeps the original gaps, divided by the speed", () => {
    vi.useFakeTimers();
    const got: ServerEvent[] = [];
    replayCall(log, (e) => got.push(e), 2);
    vi.advanceTimersByTime(0);
    expect(got.map((e) => e.at)).toEqual([1000]);
    vi.advanceTimersByTime(999); // human is 2000 ms later in the log, 1000 ms at speed 2
    expect(got).toHaveLength(1);
    vi.advanceTimersByTime(1);
    expect(got.map((e) => e.at)).toEqual([1000, 3000]);
    vi.advanceTimersByTime(500);
    expect(got.at(-1)).toMatchObject({ type: "card", id: "c1" });
  });

  it("waits at a recorded tap until the user taps that card, then goes on", () => {
    vi.useFakeTimers();
    const got: ServerEvent[] = [];
    const call = replayCall(log, (e) => got.push(e), 2);
    vi.advanceTimersByTime(60_000);
    expect(got).toHaveLength(3); // stopped at the card

    call.send({ type: "tap", cardId: "other", action: "accept" });
    call.send({ type: "say", text: "hello" });
    vi.advanceTimersByTime(60_000);
    expect(got).toHaveLength(3);

    // Any action on the awaited card advances: the log holds the story that followed the recorded tap.
    call.send({ type: "tap", cardId: "c1", action: "choose", value: "b" });
    vi.advanceTimersByTime(249); // the fact came 500 ms after the tap
    expect(got).toHaveLength(3);
    vi.advanceTimersByTime(1);
    expect(got.at(-1)).toMatchObject({ type: "fact", id: "picked" });
    vi.advanceTimersByTime(250);
    expect(got.at(-1)).toMatchObject({ type: "state", state: "ended" });
  });

  it("hang up ends the replay at once", () => {
    vi.useFakeTimers();
    const got: ServerEvent[] = [];
    const call = replayCall(log, (e) => got.push(e));
    vi.advanceTimersByTime(2000);
    call.send({ type: "hangup" });
    vi.advanceTimersByTime(60_000);
    expect(got.map((e) => (e.type === "state" ? e.state : e.type))).toEqual(["dialing", "human", "ended"]);
  });

  it("close stops it", () => {
    vi.useFakeTimers();
    const got: ServerEvent[] = [];
    replayCall(log, (e) => got.push(e)).close();
    vi.advanceTimersByTime(60_000);
    expect(got).toEqual([]);
  });

  it("plays the internet bill sample to its summary with two taps", () => {
    vi.useFakeTimers();
    const got: ServerEvent[] = [];
    const call = replayCall(sampleLogs["internet-bill"], (e) => got.push(e), 10);
    vi.advanceTimersByTime(60_000);
    expect(got.at(-1)).toMatchObject({ type: "card", id: "offer-1" });
    call.send({ type: "tap", cardId: "offer-1", action: "counter", value: 50 });
    vi.advanceTimersByTime(60_000);
    expect(got.at(-1)).toMatchObject({ type: "card", id: "offer-2" });
    call.send({ type: "tap", cardId: "offer-2", action: "accept" });
    vi.advanceTimersByTime(60_000);
    expect(got.at(-1)?.type).toBe("summary");
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("connectCall", () => {
  class FakeSocket {
    static OPEN = 1;
    static last: FakeSocket;
    readyState = 0;
    sent: string[] = [];
    onmessage: ((m: { data: string }) => void) | null = null;
    onopen: (() => void) | null = null;
    onclose: (() => void) | null = null;
    constructor(public url: URL) {
      FakeSocket.last = this;
    }
    send(data: string) {
      this.sent.push(data);
    }
    close() {}
  }

  it("opens /ws/call/:id, sends start first, passes valid lines on, drops the rest, sends JSON", () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const got: ServerEvent[] = [];
    const start = { type: "start", practice: { company: "Brightwave", product: "Internet 500", price: 89, floor: 55, style: "firm" } } as const;
    const call = connectCall("call 1", start, (e) => got.push(e));
    const ws = FakeSocket.last;
    expect(ws.url.href).toBe(`ws://${location.host}/ws/call/call%201`);

    const good = { type: "menu", step: "pressed 2", at: 1 };
    ws.onmessage!({ data: `${JSON.stringify(good)}\n{"type":"menu"}\n` });
    expect(got).toEqual([good]);
    expect(warn).toHaveBeenCalledTimes(1);

    call.send({ type: "join" }); // not open yet: dropped with a warning
    ws.readyState = FakeSocket.OPEN;
    ws.onopen!();
    call.send({ type: "tap", cardId: "c1", action: "accept" });
    expect(ws.sent).toEqual([JSON.stringify(start), '{"type":"tap","cardId":"c1","action":"accept"}']);
  });

  it("says the call service could not be reached only when the socket closes by itself before any event", () => {
    vi.stubGlobal("WebSocket", FakeSocket);
    const start = { type: "start", practice: { company: "B", product: "P", price: 89, floor: 55, style: "firm" } } as const;
    const got: ServerEvent[] = [];
    // React's development mode runs an effect twice: the first socket is closed on purpose, before it opens.
    const first = connectCall("call 1", start, (e) => got.push(e));
    const ws = FakeSocket.last;
    first.close();
    ws.onclose?.();
    expect(got).toEqual([]);

    connectCall("call 2", start, (e) => got.push(e));
    FakeSocket.last.onclose!();
    expect(got).toEqual([expect.objectContaining({ type: "error", message: expect.stringMatching(/could not reach/) })]);
  });
});
