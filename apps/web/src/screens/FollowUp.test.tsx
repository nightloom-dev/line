import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { sampleLogs } from "../call/client";
import type { ServerEvent } from "../cards/contract";
import { ToolsError, Unreachable, type Tools } from "../tools/client";
import { demoTools } from "../tools/demo";
import { missions } from "./Mission";
import { Summary } from "./Summary";

afterEach(cleanup);

const settle = () => act(async () => {});
const events = sampleLogs["internet-bill"]
  .split("\n")
  .filter(Boolean)
  .map((l) => JSON.parse(l))
  .filter((e): e is ServerEvent => e.type !== "tap");
const proofUrl = "https://proofs.example/letter.pdf";
const letterId = "01JFQ8Z3K4M5N6P7Q8R9S0T1V2";
const lobReceipt = { source: "Letter (Lob)", tool: "lob /letters/send", costUsd: 0.834, estimated: true };
const unused = () => Promise.reject(new Error("not used by the follow-up"));

/** Tools with only the follow-up routes the test gives. */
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
const proof = async () => ({ proofUrl, pages: 1, sheets: 1, receipt: { source: "Letter (Lob)", tool: "lob /letters/preview", costUsd: 0 } });
const mailed = async () => ({ letterId, status: "scheduled" as const, receipt: lobReceipt });

/** Summary of the internet bill call, with the follow-up for `button` opened. */
async function openFollowUp(button: "Email the confirmation" | "Send a letter", tools: Tools, extra: { demo?: () => Promise<Tools>; sample?: boolean } = {}) {
  render(<Summary events={events} business="Brightwave Internet" contact={missions["internet-bill"].contact} tools={tools} {...extra} onDone={() => {}} />);
  fireEvent.click(await screen.findByRole("button", { name: button }));
  return within(screen.getByRole("region", { name: button === "Send a letter" ? "Follow-up letter" : "Follow-up email" }));
}

