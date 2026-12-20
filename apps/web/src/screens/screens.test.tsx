import type { Business, ScoutCall, ScoutResponse } from "@line/tools-api";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sampleLogs } from "../call/client";
import type { ServerEvent } from "@line/contract";
import { ToolsError, Unreachable, type Tools } from "../tools/client";
import { Bills } from "./Bills";
import { loadBills, missionFor, saveBills } from "./billStore";
import { HOLD_PHRASE_MS, LiveCall } from "./LiveCall";
import { Mission, missions, promoLine, sampleAccount } from "./Mission";
import { compare, Scout, statusLabel } from "./Scout";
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
  it("shows the plan, leverage with receipts, and calls with the target and red lines", async () => {
    const onCall = vi.fn();
    render(<Mission mission={missions["internet-bill"]} onCall={onCall} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Lower the internet bill at Brightwave Internet.");
    expect(screen.getByText("Internet 500")).toBeTruthy();
    expect(screen.getByText(/Cascade Fiber sells 500 Mbps/)).toBeTruthy();
    expect(screen.getByText("Monid web search")).toBeTruthy();
    expect(screen.getByText("$0.004")).toBeTruthy();
    expect(screen.getByText("3 lookups · $0.017")).toBeTruthy();
    expect(screen.getByText(/price after any introductory period/)).toBeTruthy();

    fireEvent.change(screen.getByRole("slider"), { target: { value: "50" } });
    expect(await screen.findByText(/saves \$39\/mo/)).toBeTruthy(); // the figure runs to the new value
    fireEvent.click(screen.getByRole("switch", { name: "No TV or phone bundle" }));
    fireEvent.click(screen.getByRole("switch", { name: "Line may say I will cancel" }));

    expect((screen.getByRole("button", { name: "Text" }) as HTMLButtonElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Scout" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("button", { name: "Call Brightwave Internet" }));
    expect(onCall).toHaveBeenCalledWith({ target: 50, redLines: ["no-contract", "keep-speed", "may-cancel"] });
  });

  it("on the public site asks for the visitor's US or Canada phone before a live call", () => {
    const onCall = vi.fn();
    render(<Mission mission={missions["internet-bill"]} askPhone onCall={onCall} />);
    const call = screen.getByRole("button", { name: "Call Brightwave Internet" }) as HTMLButtonElement;
    const phone = screen.getByRole("textbox", { name: /Your phone \(US or Canada\)/ });
    expect(call.disabled).toBe(true);
    fireEvent.change(phone, { target: { value: "+44 7911 123456" } });
    expect(call.disabled).toBe(true);
    fireEvent.change(phone, { target: { value: "1 (415) 392-2671" } });
    fireEvent.click(call);
    expect(onCall).toHaveBeenCalledWith(expect.objectContaining({ phone: "+14153922671" }));
  });

  it("the run of the call follows the target and the red lines", () => {
    render(<Mission mission={missions["internet-bill"]} onCall={() => {}} />);
    const steps = () =>
      within(screen.getByRole("region", { name: "How Line will run the call" }))
        .getAllByRole("listitem")
        .map((li) => li.lastChild!.textContent);
    expect(steps()).toEqual([
      "Says it is an AI assistant calling for Alex Rivera, and that the call may be recorded.",
      "Asks for the loyalty team: 4 customers got $50–55/mo there in the last 3 months.",
      "Names Cascade Fiber: 500 Mbps for $45/mo at your address, no contract.",
      "Asks the price after the promo. FCC broadband labels require providers to state it.",
      "Holds out for $55/mo. A new contract, a speed under 500 Mbps, or a TV or phone bundle is refused before it is said. Won't say you'll cancel.",
      "Each offer comes to you as a card. Nothing is agreed until you tap.",
    ]);
    fireEvent.change(screen.getByRole("slider"), { target: { value: "48" } });
    fireEvent.click(screen.getByRole("switch", { name: "No TV or phone bundle" }));
    expect(steps()[4]).toBe("Holds out for $48/mo. A new contract or a speed under 500 Mbps is refused before it is said. Won't say you'll cancel.");
    fireEvent.click(screen.getByRole("switch", { name: "Line may say I will cancel" }));
    expect(steps()[4]).toBe(
      "Holds out for $48/mo. A new contract or a speed under 500 Mbps is refused before it is said. May say you'll cancel if the offer stays above target.",
    );
    fireEvent.click(screen.getByRole("switch", { name: "No new contract" }));
    fireEvent.click(screen.getByRole("switch", { name: "Keep 500 Mbps or faster" }));
    expect(steps()[4]).toBe("Holds out for $48/mo. May say you'll cancel if the offer stays above target.");
  });

  it("a mission without a plan has no target slider", () => {
    render(<Mission mission={missions["stock-check"]} onCall={() => {}} />);
    expect(screen.queryByRole("slider")).toBeNull();
    expect(screen.getAllByRole("switch")).toHaveLength(2);
    expect(screen.getByText("A payment over the phone or an order instead of a hold is refused before it is said.")).toBeTruthy();
  });

  it("shows the user's bills, this mission's marked, and the earlier calls with what they saved", () => {
    render(<Mission mission={missions["internet-bill"]} account={sampleAccount} onCall={() => {}} />);
    const bills = within(screen.getByRole("region", { name: "Your bills" }));
    expect(bills.getByText("$237.99/mo")).toBeTruthy();
    const rows = bills.getAllByRole("listitem");
    expect(rows.map((li) => li.querySelector(".label")!.textContent)).toEqual([
      "Brightwave Internet",
      "Kestrel Mobile",
      "Ironside Fitness",
      "Halcyon Stream",
    ]);
    expect(rows[0]!.textContent).toMatch(/This mission$/);
    expect(rows.filter((li) => li.hasAttribute("data-now"))).toHaveLength(1);

    const calls = within(screen.getByRole("region", { name: "Earlier calls" }));
    expect(calls.getAllByRole("row")).toHaveLength(5); // the head, three calls, the total
    expect(calls.getByText("3 calls, 32 minutes")).toBeTruthy();
    expect(calls.getByText("$21")).toBeTruthy();
    expect(calls.getByText("$252 a year so far, before this call.")).toBeTruthy();
    expect(screen.getByText(/^Sample data:/)).toBeTruthy();
  });

  it("leaves out what it has no data for, and opens another saved bill's Mission", () => {
    render(<Mission mission={missions["internet-bill"]} onCall={() => {}} />);
    expect(screen.queryByRole("region", { name: "Your bills" })).toBeNull();
    expect(screen.queryByRole("region", { name: "Earlier calls" })).toBeNull();
    expect(screen.queryByText(/^Sample data:/)).toBeNull();
    cleanup();

    const onBill = vi.fn();
    const saved = sampleAccount.bills.slice(0, 2);
    render(<Mission mission={missions["internet-bill"]} account={{ bills: saved, calls: [] }} onBill={onBill} onCall={() => {}} />);
    expect(screen.queryByRole("button", { name: "Internet 500" })).toBeNull(); // this mission's bill
    fireEvent.click(screen.getByRole("button", { name: "Unlimited, 2 lines" }));
    expect(onBill).toHaveBeenCalledWith(saved[1]);
    expect(screen.queryByRole("region", { name: "Earlier calls" })).toBeNull();
  });

  it("says a promo by how near its end is", () => {
    const today = new Date(2026, 11, 19);
    const bill = (promoEnds?: string) => ({ id: "b", name: "Plan", provider: "P", price: 1, promoEnds });
    expect(promoLine(bill("2026-10-31"), today)).toEqual({ text: "Promo ended Oct 31", soon: true });
    expect(promoLine(bill("2027-01-09"), today)).toEqual({ text: "Promo ends in 21 days, Jan 9", soon: true });
    expect(promoLine(bill("2027-09-14"), today)).toEqual({ text: "Promo ends Sep 14, 2027", soon: false });
    expect(promoLine(bill(), today)).toEqual({ text: "No promo end date", soon: false });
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

  it("a tap Line refuses opens the card again, with the reason", async () => {
    const send = vi.fn();
    const card: ServerEvent = { type: "card", id: "offer-9", openui: 'root = Offer("Internet 500", 80, "24 months", true, null, [55, 68])', at: 1 };
    const { rerender } = render(<LiveCall events={[card]} send={send} {...props} />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept $80" }));
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Counter $55" }).matches(":disabled")).toBe(true);
    const refused: ServerEvent = { type: "refused", cardId: "offer-9", reason: "Red line: No new contract", at: 2 };
    rerender(<LiveCall events={[card, refused]} send={send} {...props} />);
    expect((await screen.findByRole("alert")).textContent).toContain("Line won't say that. Red line: No new contract");
    fireEvent.click(screen.getByRole("button", { name: "Counter $55" }));
    expect(send).toHaveBeenLastCalledWith({ type: "tap", cardId: "offer-9", action: "counter", value: 55 });
  });

  it("says plainly when a sample plays instead of a real call", async () => {
    const { rerender } = render(<LiveCall events={sample("stock-check", (e) => e.type === "card")} send={() => {}} {...props} sample />);
    expect(screen.getByRole("note").textContent).toMatch(/^Sample call · nothing is dialed\./);
    expect(screen.getByText(/^Sample call/, { selector: ".eyebrow" })).toBeTruthy();
    expect(within(screen.getByRole("region", { name: "Call status" })).getByText("Sample")).toBeTruthy();
    rerender(<LiveCall events={sample("stock-check", (e) => e.type === "card")} send={() => {}} {...props} />);
    expect(screen.queryByRole("note")).toBeNull();
    expect(screen.queryByText("Sample")).toBeNull();
    expect(screen.getByText(/^Live call/, { selector: ".eyebrow" })).toBeTruthy();
  });

  it("hang up and join go to the call; an ended call offers the way back", async () => {
    const send = vi.fn();
    const onExit = vi.fn();
    const events = sample("stock-check", (e) => e.type === "card");
    const { rerender } = render(<LiveCall events={events} send={send} {...props} onExit={onExit} />);
    await settle();
    expect(screen.getByRole("button", { name: "12-speed, $89" })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Join the call" }));
    expect(screen.getByRole("button", { name: "Joining is not built yet" }).matches(":disabled")).toBe(true); // no false "Joined"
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
    expect(screen.getByRole("region", { name: "Follow-up email" })).toBeTruthy(); // FollowUp.test.tsx covers it
    expect(screen.getByRole("button", { name: /Remind me on Dec 14, 2027/ })).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "New mission" }));
    expect(onDone).toHaveBeenCalled();
  });

  it("shows only the facts the summary kept, when it kept some", async () => {
    const events: ServerEvent[] = [
      { type: "fact", id: "fact-1", text: "Business offered $70 a month", at: 1 },
      { type: "fact", id: "fact-2", text: "Sam offered $70 a month", at: 2 },
      { type: "summary", openui: 'root = Summary("Lowered to $69/mo", null, "BW4479", 89, 69, null, ["$20/mo off, no contract", "Confirmation BW4479"])', at: 3 },
    ];
    render(<Summary events={events} business="Brightwave Internet" onDone={() => {}} />);
    const list = within(await screen.findByRole("complementary"));
    expect(list.getByText("$20/mo off, no contract")).toBeTruthy();
    expect(list.queryByText("Sam offered $70 a month")).toBeNull();
  });

  it("after a call for a saved bill, saves the new price and promo end back to it", async () => {
    localStorage.clear();
    const bill = { id: "b1", name: "Internet 500", provider: "Brightwave Internet", price: 89, promoEnds: "2026-10-31" };
    saveBills([bill, { id: "b2", name: "Gym", provider: "Ironside", price: 35 }]);
    const onSaveBill = vi.fn();
    render(<Summary events={sample("internet-bill")} business="Brightwave Internet" bill={bill} onSaveBill={onSaveBill} sample onDone={() => {}} />);
    const form = within(screen.getByRole("form", { name: "Save to your bill" }));
    expect(form.getByText(/^Sample call: these are the sample's figures/)).toBeTruthy();
    // From the summary: $50 a month; the reminder (Dec 14, 2027) is two weeks before the promo ends.
    expect((form.getByLabelText("New monthly price, $") as HTMLInputElement).value).toBe("50");
    expect((form.getByLabelText("New promo end") as HTMLInputElement).value).toBe("2027-12-28");
    fireEvent.click(form.getByRole("button", { name: "Save to bill" }));
    expect(form.getByRole("status").textContent).toBe("Saved: Internet 500 is now $50/mo on your bills.");
    const saved = { ...bill, price: 50, promoEnds: "2027-12-28" };
    expect(loadBills()).toEqual([saved, { id: "b2", name: "Gym", provider: "Ironside", price: 35 }]);
    expect(onSaveBill).toHaveBeenCalledWith(saved);
  });

  it("says plainly when the call was a sample", async () => {
    const { rerender } = render(<Summary events={sample("stock-check")} business="Riverside Cycles" sample onDone={() => {}} />);
    expect(screen.getByRole("note").textContent).toMatch(/^Sample call · nothing is dialed\./);
    expect(screen.getByText("Sample call summary · Riverside Cycles")).toBeTruthy();
    rerender(<Summary events={sample("stock-check")} business="Riverside Cycles" onDone={() => {}} />);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("a summary without prices has no savings bar", async () => {
    render(<Summary events={sample("stock-check")} business="Riverside Cycles" onDone={() => {}} />);
    expect(await screen.findByText(/held until 6 pm today under Alex/)).toBeTruthy();
    expect(screen.queryByRole("img")).toBeNull();
    expect(screen.queryByRole("button", { name: /Remind me/ })).toBeNull();
  });
});

describe("Bills", () => {
  const ymd = (days: number) => new Date(Date.now() + days * 86_400_000).toLocaleDateString("en-CA"); // YYYY-MM-DD

  it("adds, edits and removes bills, soonest promo end first, and Renegotiate opens that bill's Mission", () => {
    localStorage.clear();
    saveBills([{ id: "gym", name: "Gym", provider: "Ironside", price: 35, promoEnds: ymd(90) }]);
    const onRenegotiate = vi.fn();
    render(<Bills onRenegotiate={onRenegotiate} onBack={() => {}} />);
    const form = within(screen.getByRole("complementary", { name: "Add a bill" }));
    fireEvent.change(form.getByLabelText("Name"), { target: { value: "Internet 500" } });
    fireEvent.change(form.getByLabelText("Provider"), { target: { value: "Brightwave Internet" } });
    fireEvent.change(form.getByLabelText("Monthly price, $"), { target: { value: "89" } });
    fireEvent.change(form.getByLabelText("Promo ends"), { target: { value: ymd(-3) } });
    fireEvent.change(form.getByLabelText("Phone (optional)"), { target: { value: "555-0147" } });
    fireEvent.click(form.getByRole("button", { name: "Add bill" }));
    expect(form.getByRole("alert").textContent).toMatch(/^Phone: use a US or Canadian number/);
    fireEvent.change(form.getByLabelText("Phone (optional)"), { target: { value: "(212) 555-0147" } });
    fireEvent.click(form.getByRole("button", { name: "Add bill" }));
    expect(form.queryByRole("alert")).toBeNull();

    const items = () => within(screen.getByRole("list", { name: "Bills" })).getAllByRole("article");
    expect(items().map((a) => a.getAttribute("aria-label"))).toEqual(["Internet 500, Brightwave Internet", "Gym, Ironside"]);
    expect(screen.getByText("promo ended 3 days ago")).toBeTruthy();
    expect(screen.getByText("promo ends in 90 days")).toBeTruthy();
    expect(loadBills().find((b) => b.name === "Internet 500")).toMatchObject({ price: 89, phone: "+12125550147" });

    fireEvent.click(within(items()[1]!).getByRole("button", { name: "Edit" }));
    const edit = within(screen.getByRole("complementary", { name: "Edit bill" }));
    fireEvent.change(edit.getByLabelText("Monthly price, $"), { target: { value: "29.5" } });
    fireEvent.click(edit.getByRole("button", { name: "Save bill" }));
    expect(screen.getByText("$29.50")).toBeTruthy();
    expect(loadBills().find((b) => b.id === "gym")!.price).toBe(29.5);

    const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(false).mockReturnValueOnce(true);
    fireEvent.click(within(items()[1]!).getByRole("button", { name: "Remove" }));
    expect(items()).toHaveLength(2); // said no
    fireEvent.click(within(items()[1]!).getByRole("button", { name: "Remove" }));
    expect(items()).toHaveLength(1);
    expect(loadBills().map((b) => b.name)).toEqual(["Internet 500"]);
    confirm.mockRestore();

    fireEvent.click(screen.getByRole("button", { name: "Renegotiate" }));
    const bill = onRenegotiate.mock.calls[0]![0];
    expect(bill).toMatchObject({ name: "Internet 500", provider: "Brightwave Internet", price: 89 });
    cleanup();

    // The Mission it opens: the bill's plan and price, a target below it, and the call carries that target.
    const onCall = vi.fn();
    render(<Mission mission={missionFor(bill)} onCall={onCall} />);
    expect(screen.getByRole("heading", { level: 1 }).textContent).toBe("Renegotiate Internet 500 at Brightwave Internet.");
    expect(screen.getByText("Promo ended 3 days ago")).toBeTruthy();
    expect(screen.getByText("Your bills")).toBeTruthy(); // the plan's receipt
    expect(screen.queryByText("What Line knows")).toBeNull(); // no leverage yet
    expect((screen.getByRole("slider") as HTMLInputElement).value).toBe("71");
    fireEvent.click(screen.getByRole("button", { name: "Call Brightwave Internet" }));
    expect(onCall).toHaveBeenCalledWith({ target: 71, redLines: ["no-contract", "no-bundle"] });
  });

  it("an empty board says how it works", () => {
    localStorage.clear();
    render(<Bills onRenegotiate={() => {}} onBack={() => {}} />);
    expect(screen.getByText(/No bills yet/)).toBeTruthy();
    expect(screen.queryByRole("list", { name: "Bills" })).toBeNull();
  });
});

describe("Scout", () => {
  const places: Business[] = [
    { name: "Cascade Fiber", phone: "+15125550101", placeId: "p1", rating: 4.5 },
    { name: "Northline Cable", phone: "+15125550102", placeId: "p2" },
    { name: "Pinecrest Wireless", phone: "+15125550103", placeId: "p3" },
    { name: "Overseas ISP", placeId: "p9", address: "1 Example Rd, London" }, // no US number: cannot be called
  ];
  const mapsReceipt = { source: "Google Maps (SerpApi)", tool: "serpapi /google/maps", costUsd: 0.015 };
  const callReceipt = { source: "AgentLine call", tool: "agentline /place-calls", costUsd: 0.2 };
  const id = (n: number) => `01JH7Q2KX9MDF4ZB1N8RW3TCV${n}`;
  const said = (...lines: string[]): ScoutCall["transcript"] => [
    { speaker: "line", text: "Hi, this is an AI assistant calling on behalf of Alex. What is your price for 500 Mbps?" },
    ...lines.map((text) => ({ speaker: "agent" as const, text })),
  ];
  const scout = missions["internet-bill"].scout!;

  // Routes the Scout screen never calls.
  const unused = { pollSms: vi.fn(), sendSms: vi.fn(), previewLetter: vi.fn(), sendLetter: vi.fn(), previewEmail: vi.fn(), sendEmail: vi.fn() };

  /** Tools whose scout answers come from `polls`, one list per round; the last round repeats. */
  function fakeTools(started: ScoutResponse, polls: ScoutCall[][] = []) {
    let round = 0;
    return {
      ...unused,
      demo: false,
      lookup: vi.fn(async () => ({ businesses: places, receipt: mapsReceipt })),
      startScout: vi.fn(async () => started),
      pollScout: vi.fn(async () => ({ calls: polls[Math.min(round++, polls.length - 1)] ?? [] })),
      stopScout: vi.fn(async (callId: string) => ({ callId, stopping: true })),
    } satisfies Tools;
  }

  const tick = (ms: number) => act(async () => void (await vi.advanceTimersByTimeAsync(ms)));
  const flush = () => act(async () => {});

  async function startCalls(tools: Tools, names: string[], props: Partial<Parameters<typeof Scout>[0]> = {}) {
    render(<Scout goal="Lower the internet bill" scout={scout} tools={tools} pollMs={1000} onCall={() => {}} onBack={() => {}} {...props} />);
    fireEvent.click(screen.getByRole("button", { name: "Find places" }));
    await flush();
    for (const name of names) fireEvent.click(screen.getByRole("checkbox", { name: new RegExp(name) }));
    fireEvent.click(screen.getByRole("button", { name: /^Call \d places?$/ }));
    await flush();
  }
  const tile = (name: string) => within(screen.getByRole("list", { name: "Calls" })).getByText(name).closest("li")!;

  it("looks places up and lets the user pick up to five places with a US number", async () => {
    const tools = fakeTools({ calls: [] });
    render(<Scout goal="g" scout={scout} tools={tools} onCall={() => {}} onBack={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Find places" }));
    await flush();
    expect(tools.lookup).toHaveBeenCalledWith({ query: "internet provider", near: "100 Congress Ave, Austin, TX" });
    expect(screen.getByText("Google Maps (SerpApi)")).toBeTruthy(); // the lookup's receipt
    expect(screen.getByText(/No US number listed/)).toBeTruthy();
    expect((screen.getByRole("checkbox", { name: /Overseas ISP/ }) as HTMLInputElement).disabled).toBe(true);
    expect((screen.getByRole("button", { name: "Call 1 place" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole("checkbox", { name: /Cascade Fiber/ }));
    expect((screen.getByRole("button", { name: "Call 1 place" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows a tile per call from the polled statuses, and nothing finer than Monid gives", async () => {
    vi.useFakeTimers();
    const tools = fakeTools(
      {
        calls: [
          { callId: id(1), status: "dialing", transcript: [], receipt: callReceipt },
          { callId: id(2), status: "dialing", transcript: [], receipt: callReceipt },
          { status: "failed", error: { code: "blocked", message: "Run cap of $0.20 reached" }, transcript: [] },
        ],
      },
      [
        [
          { callId: id(1), status: "live", transcript: [] },
          { callId: id(2), status: "dialing", transcript: [] },
        ],
        [
          { callId: id(1), status: "done", outcome: "completed", transcript: said("It is $45 a month."), receipt: callReceipt },
          { callId: id(2), status: "done", outcome: "no-answer", transcript: [], receipt: callReceipt },
        ],
      ],
    );
    await startCalls(tools, ["Cascade Fiber", "Northline Cable", "Pinecrest Wireless"]);
    expect(tools.startScout).toHaveBeenCalledWith(
      expect.objectContaining({ question: scout.question, onBehalfOf: "Alex Rivera", targets: [{ placeId: "p1" }, { placeId: "p2" }, { placeId: "p3" }] }),
    );
    expect(within(tile("Cascade Fiber")).getByText("Dialing")).toBeTruthy();
    expect(within(tile("Pinecrest Wireless")).getByText("Failed")).toBeTruthy();
    expect(within(tile("Pinecrest Wireless")).getByText("Run cap of $0.20 reached")).toBeTruthy();

    await tick(1000);
    expect(tools.pollScout).toHaveBeenLastCalledWith([id(1), id(2)]); // never the call that did not start
    expect(within(tile("Cascade Fiber")).getByText("Live")).toBeTruthy();
    expect(within(tile("Northline Cable")).getByText("Dialing")).toBeTruthy();

    await tick(1000);
    expect(within(tile("Cascade Fiber")).getByText("Done")).toBeTruthy();
    expect(within(tile("Northline Cable")).getByText("No answer")).toBeTruthy();
    await tick(5000);
    expect(tools.pollScout).toHaveBeenCalledTimes(2); // nothing left running
    expect(document.body.textContent).not.toMatch(/On hold|Answered/);
  });

  it("hangs up a running call through the tools API", async () => {
    vi.useFakeTimers();
    const tools = fakeTools({ calls: [{ callId: id(1), status: "live", transcript: [] }] }, [[{ callId: id(1), status: "failed", outcome: "stopped", transcript: [] }]]);
    await startCalls(tools, ["Cascade Fiber"]);
    fireEvent.click(screen.getByRole("button", { name: "Hang up Cascade Fiber" }));
    await flush();
    expect(tools.stopScout).toHaveBeenCalledWith(id(1));
    expect(screen.getByText("Hanging up…")).toBeTruthy();
    await tick(1000);
    expect(within(tile("Cascade Fiber")).getByText("Stopped")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Hang up Cascade Fiber" })).toBeNull();
  });

  it("builds the comparison table from transcripts, cheapest first, each row with its receipt; a tap calls that place", async () => {
    vi.useFakeTimers();
    const onCall = vi.fn();
    const tools = fakeTools({
      calls: [
        { callId: id(1), status: "done", outcome: "completed", transcript: said("Northline, this is Dana.", "We can do $60 a month for 12 months, then $85.", "Ask for Dana."), receipt: callReceipt },
        { callId: id(2), status: "done", outcome: "completed", transcript: said("Cascade Fiber.", "Fiber is $45 a month. No contract."), receipt: callReceipt },
        { callId: id(3), status: "done", outcome: "busy", transcript: [], receipt: { ...callReceipt, costUsd: 0 } },
      ],
    });
    await startCalls(tools, ["Northline Cable", "Cascade Fiber", "Pinecrest Wireless"], { onCall });
    const table = within(screen.getByRole("region", { name: "Compare" }));
    const rows = table.getAllByRole("row").slice(1);
    expect(rows.map((r) => within(r).getByRole("rowheader").textContent)).toEqual(["Cascade Fiber", "Northline Cable", "Pinecrest Wireless"]);
    expect(rows.map((r) => r.querySelector(".scout-price")!.textContent)).toEqual(["$45", "$60", "—"]);
    expect(rows[1]!.textContent).toContain("We can do $60 a month for 12 months, then $85.");
    expect(rows[1]!.textContent).toContain("Ask for Dana.");
    expect(rows[1]!.textContent).not.toContain("this is Dana"); // how they picked up is not a note
    expect(rows[2]!.textContent).toContain("Busy");
    for (const row of rows) expect(within(row).getByText("AgentLine call")).toBeTruthy();
    expect(within(rows[0]!).getByText("$0.20")).toBeTruthy();
    expect(within(rows[2]!).getByText("free")).toBeTruthy();

    fireEvent.click(table.getByRole("button", { name: "Call Northline Cable" }));
    expect(onCall).toHaveBeenCalledTimes(1);
    expect(onCall).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Northline Cable", phone: "+15125550102" }));
    fireEvent.click(within(rows[0]!).getByText(/Fiber is \$45/)); // anywhere on the row
    expect(onCall).toHaveBeenLastCalledWith(expect.objectContaining({ name: "Cascade Fiber" }));
  });

  it("falls back to the labelled demo data when the tools service is not reachable", async () => {
    const tools = fakeTools({ calls: [] });
    tools.lookup.mockRejectedValue(new Unreachable("The tools service is not reachable (HTTP 502)"));
    const demo = { ...fakeTools({ calls: [] }), demo: true };
    demo.lookup.mockResolvedValue({ businesses: [{ name: "Demo Shop", phone: "+15125550101", placeId: "d1" }], receipt: { source: "Demo data", tool: "demo", costUsd: 0 } });
    render(<Scout goal="g" scout={scout} tools={tools} demo={async () => demo} onCall={() => {}} onBack={() => {}} />);
    expect(screen.queryByRole("note")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Find places" }));
    await flush();
    expect(screen.getByRole("note").textContent).toMatch(/Demo data: .* made up\. No call is placed\./);
    expect(screen.getByText("Scout · demo data")).toBeTruthy();
    fireEvent.click(screen.getByRole("checkbox", { name: /Demo Shop/ }));
    fireEvent.click(screen.getByRole("button", { name: "Call 1 place" }));
    await flush();
    expect(demo.startScout).toHaveBeenCalled();
    expect(tools.startScout).not.toHaveBeenCalled();
  });

  it("without demo data, an unreachable service is an error, not made-up data", async () => {
    const tools = fakeTools({ calls: [] });
    tools.lookup.mockRejectedValue(new Unreachable("The tools service is not reachable (HTTP 502)"));
    render(<Scout goal="g" scout={scout} tools={tools} onCall={() => {}} onBack={() => {}} />);
    fireEvent.click(screen.getByRole("button", { name: "Find places" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toBe("The tools service is not reachable (HTTP 502)");
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("starts once per tap, and repeats an unanswered start with the same request id", async () => {
    const tools = fakeTools({ calls: [{ callId: id(1), status: "dialing", transcript: [] }] });
    let release!: () => void;
    tools.startScout
      .mockRejectedValueOnce(new Unreachable("The tools service is not reachable"))
      .mockRejectedValueOnce(new ToolsError({ code: "not_configured", message: "No AgentLine number in the Monid workspace" }))
      .mockImplementationOnce(() => new Promise((resolve) => (release = () => resolve({ calls: [{ callId: id(1), status: "dialing", transcript: [] }] }))));
    await startCalls(tools, ["Cascade Fiber"]);
    expect(screen.getByRole("alert").textContent).toBe("The tools service is not reachable");
    fireEvent.click(screen.getByRole("button", { name: "Call 1 place" }));
    await flush();
    expect(screen.getByRole("alert").textContent).toBe("No AgentLine number in the Monid workspace");
    fireEvent.click(screen.getByRole("button", { name: "Call 1 place" }));
    fireEvent.click(screen.getByRole("button", { name: "Call 1 place" })); // a double tap while the first is in flight
    expect(tools.startScout).toHaveBeenCalledTimes(3);
    const ids = tools.startScout.mock.calls.map((c) => (c as unknown as [{ requestId: string }])[0].requestId);
    expect(ids[1]).toBe(ids[0]); // no answer: the repeat may get the calls the first placed, not new ones
    expect(ids[2]).not.toBe(ids[1]); // answered: the next start is a new request
    await act(async () => release());
    expect(screen.getByRole("list", { name: "Calls" })).toBeTruthy();
  });
});

describe("Scout comparison", () => {
  const call = (transcript: ScoutCall["transcript"], more: Partial<ScoutCall> = {}): ScoutCall => ({ status: "done", outcome: "completed", transcript, ...more });

  it("reads the first price the business said, not Line's question", () => {
    const row = compare(
      call([
        { speaker: "line", text: "Is it still $50?" },
        { speaker: "agent", text: "Hill Street Bikes." },
        { speaker: "agent", text: "We have one at $1,092.50. Fitting is included. Anything else?" },
      ]),
    );
    expect(row).toEqual({ price: 1092.5, terms: "We have one at $1,092.50. Fitting is included.", notes: "Anything else?" });
  });

  it("keeps an answer without a price, and gives the outcome as the note of a call that went nowhere", () => {
    expect(compare(call([{ speaker: "agent", text: "Spoke and Chain." }, { speaker: "agent", text: "Not in stock right now." }]))).toEqual({
      price: undefined,
      terms: "Not in stock right now.",
      notes: "",
    });
    expect(compare(call([], { outcome: "no-answer" })).notes).toBe("No answer");
    expect(compare({ status: "failed", error: { code: "timeout", message: "AgentLine call took too long" }, transcript: [] }).notes).toBe(
      "AgentLine call took too long",
    );
  });

  it.each([
    [{ status: "dialing" }, "Dialing"],
    [{ status: "live" }, "Live"],
    [{ status: "done", outcome: "completed" }, "Done"],
    [{ status: "done" }, "Done"],
    [{ status: "done", outcome: "no-answer" }, "No answer"],
    [{ status: "failed", outcome: "stopped" }, "Stopped"],
    [{ status: "failed" }, "Failed"],
  ] as const)("labels %o as %s", (c, label) => {
    expect(statusLabel({ transcript: [], ...c })).toBe(label);
  });
});
