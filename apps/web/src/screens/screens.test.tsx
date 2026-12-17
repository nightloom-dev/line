import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sampleLogs } from "../call/client";
import type { ServerEvent } from "../cards/contract";
import { HOLD_PHRASE_MS, LiveCall } from "./LiveCall";
import { Mission, missions } from "./Mission";
import { Summary } from "./Summary";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

// Server events of a sample log (its recorded taps left out), up to and including the event `until` matches.
function sample(name: keyof typeof sampleLogs, until: (e: ServerEvent) => boolean = () => false) {
  const events = (sampleLogs[name].split("\n").filter(Boolean).map((l) => JSON.parse(l)) as { type: string }[]).filter(
    (e): e is ServerEvent => e.type !== "tap",
  );
  const end = events.findIndex(until);
  return end < 0 ? events : events.slice(0, end + 1);
}
const isOffer1 = (e: ServerEvent) => e.type === "card" && e.id === "offer-1";

// The OpenUI renderer settles after the first commit; flush it without waiting on (possibly fake) timers.
const settle = () => act(async () => {});

describe("Mission", () => {
  it("shows the plan, leverage with receipts, and calls with the target and red lines", () => {
    const onCall = vi.fn();
    render(<Mission mission={missions["internet-bill"]} onCall={onCall} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Lower the internet bill at Brightwave Internet.");
    expect(screen.getByText("Internet 500")).toBeTruthy();
    expect(screen.getByText(/Cascade Fiber sells 500 Mbps/)).toBeTruthy();
    expect(screen.getByText("Monid web search")).toBeTruthy();
    expect(screen.getByText("$0.004")).toBeTruthy();
    expect(screen.getByText(/price after any introductory period/)).toBeTruthy();

    fireEvent.change(screen.getByRole("slider"), { target: { value: "50" } });
    expect(screen.getByText(/saves \$39\/mo/)).toBeTruthy();
    fireEvent.click(screen.getByRole("switch", { name: "No TV or phone bundle" }));
    fireEvent.click(screen.getByRole("switch", { name: "Line may say I will cancel" }));

    expect((screen.getByRole("button", { name: "Text instead" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Scout first" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Call" }));
    expect(onCall).toHaveBeenCalledWith({ target: 50, redLines: ["no-contract", "keep-speed", "may-cancel"] });
  });

  it("a mission without a plan has no target slider", () => {
    render(<Mission mission={missions["stock-check"]} onCall={() => {}} />);
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.getAllByRole("switch")).toHaveLength(2);
  });
});

describe("LiveCall", () => {
  const props = { business: "Brightwave Internet", target: 55, onExit: () => {} };

  it("shows the menu path, the hold length, the agent and the facts so far", async () => {
    render(<LiveCall events={sample("internet-bill", isOffer1)} send={() => {}} {...props} />);
    await settle();
    const bar = within(screen.getByRole("region", { name: "Call status" }));
    expect(bar.getByText("Live")).toBeTruthy();
    expect(
      within(screen.getByRole("list", { name: "Menu path" }))
        .getAllByRole("listitem")
        .map((li) => li.textContent),
    ).toEqual(["pressed 2 — billing", "pressed 4 — lower service", "Hold 0:45"]);
    expect(bar.getByText("Maria, loyalty team")).toBeTruthy();
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Brightwave Internet, with Maria.");
    expect(screen.getByText("Internet 500 at $89/mo, promo ended Oct 31")).toBeTruthy();
    expect(screen.getByText(/target \$55\/mo/)).toBeTruthy();
  });

  it("ticks the hold timer while on hold", async () => {
    vi.useFakeTimers();
    render(<LiveCall events={sample("internet-bill", (e) => e.type === "state" && e.state === "hold")} send={() => {}} {...props} />);
    expect(screen.getByText("Hold 0:00")).toBeTruthy();
    await act(async () => vi.advanceTimersByTime(12_000));
    expect(screen.getByText("Hold 0:12")).toBeTruthy();
  });

  it("shows the hold-phrase hint after 3 s without a tap, sends the tap, then retires the card", async () => {
    vi.useFakeTimers();
    const send = vi.fn();
    const events = sample("internet-bill", isOffer1);
    const { rerender } = render(<LiveCall events={events} send={send} {...props} />);
    await settle();
    expect(screen.queryByText(/hold phrase/)).toBeNull();
    await act(async () => vi.advanceTimersByTime(HOLD_PHRASE_MS - 1));
    expect(screen.queryByText(/hold phrase/)).toBeNull();
    await act(async () => vi.advanceTimersByTime(1));
    expect(screen.getByText(/hold phrase/)).toBeTruthy();

    const counter = screen.getByRole("button", { name: "Counter $50" });
    fireEvent.click(counter);
    expect(send).toHaveBeenCalledWith({ type: "tap", cardId: "offer-1", action: "counter", value: 50 });
    expect(screen.getByText("You tapped: counter 50")).toBeTruthy();
    expect(screen.queryByText(/hold phrase/)).toBeNull();
    expect(counter.matches(":disabled")).toBe(true); // the card's fieldset is disabled
    fireEvent.click(screen.getByRole("button", { name: "Accept $65" }));
    expect(send).toHaveBeenCalledTimes(1); // taps on a retired card go nowhere

    // The next card becomes the current one.
    rerender(<LiveCall events={sample("internet-bill", (e) => e.type === "card" && e.id === "offer-2")} send={send} {...props} />);
    await settle();
    expect(screen.getByRole("button", { name: "Accept $50" }).matches(":disabled")).toBe(false);
  });

  it("a PIN goes into the call once and is not shown afterwards", async () => {
    const send = vi.fn();
    const card: ServerEvent = { type: "card", id: "pin", openui: 'root = InfoRequest("Account PIN", "", 4)', at: 1 };
    render(<LiveCall events={[card]} send={send} {...props} />);
    fireEvent.change(await screen.findByLabelText("Account PIN"), { target: { value: "4321" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(send).toHaveBeenCalledWith({ type: "tap", cardId: "pin", action: "send", value: "4321" });
    expect(screen.getByText("You tapped: sent the value")).toBeTruthy();
    expect(document.body.textContent).not.toContain("4321");
  });

  it("hang up and join go to the call; an ended call offers the way back", async () => {
    const send = vi.fn();
    const onExit = vi.fn();
    const events = sample("stock-check", (e) => e.type === "card");
    const { rerender } = render(<LiveCall events={events} send={send} {...props} onExit={onExit} />);
    await settle();
    expect(screen.getByRole("button", { name: "12-speed, $89" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Join the call" }));
    fireEvent.click(screen.getByRole("button", { name: "Hang up" }));
    expect(send.mock.calls.map(([e]) => e)).toEqual([{ type: "join" }, { type: "hangup" }]);

    rerender(<LiveCall events={[...events, { type: "state", state: "ended", at: 30_000 }]} send={send} {...props} onExit={onExit} />);
    expect(screen.getByRole("button", { name: "12-speed, $89" }).matches(":disabled")).toBe(true);
    expect(screen.queryByRole("button", { name: "Hang up" })).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Back to mission" }));
    expect(onExit).toHaveBeenCalled();
  });
});

describe("Summary", () => {
  it("renders the summary from OpenUI Lang with the savings, confirmation and agent", async () => {
    const onDone = vi.fn();
    render(<Summary events={sample("internet-bill")} business="Brightwave Internet" onDone={onDone} />);
    expect(await screen.findByText("BW-48213-K")).toBeTruthy();
    expect(screen.getByText("$39")).toBeTruthy();
    expect(screen.getByRole("img", { name: "Was $89/mo, now $50/mo" })).toBeTruthy();
    expect(screen.getAllByText("Maria, loyalty team")).toHaveLength(1);
    expect(screen.getByText("Confirmation BW-48213-K")).toBeTruthy(); // facts from the call

    fireEvent.click(screen.getByRole("button", { name: "Email the confirmation" }));
    expect(screen.getByRole("status").textContent).toMatch(/not connected yet/);
    expect(screen.getByRole("button", { name: /Remind me on Dec 14, 2027/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New mission" }));
    expect(onDone).toHaveBeenCalled();
  });

  it("a summary without prices has no savings bar", async () => {
    render(<Summary events={sample("stock-check")} business="Riverside Cycles" onDone={() => {}} />);
    expect(await screen.findByText(/held until 6 pm today under Alex/)).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("button", { name: /Remind me/ })).toBeNull();
  });
});