describe("Follow-up", () => {
  it("email: a preview first, then send exactly what was previewed, then the receipt", async () => {
    const tools = stub({
      previewEmail: vi.fn(async (email) => ({ from: "line@agentmail.example", ...email })),
      sendEmail: vi.fn(async () => ({ messageId: "msg-1", receipt: { source: "Email (AgentMail)", tool: "agentmail /send-messages", costUsd: 0.001 } })),
    });
    const panel = await openFollowUp("Email the confirmation", tools);
    expect((panel.getByLabelText("To") as HTMLInputElement).value).toBe("retention@brightwave.example");
    expect((panel.getByLabelText("Message") as HTMLTextAreaElement).value).toContain("- Confirmation BW-48213-K");
    fireEvent.change(panel.getByLabelText("Subject"), { target: { value: "Our call: BW-48213-K" } });
    expect(tools.previewEmail).not.toHaveBeenCalled();

    fireEvent.click(panel.getByRole("button", { name: "Preview" }));
    await settle();
    const previewed = vi.mocked(tools.previewEmail).mock.calls[0]![0];
    expect(previewed).toMatchObject({ to: "retention@brightwave.example", subject: "Our call: BW-48213-K" });
    expect(panel.getByText("line@agentmail.example")).toBeTruthy();
    expect(panel.getByText("Our call: BW-48213-K")).toBeTruthy();
    expect(tools.sendEmail).not.toHaveBeenCalled();

    fireEvent.click(panel.getByRole("button", { name: "Send email" }));
    await settle();
    expect(tools.sendEmail).toHaveBeenCalledExactlyOnceWith({ ...previewed, requestId: expect.any(String) });
    expect(panel.getByText("Email sent.")).toBeTruthy();
    expect(panel.getByText("Email (AgentMail)")).toBeTruthy();
    expect(panel.getByText("$0.001")).toBeTruthy();
  });

  it("letter: the PDF proof, then a second confirm before the paid send", async () => {
    const tools = stub({ previewLetter: vi.fn(proof), sendLetter: vi.fn(mailed) });
    const panel = await openFollowUp("Send a letter", tools);
    fireEvent.click(panel.getByRole("button", { name: "Preview" }));
    await settle();
    const previewed = vi.mocked(tools.previewLetter).mock.calls[0]![0];
    expect(previewed.to).toEqual({ name: "Brightwave Internet", line1: "PO Box 4410", city: "Denver", state: "CO", zip: "80217" });
    expect(previewed.from.name).toBe("Alex Rivera");
    expect(previewed.html).toContain("Confirmation BW-48213-K");
    expect(panel.getByRole("link", { name: "Open the PDF proof" }).getAttribute("href")).toBe(proofUrl);
    expect(panel.getByText("1 page, 1 sheet")).toBeTruthy();

    fireEvent.click(panel.getByRole("button", { name: "Mail the letter" }));
    expect(tools.sendLetter).not.toHaveBeenCalled(); // the first tap only asks
    expect(panel.getByRole("group", { name: "Confirm mailing" }).textContent).toMatch(/listed from \$0\.83/);
    fireEvent.click(panel.getByRole("button", { name: "Not now" }));
    expect(panel.queryByRole("group", { name: "Confirm mailing" })).toBeNull();

    fireEvent.click(panel.getByRole("button", { name: "Mail the letter" }));
    fireEvent.click(panel.getByRole("button", { name: "Yes, mail it" }));
    await settle();
    expect(tools.sendLetter).toHaveBeenCalledExactlyOnceWith({ ...previewed, requestId: expect.any(String) });
    expect(panel.getByText("Letter scheduled: Lob prints it within 4 hours.")).toBeTruthy();
    expect(panel.getByText(letterId)).toBeTruthy();
    expect(panel.getByText("$0.83")).toBeTruthy();
    expect(panel.getByText("listed price, final charge pending")).toBeTruthy();
  });

  it("letter: a send that got no answer repeats with the same request id, so it mails and charges once", async () => {
    const sendLetter = vi
      .fn<Tools["sendLetter"]>()
      .mockRejectedValueOnce(new Unreachable("The tools service is not reachable"))
      .mockRejectedValueOnce(new ToolsError({ code: "rate_limited", message: "The same request is still being started", retryAfterSec: 1 }))
      .mockImplementation(mailed);
    const panel = await openFollowUp("Send a letter", stub({ previewLetter: proof, sendLetter }));
    fireEvent.click(panel.getByRole("button", { name: "Preview" }));
    await settle();
    fireEvent.click(panel.getByRole("button", { name: "Mail the letter" }));
    for (let i = 0; i < 3; i++) {
      fireEvent.click(panel.getByRole("button", { name: "Yes, mail it" }));
      await settle();
    }
    const ids = sendLetter.mock.calls.map(([r]) => r.requestId);
    expect(new Set(ids).size).toBe(1);
    expect(panel.getByText(/Letter scheduled/)).toBeTruthy();
  });

  it("letter: after an answered error, or a changed body, the next send is a new request", async () => {
    const sendLetter = vi
      .fn<Tools["sendLetter"]>()
      .mockRejectedValueOnce(new Unreachable("down"))
      .mockRejectedValueOnce(new ToolsError({ code: "provider_error", message: "Lob could not mail it" }))
      .mockRejectedValueOnce(new ToolsError({ code: "provider_error", message: "Lob could not mail it" }))
      .mockImplementation(mailed);
    const panel = await openFollowUp("Send a letter", stub({ previewLetter: proof, sendLetter }));
    const mail = async () => {
      fireEvent.click(panel.getByRole("button", { name: "Yes, mail it" }));
      await settle();
    };
    fireEvent.click(panel.getByRole("button", { name: "Preview" }));
    await settle();
    fireEvent.click(panel.getByRole("button", { name: "Mail the letter" }));
    await mail(); // no answer: the id is kept…
    fireEvent.click(panel.getByRole("button", { name: "Not now" }));
    fireEvent.click(panel.getByRole("button", { name: "Edit" }));
    fireEvent.click(panel.getByRole("button", { name: "Preview" })); // …through a re-preview of the same body…
    await settle();
    fireEvent.click(panel.getByRole("button", { name: "Mail the letter" }));
    await mail(); // answered with an error
    fireEvent.click(panel.getByRole("button", { name: "Not now" }));
    fireEvent.click(panel.getByRole("button", { name: "Edit" }));
    fireEvent.change(panel.getByLabelText("Letter"), { target: { value: "A changed letter." } });
    fireEvent.click(panel.getByRole("button", { name: "Preview" })); // …until the body changes
    await settle();
    fireEvent.click(panel.getByRole("button", { name: "Mail the letter" }));
    await mail(); // answered with an error
    expect(panel.getByRole("alert").textContent).toBe("Lob could not mail it");
    await mail();
    const [a, b, c, d] = sendLetter.mock.calls.map(([r]) => r.requestId);
    expect(b).toBe(a); // same body after an unanswered send: never a second letter
    expect(c).not.toBe(b); // answered error and a changed body: a new request
    expect(d).not.toBe(c); // answered error: a new request
  });

  it("in development without the tools service, the preview is the labelled demo and sending is off", async () => {
    const tools = stub({ previewLetter: () => Promise.reject(new Unreachable("down")), sendLetter: vi.fn(mailed) });
    const panel = await openFollowUp("Send a letter", tools, { demo: async () => demoTools("internet-bill") });
    fireEvent.click(panel.getByRole("button", { name: "Preview" }));
    await settle();
    expect(panel.getByRole("note").textContent).toMatch(/^Demo data: the tools service is not running/);
    expect(decodeURIComponent(panel.getByTitle("Letter preview").getAttribute("src")!)).toContain("Confirmation BW-48213-K");
    expect(panel.queryByRole("link", { name: "Open the PDF proof" })).toBeNull();
    expect((panel.getByRole("button", { name: "Mail the letter" }) as HTMLButtonElement).disabled).toBe(true);
    expect(tools.sendLetter).not.toHaveBeenCalled();
  });

  it("in production, a missing tools service is an error, with no preview", async () => {
    const panel = await openFollowUp("Send a letter", stub({ previewLetter: () => Promise.reject(new Unreachable("The tools service is not reachable")) }));
    fireEvent.click(panel.getByRole("button", { name: "Preview" }));
    await settle();
    expect(panel.getByRole("alert").textContent).toBe("The tools service is not reachable");
    expect(panel.queryByTitle("Letter preview")).toBeNull();
  });

  it("an invalid address never leaves the browser", async () => {
    const tools = stub({ previewLetter: vi.fn(proof) });
    const panel = await openFollowUp("Send a letter", tools);
    fireEvent.change(within(panel.getByRole("group", { name: "To" })).getByLabelText("ZIP"), { target: { value: "802" } });
    fireEvent.click(panel.getByRole("button", { name: "Preview" }));
    expect(panel.getByRole("alert").textContent).toBe("to zip: use a US ZIP code");
    expect(tools.previewLetter).not.toHaveBeenCalled();
  });

  it("after a sample call, the panel says the draft lists sample facts", async () => {
    const panel = await openFollowUp("Send a letter", stub({}), { sample: true });
    expect(panel.getByText(/Sample call: the draft lists the sample's facts/)).toBeTruthy();
  });
});
