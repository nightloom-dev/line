import type { SmsMessage, SmsSendRequest } from "@line/tools-api";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { ToolsError, Unreachable, type Tools } from "../tools/client";
import { DEMO_REPLY_MS, demoTools } from "../tools/demo";
import { missions } from "./Mission";
import { asksForSecret, readOffer, TextThread } from "./TextThread";

afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

const settle = () => act(async () => {});
const advance = (ms: number) => act(() => vi.advanceTimersByTimeAsync(ms));

const POLL = 1000;
const phone = "+12125550147";
const offerText = "Hi Alex, I can offer Internet 500 at $65/mo for 12 months, no contract, then $89/mo.";
const free = { source: "AgentLine SMS", tool: "agentline /list-messages", costUsd: 0 };
const paid = { source: "AgentLine SMS", tool: "agentline /send-messages", costUsd: 0.02 };
const unused = () => Promise.reject(new Error("not used by the Text screen"));

/** Tools with only the text routes the test gives. */
const stub = (routes: Partial<Tools>): Tools => ({
  demo: false,
  lookup: unused,
  startScout: unused,
  pollScout: unused,
  stopScout: unused,
  pollSms: unused,
  sendSms: unused,
  previewLetter: unused,
  sendLetter: unused,
  previewEmail: unused,
  sendEmail: unused,
  ...routes,
});
const echo = async ({ text }: SmsSendRequest) => ({ message: { id: "out-1", direction: "out" as const, text, status: "queued" }, receipt: paid });

function renderThread(tools: Tools, demo?: () => Promise<Tools>) {
  const plan = { target: 55, redLines: [] };
  render(<TextThread mission={missions["internet-bill"]} plan={plan} phone={phone} tools={tools} demo={demo} pollMs={POLL} onExit={() => {}} />);
  return screen.getByRole("textbox", { name: "Text to send" }) as HTMLTextAreaElement;
}

describe("SMS rules", () => {
  it("a monthly price makes an offer; other texts stay plain messages", () => {
    expect(readOffer(offerText)).toEqual({ price: 65, term: "12 months", contract: false, afterPromo: 89 });
    expect(readOffer("It's $40 a month, but that needs a 2-year contract.")).toEqual({ price: 40, contract: true });
    expect(readOffer("We have it in 12-speed ($89) and 11-speed ($64). Which one?")).toBeUndefined();
  });

  it("flags a text that asks for a secret", () => {
    expect(asksForSecret("Can you text me the account PIN?")).toBe(true);
    expect(asksForSecret(offerText)).toBe(false);
  });
});

