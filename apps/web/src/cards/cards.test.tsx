import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { Card, propsOf } from "./Card";
import { OfferProps, SummaryProps } from "@line/contract";
import { Gallery, samples } from "./Gallery";

afterEach(cleanup);

const sample = (id: string) => samples.find((s) => s.id === id)!.openui;

/** Renders a sample through the real OpenUI renderer and returns the tap spy. */
function renderCard(id: string, streaming = false) {
  const onTap = vi.fn();
  render(<Card cardId={id} openui={sample(id)} streaming={streaming} onTap={onTap} />);
  return onTap;
}

const click = async (name: string | RegExp) => fireEvent.click(await screen.findByRole("button", { name }));

describe("cards render from OpenUI Lang and emit contract taps", () => {
  it("Offer", async () => {
    const onTap = renderCard("offer-1");
    expect(await screen.findByText("Performance Pro 300 Mbps")).toBeTruthy();
    expect(screen.getByText("No contract")).toBeTruthy();
    expect(screen.getByText("Then $85/mo")).toBeTruthy();
    expect(screen.getByText(/competitor sells 300 Mbps/)).toBeTruthy();

    await click("Accept $55");
    await click("Counter $45");
    await click("Mention leverage");
    await click("Ask about after-promo price");
    expect(onTap.mock.calls.map(([tap]) => tap)).toEqual([
      { type: "tap", cardId: "offer-1", action: "accept" },
      { type: "tap", cardId: "offer-1", action: "counter", value: 45 },
      { type: "tap", cardId: "offer-1", action: "leverage" },
      { type: "tap", cardId: "offer-1", action: "ask_after_promo" },
    ]);
  });

  it("Offer with skipped optional arguments (null) renders without contract or after-promo price", async () => {
    render(<Card cardId="offer-n" openui={`root = Offer("Basic 100", 40, "12 months", null, null, [35])`} onTap={vi.fn()} />);
    expect(await screen.findByText("After promo: unknown")).toBeTruthy();
    expect(screen.queryByText("No contract")).toBeNull();
  });

  it("InfoRequest sends the masked value once and keeps nothing", async () => {
    const onTap = renderCard("info-1");
    const input = (await screen.findByLabelText("Account PIN")) as HTMLInputElement;
    expect(input.type).toBe("password");

    const send = screen.getByRole("button", { name: "Send" }) as HTMLButtonElement;
    fireEvent.change(input, { target: { value: "12a3" } });
    expect(input.value).toBe("123");
    expect(send.disabled).toBe(true);

    fireEvent.change(input, { target: { value: "1234" } });
    fireEvent.click(send);
    expect(onTap).toHaveBeenLastCalledWith({ type: "tap", cardId: "info-1", action: "send", value: "1234" });
    expect(input.value).toBe("");

    await click("I'll say it myself");
    expect(onTap).toHaveBeenLastCalledWith({ type: "tap", cardId: "info-1", action: "say_myself" });
  });

  it("Choice", async () => {
    const onTap = renderCard("choice-1");
    expect(await screen.findByText("Pick a technician visit")).toBeTruthy();
    await click("Thu 1–3 pm");
    expect(onTap).toHaveBeenCalledWith({ type: "tap", cardId: "choice-1", action: "choose", value: "Thu 1–3 pm" });
  });

  it("DeadEnd", async () => {
    const onTap = renderCard("deadend-1");
    expect(await screen.findByText("This is the lowest price I can offer on this plan.")).toBeTruthy();
    await click("Ask for retention");
    await click("Ask for a supervisor");
    await click("End and send a letter");
    expect(onTap.mock.calls.map(([tap]) => tap.action)).toEqual(["retention", "supervisor", "end_with_letter"]);
  });

  it("FactList", async () => {
    renderCard("facts-1");
    expect(await screen.findByText("Confirmed so far")).toBeTruthy();
    expect(screen.getAllByRole("listitem")).toHaveLength(3);
    expect(screen.getByText("Agent: Maria, loyalty team")).toBeTruthy();
  });

  it("Summary", async () => {
    const onTap = renderCard("summary");
    expect(await screen.findByText("BW-48213-K")).toBeTruthy();
    expect(screen.getByText("$39")).toBeTruthy();
    await click("Email the confirmation");
    await click("Send a letter");
    await click("Remind me on Dec 14, 2027");
    expect(onTap.mock.calls.map(([tap]) => [tap.action, tap.value])).toEqual([
      ["follow_up", "email"],
      ["follow_up", "letter"],
      ["remind", "2027-12-14"],
    ]);
  });

  it("Receipt shows source and cost", async () => {
    renderCard("receipt-1");
    expect(await screen.findByText("Monid web search")).toBeTruthy();
    expect(screen.getByText("$0.004")).toBeTruthy();
  });

  it("buttons stay disabled while the card streams", async () => {
    const onTap = renderCard("offer-1", true);
    const accept = (await screen.findByRole("button", { name: "Accept $55" })) as HTMLButtonElement;
    expect(accept.disabled).toBe(true);
    fireEvent.click(accept);
    expect(onTap).not.toHaveBeenCalled();
  });
});

describe("gallery", () => {
  it("logs taps and hides the InfoRequest value", async () => {
    render(<Gallery />);
    const log = screen.getByRole("list", { name: "Taps" });
    fireEvent.change(await screen.findByLabelText("Account PIN"), { target: { value: "4321" } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    expect(within(log).getByText('{"type":"tap","cardId":"info-1","action":"send","value":"[hidden]"}')).toBeTruthy();
    expect(document.body.textContent).not.toContain("4321");
  });
});

describe("propsOf", () => {
  it("reads a card's props by name, leaves skipped (null) arguments out, refuses anything else", () => {
    expect(propsOf('root = Summary("Lowered", null, null, 89.99, 55.5)', "Summary", SummaryProps)).toEqual({
      outcome: "Lowered",
      before: 89.99,
      after: 55.5,
    });
    expect(propsOf('root = Offer("Internet 500", 55)', "Offer", OfferProps)).toEqual({ title: "Internet 500", price: 55 });
    expect(propsOf('root = Offer("Internet 500", 55)', "Summary", SummaryProps)).toBeUndefined();
    // The parser drops an optional argument of the wrong type, and the whole card when a required one is wrong.
    expect(propsOf('root = Summary("Lowered", null, null, "a lot", 50)', "Summary", SummaryProps)).toEqual({ outcome: "Lowered", after: 50 });
    expect(propsOf("root = Summary(42)", "Summary", SummaryProps)).toBeUndefined();
    expect(propsOf("root = Summary(", "Summary", SummaryProps)).toBeUndefined();
  });
});
