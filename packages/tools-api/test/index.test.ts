import { describe, expect, it } from "vitest";
import {
  EmailRequest,
  EmailSendRequest,
  LetterRequest,
  LetterSendRequest,
  MissionResponse,
  Receipt,
  RunId,
  ScoutRequest,
  SmsPollRequest,
  SmsSendRequest,
} from "../src/index";

const requestId = "3f0c2b9e-8f1a-4c4e-9a57-2d1b6c0e7a11";
const targets = (n: number) => Array.from({ length: n }, (_, i) => ({ placeId: `ChIJexample000${i}` }));

describe("validators", () => {
  it("accept up to five different scout places with a request id, trimming text", () => {
    const parsed = ScoutRequest.parse({ requestId, question: "  Price for 4 tyres?  ", onBehalfOf: "Sam", targets: targets(5) });
    expect(parsed.question).toBe("Price for 4 tyres?");
    const scout = (more: object) => ScoutRequest.safeParse({ requestId, question: "q", onBehalfOf: "Sam", targets: targets(2), ...more }).success;
    expect(scout({ targets: targets(6) })).toBe(false);
    expect(scout({ targets: [] })).toBe(false);
    expect(scout({ targets: [targets(1)[0], targets(1)[0]] })).toBe(false); // the same business twice
    expect(scout({ targets: [{ name: "Tyre A", phone: "+15125550100" }] })).toBe(false); // a number, not a looked-up place
    expect(scout({ requestId: "retry-1" })).toBe(false);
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
    expect(LetterRequest.safeParse({ to: address, from: address, html: "x".repeat(10_001) }).success).toBe(false); // Lob's limit
    expect(EmailRequest.safeParse({ to: "not an email", subject: "s", text: "t" }).success).toBe(false);
  });

  it("need a request id on every billed send", () => {
    const address = { name: "Sam", line1: "1 Main St", city: "Austin", state: "TX", zip: "78701" };
    const letter = { to: address, from: address, html: "<p>Hi</p>" };
    const email = { to: "billing@example.com", subject: "s", text: "t" };
    const sms = { to: "+15125550100", text: "Hi" };
    expect(LetterSendRequest.safeParse({ ...letter, requestId }).success).toBe(true);
    expect(EmailSendRequest.safeParse({ ...email, requestId }).success).toBe(true);
    expect(SmsSendRequest.safeParse({ ...sms, requestId }).success).toBe(true);
    for (const [schema, body] of [[LetterSendRequest, letter], [EmailSendRequest, email], [SmsSendRequest, sms]] as const) {
      expect(schema.safeParse(body).success).toBe(false);
      expect(schema.safeParse({ ...body, requestId: "retry-1" }).success).toBe(false);
    }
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