describe("Text thread", () => {
  it("polls the thread, turns an offer into a card, and sends only what the user drafted and sent", async () => {
    vi.useFakeTimers();
    let thread: SmsMessage[] = [];
    const tools = stub({ pollSms: vi.fn(async () => ({ messages: thread, receipt: free })), sendSms: vi.fn(echo) });
    const box = renderThread(tools);
    await settle();
    expect(tools.pollSms).toHaveBeenCalledWith(phone);
    expect(box.value).toMatch(/^Hi, this is an AI assistant texting on behalf of Alex Rivera\./);

    // The business answers; the next poll shows the text with an Offer card under it.
    thread = [{ id: "in-1", direction: "in", text: offerText, at: "2026-12-17T15:00:00Z" }];
    await advance(POLL);
    expect(tools.pollSms).toHaveBeenCalledTimes(2);
    expect(screen.getByText(offerText)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Counter $55" }));
    expect(box.value).toBe("Could you do $55/mo?");
    fireEvent.click(screen.getByRole("button", { name: "Accept $65" }));
    expect(box.value).toBe("Yes, please go ahead with $65/mo for 12 months. Please text me the confirmation number.");
    fireEvent.click(screen.getByRole("button", { name: "Could you do $55/mo?" })); // quick reply
    expect(box.value).toBe("Could you do $55/mo?");

    // Taps only draft: however long the thread stays open, nothing goes out without Send.
    await advance(POLL * 3);
    expect(tools.sendSms).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settle();
    expect(tools.sendSms).toHaveBeenCalledExactlyOnceWith({ requestId: expect.any(String), to: phone, text: "Could you do $55/mo?" });
    expect(box.value).toBe("");
    expect(screen.getByText("1 text sent")).toBeTruthy();
    expect(screen.getByText("$0.02")).toBeTruthy();
    // Answered: the card retires, and the next poll keeps the sent text even before the list has it.
    expect(screen.getByRole("button", { name: "Counter $55" }).matches(":disabled")).toBe(true);
    await advance(POLL);
    expect(screen.getByText("Could you do $55/mo?", { selector: "p" })).toBeTruthy();
  });

  it("repeats a send that got no answer with the same request id, and a new one after an answer", async () => {
    const sendSms = vi
      .fn<Tools["sendSms"]>()
      .mockRejectedValueOnce(new Unreachable("The tools service is not reachable"))
      .mockRejectedValueOnce(new ToolsError({ code: "provider_error", message: "AgentLine refused the number" }))
      .mockImplementation(echo);
    const box = renderThread(stub({ pollSms: async () => ({ messages: [], receipt: free }), sendSms }));
    await settle();
    const send = async () => {
      fireEvent.click(screen.getByRole("button", { name: "Send" }));
      await settle();
    };
    await send();
    expect(screen.getByRole("alert").textContent).toBe("The tools service is not reachable");
    expect(box.value).toMatch(/^Hi, this is an AI assistant/); // the draft stays
    await send();
    expect(screen.getByRole("alert").textContent).toBe("AgentLine refused the number");
    await send();
    const ids = sendSms.mock.calls.map(([r]) => r.requestId);
    expect(ids[1]).toBe(ids[0]); // no answer: maybe sent, so the repeat must not send twice
    expect(ids[2]).not.toBe(ids[1]); // answered with an error: the next send is a new text
    expect(box.value).toBe("");
  });

  it("a changed text after no answer is a new send", async () => {
    const sendSms = vi.fn<Tools["sendSms"]>().mockRejectedValueOnce(new Unreachable("down")).mockImplementation(echo);
    const box = renderThread(stub({ pollSms: async () => ({ messages: [], receipt: free }), sendSms }));
    await settle();
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settle();
    fireEvent.change(box, { target: { value: "Hi, AI assistant for Alex Rivera here." } });
    fireEvent.click(screen.getByRole("button", { name: "Send" }));
    await settle();
    expect(sendSms.mock.calls[1]![0].requestId).not.toBe(sendSms.mock.calls[0]![0].requestId);
  });

  it("without the tools service, development gets a labelled demo thread: nothing is sent, answers are made up", async () => {
    vi.useFakeTimers();
    const tools = stub({ pollSms: vi.fn(() => Promise.reject(new Unreachable("down"))), sendSms: vi.fn(echo) });
    const box = renderThread(tools, async () => demoTools("internet-bill"));
    await settle();
    await settle();
    expect(screen.getByRole("note").textContent).toMatch(/^Demo data: the tools service is not running/);
    expect(screen.getByText(/· demo data/)).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Send" })); // the drafted opener
    await settle();
    expect(screen.getByText(/texting on behalf of Alex Rivera/, { selector: "p" })).toBeTruthy();
    expect(box.value).toBe("");
    await advance(DEMO_REPLY_MS + POLL);
    expect(screen.getByRole("button", { name: "Accept $65" })).toBeTruthy();
    expect(tools.sendSms).not.toHaveBeenCalled(); // the real route was never used
    expect(tools.pollSms).toHaveBeenCalledTimes(1);
    expect(screen.queryByText(/text sent/)).toBeNull(); // no receipt: nothing was billed
  });

  it("in production, a missing tools service is an error and sending stays off", async () => {
    renderThread(stub({ pollSms: () => Promise.reject(new Unreachable("The tools service is not reachable")) }));
    await settle();
    expect(screen.getByRole("alert").textContent).toBe("The tools service is not reachable");
    expect((screen.getByRole("button", { name: "Send" }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.queryByRole("note")).toBeNull();
  });

  it("a text that asks for a secret stays a plain message with a warning", async () => {
    const ask = { id: "in-1", direction: "in" as const, text: "Sure. Can you text me the last 4 digits of the card on file?" };
    renderThread(stub({ pollSms: async () => ({ messages: [ask], receipt: free }) }));
    await settle();
    expect(screen.getByText(/Do not text a PIN or card digits/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /Accept/ })).toBeNull();
  });
});
