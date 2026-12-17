import { describe, expect, it } from "vitest";
import { EmailRequest, LetterRequest, MissionResponse, Receipt, RunId, ScoutRequest, SmsPollRequest } from "../src/index";

const target = { name: "Tyre A", phone: "+15125550100" };

describe("validators", () => {
  it("accept up to five scout targets with E.164 US numbers, trimming text", () => {
    const parsed = ScoutRequest.parse({ question: "  Price for 4 tyres?  ", onBehalfOf: "Sam", targets: Array(5).fill(target) });
    expect(parsed.question).toBe("Price for 4 tyres?");
    expect(ScoutRequest.safeParse({ question: "q", onBehalfOf: "Sam", targets: Array(6).fill(target) }).success).toBe(false);
    expect(ScoutRequest.safeParse({ question: "q", onBehalfOf: "Sam", targets: [] }).success).toBe(false);
  });

  it.each(["512-555-0100", "+442079460958", "+1512555010", "15125550100"])("reject the number %s", (phone) => {
    expect(SmsPollRequest.safeParse({ with: phone }).success).toBe(false);
  });

  it("check run ids, ZIP codes, states and email addresses", () => {
    expect(RunId.safeParse("01JH7Q2KX9MDF4ZB1N8RW3TCVF").success).toBe(true);
    expect(RunId.safeParse("../v1/wallet/balance").success).toBe(false);
    const address = { name: "Sam", line1: "1 Main St", city: "Austin", state: "TX", zip: "78701-1234" };
    expect(LetterRequest.safeParse({ to: address, from: address, html: "<p>Hi</p>" }).success).toBe(true);
    expect(LetterRequest.safeParse({ to: { ...address, state: "Texas" }, from: address, html: "<p>Hi</p>" }).success).toBe(false);
    expect(EmailRequest.safeParse({ to: "not an email", subject: "s", text: "t" }).success).toBe(false);
  });
});

describe("receipts", () => {
  it("need a source, a tool and a non-negative cost", () => {
    expect(Receipt.parse({ source: "Reddit (ScrapeCreators)", tool: "scrapecreators /reddit/search", costUsd: 0.00188 })).toBeTruthy();
    expect(Receipt.safeParse({ source: "x", tool: "y", costUsd: -1 }).success).toBe(false);
    expect(Receipt.safeParse({ source: "x", costUsd: 0 }).success).toBe(false);
  });

  it("come with every successful mission section, and failed sections carry an error instead", () => {
    const receipt = { source: "Web search (Exa)", tool: "exa /search", costUsd: 0.007 };
    const ok = { ok: true, items: [], receipt };
    const failed = { ok: false, error: { code: "timeout", message: "Web search (Exa) took too long" } };
    expect(MissionResponse.safeParse({ offers: ok, reports: failed, rules: ok }).success).toBe(true);
    expect(MissionResponse.safeParse({ offers: { ok: true, items: [] }, reports: ok, rules: ok }).success).toBe(false);
    expect(MissionResponse.safeParse({ offers: ok, reports: { ok: false, error: { code: "oops", message: "" } }, rules: ok }).success).toBe(false);
  });
});
