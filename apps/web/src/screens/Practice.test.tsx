import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { practiceLog } from "../call/client";
import type { ServerEvent } from "@line/contract";
import { personaFor, Practice, practiceResult, readShared, shareLink, SharedResult, type PracticeResult } from "./Practice";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

// The practice log's server events, its recorded taps left out.
const events = (practiceLog.split("\n").filter(Boolean).map((l) => JSON.parse(l)) as { type: string }[]).filter(
  (e): e is ServerEvent => e.type !== "tap",
);
const summary = (openui: string): ServerEvent[] => [{ type: "summary", openui, at: 1 }];

describe("practice result", () => {
  it("takes the prices from the summary and counts the user's taps", () => {
    expect(practiceResult(events, 3)).toEqual({ start: 89, final: 55, perYear: 408, moves: 3 });
    expect(practiceResult(summary('root = Summary("x", null, null, 89.99, 55.5)'), 1)).toEqual({
      start: 89.99,
      final: 55.5,
      perYear: 413.88, // to the cent, not 413.88000000000005
      moves: 1,
    });
    expect(practiceResult(summary('root = Summary("x", null, null, 50, 60)'), 2)?.perYear).toBe(0); // went up: nothing saved
  });

  it("has no result before the summary, or when the summary names no prices", () => {
    expect(practiceResult(events.filter((e) => e.type !== "summary"), 3)).toBeUndefined();
    expect(practiceResult(summary('root = Summary("Held until 6 pm")'), 1)).toBeUndefined();
  });
});

describe("share link", () => {
  const result: PracticeResult = { start: 89, final: 55, perYear: 408, moves: 3 };
  const hashOf = (url: string) => new URL(url).hash;

  it("carries only the three figures, and reads back to the same result", () => {
    const link = shareLink(result, "https://line.example");
    expect(link).toBe("https://line.example/#practice-result?from=89&to=55&moves=3");
    expect(readShared(hashOf(link))).toEqual(result);
    const cents = { start: 64.99, final: 49.5, perYear: 185.88, moves: 12 };
    expect(readShared(hashOf(shareLink(cents, "https://line.example")))).toEqual(cents);
  });

  it("refuses tampered or invalid hashes, and ignores anything extra", () => {
    const bad = [
      "",
      "#bills",
      "#practice-result",
      "#practice-result?",
      "#practice-result?from=89&to=55", // no moves
      "#practice-result?from=abc&to=55&moves=3",
      "#practice-result?from=89&to=95&moves=3", // ended higher than it started
      "#practice-result?from=0&to=0&moves=3",
      "#practice-result?from=-89&to=55&moves=3",
      "#practice-result?from=1e3&to=55&moves=3",
      "#practice-result?from=0x59&to=55&moves=3",
      "#practice-result?from=89.999&to=55&moves=3",
      "#practice-result?from=100000&to=55&moves=3",
      "#practice-result?from=89&to=55&moves=2.5",
      "#practice-result?from=89&to=55&moves=1000",
      "#practice-result?from=%3Cscript%3E&to=55&moves=3",
      "#practice-result?from= 89&to=55&moves=3",
    ];
    for (const hash of bad) expect(readShared(hash), hash).toBeUndefined();
    // Extra parameters are not read: the result never shows more than its three figures.
    expect(readShared("#practice-result?from=89&to=55&moves=3&name=Alex%20Rivera")).toEqual(result);
  });
});

describe("Practice", () => {
  const settle = () => act(async () => {});

  it("plays the practice on the live-call screen, labelled, then shows the result and shares a link", async () => {
    vi.useFakeTimers();
    const writeText = vi.fn(() => Promise.resolve());
    const share = vi.fn(() => Promise.resolve());
    vi.stubGlobal("navigator", { ...navigator, clipboard: { writeText }, share });
    render(<Practice speed={1000} onExit={() => {}} />);
    expect(screen.getByRole("note").textContent).toMatch(/^Practice · AI operator, no phone\./);
    expect(within(screen.getByRole("region", { name: "Call status" })).getByText("Practice")).toBeTruthy();

    for (const button of ["Counter $55", "Mention leverage", "Accept $55"]) {
      await act(async () => vi.advanceTimersByTime(100));
      await settle();
      fireEvent.click(screen.getAllByRole("button", { name: button }).at(-1)!); // the newest card
    }
    await act(async () => vi.advanceTimersByTime(100));
    await settle();

    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("$89 down to $55. In 3 moves.");
    const card = within(screen.getByRole("article", { name: "Practice result" }));
    expect(card.getByText("/mo saved · $408 a year")).toBeTruthy();
    expect(card.getByText("3")).toBeTruthy();
    expect(screen.getByRole("note").textContent).toMatch(/^Practice · AI operator, no phone\./);

    fireEvent.click(card.getByRole("button", { name: "Share" }));
    const link = `${location.origin}/#practice-result?from=89&to=55&moves=3`;
    expect((screen.getByLabelText("Share link") as HTMLInputElement).value).toBe(link);
    expect(writeText).toHaveBeenCalledWith(link);
    expect(share).toHaveBeenCalledWith(expect.objectContaining({ url: link }));
    await settle();
    expect(screen.getByRole("status").textContent).toBe("Link copied.");

    fireEvent.click(card.getByRole("button", { name: "Practice again" }));
    expect(screen.getByRole("region", { name: "Call status" })).toBeTruthy(); // a new round on the call screen
  });

  it("a shared result is read-only, and a broken link still offers to try", () => {
    const onTry = vi.fn();
    const { rerender } = render(<SharedResult result={{ start: 89, final: 55, perYear: 408, moves: 3 }} onTry={onTry} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Someone got $89 down to $55. Your turn.");
    expect(screen.queryByRole("button", { name: "Share" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Try it yourself" }));
    expect(onTry).toHaveBeenCalled();

    rerender(<SharedResult onTry={onTry} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("This practice link is broken. Your turn.");
    expect(screen.queryByRole("article")).toBeNull();
    expect(screen.getByRole("button", { name: "Try it yourself" })).toBeTruthy();
  });
});

describe("live practice", () => {
  it("starts the AI operator on the call service and shows a summary that names no final price", () => {
    const sockets: { sent: string[]; onopen?: () => void; onmessage?: (m: { data: string }) => void }[] = [];
    class FakeSocket {
      static OPEN = 1;
      readyState = 1;
      sent: string[] = [];
      onopen?: () => void;
      onmessage?: (m: { data: string }) => void;
      constructor() {
        sockets.push(this);
      }
      send(data: string) {
        this.sent.push(data);
      }
      close() {}
    }
    vi.stubGlobal("WebSocket", FakeSocket);
    const persona = personaFor("Brightwave Internet", { name: "Internet 500", price: 89 });
    expect(persona).toEqual({ company: "Brightwave Internet", product: "Internet 500", price: 89, floor: 55, style: "friendly but firm" });
    render(<Practice persona={persona} onExit={() => {}} />);
    const ws = sockets.at(-1)!;
    act(() => ws.onopen!());
    expect(JSON.parse(ws.sent[0]!)).toEqual({ type: "start", practice: persona });
    act(() => ws.onmessage!({ data: JSON.stringify({ type: "summary", openui: 'root = Summary("No deal today")', at: 1 }) }));
    expect(screen.getByText("No final price this time.")).toBeTruthy();
    expect(screen.getByRole("button", { name: /Practice again/ })).toBeTruthy();
    vi.unstubAllGlobals();
  });
});
