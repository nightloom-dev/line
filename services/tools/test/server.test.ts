// The tools HTTP API end to end: real server, real modules; only Monid is replaced, at fetch, by doc-derived fixtures.
import type { AddressInfo } from "node:net";
import {
  EmailPreviewResponse,
  EmailSendResponse,
  ErrorBody,
  LetterPreviewResponse,
  LetterSendResponse,
  LookupResponse,
  MissionResponse,
  ScoutResponse,
  ScoutStopResponse,
  SmsPollResponse,
  SmsSendResponse,
} from "@line/tools-api";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { createToolsServer } from "../src/index.ts";
import { documented, fakeMonid, fixture, type MonidRequest } from "./fake-monid.ts";

const key = "monid_live_test_key_0123456789";
const server = createToolsServer();
let base = "";

beforeAll(async () => {
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve)); // a free ephemeral port
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => new Promise((resolve) => server.close(resolve)));
beforeEach(() => vi.stubEnv("MONID_API_KEY", key));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function api(path: string, body?: unknown) {
  const res = await fetch(base + path, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) });
  const text = await res.text();
  expect(text).not.toContain(key);
  return { status: res.status, json: JSON.parse(text) };
}

const runFor = (requests: MonidRequest[], endpoint: string) => requests.find((r) => r.body?.endpoint === endpoint)?.body;
const keysFor = (requests: MonidRequest[], endpoint: string) =>
  requests.filter((r) => r.body?.endpoint === endpoint).map((r) => r.headers.get("idempotency-key"));
const requestId = "6c1e0f7a-2b9d-4e3a-8f51-0d7c9b2a4e16";
const letter = {
  to: { name: "Example ISP Billing", line1: "1 Example Plaza", city: "Philadelphia", state: "PA", zip: "19103" },
  from: { name: "Sam Doe", line1: "100 Congress Ave", city: "Austin", state: "TX", zip: "78701" },
  html: "<p>Confirming the agreement of 17 December 2026: $55/month for 12 months.</p>",
};

describe("lookup", () => {
  it("returns businesses with dialable numbers and a receipt", async () => {
    const requests = fakeMonid();
    const { status, json } = await api("/api/tools/lookup", { query: "coffee", near: "Austin, TX" });
    expect(status).toBe(200);
    const { businesses, receipt } = LookupResponse.parse(json);
    expect(businesses[0]).toMatchObject({ name: "Example Coffee Roasters", phone: "+15125550100", rating: 4.6 });
    expect(businesses[1]!.phone).toBeUndefined(); // a London number: AgentLine can't dial it
    expect(receipt).toEqual({ source: "Google Maps (SerpApi)", tool: "serpapi /google/maps", costUsd: 0.015 });
    expect(runFor(requests, "/google/maps").input.queryParams).toEqual({ type: "search", q: "coffee near Austin, TX" });
  });
});

describe("mission", () => {
  const request = { business: "Example ISP", address: "100 Congress Ave, Austin, TX 78701", goal: "Lower my internet bill below $60" };

  it("gathers offers, reports and rules, each with its receipt", async () => {
    const requests = fakeMonid();
    const { status, json } = await api("/api/tools/mission", request);
    expect(status).toBe(200);
    const { offers, reports, rules } = MissionResponse.parse(json);
    expect(offers).toMatchObject({ ok: true, items: [{ url: "https://example.com/fiber-austin" }], receipt: { costUsd: 0.07 } });
    expect(reports).toMatchObject({
      ok: true,
      items: [{ subreddit: "ExampleISP", url: expect.stringMatching(/^https:\/\/www\.reddit\.com\/r\//) }],
      receipt: { tool: "scrapecreators /reddit/search", costUsd: 0.00188 },
    });
    expect(rules).toMatchObject({ ok: true, items: [{ citation: "Tex. Bus. & Com. Code § 17.46", quote: expect.stringContaining("deceptive") }] });
    expect(runFor(requests, "/us/statutes/search").input.body.state).toEqual(["tx", "federal"]); // Vaquill takes lowercase
  });

  it("keeps the other sections when one source fails", async () => {
    fakeMonid((r) =>
      r.body.provider === "vaquill"
        ? { status: 422, body: { runId: "01JH7Q2KX9MDF4ZB1N8RW3TCVD", status: "COMPLETED", providerResponse: { httpStatus: 422, error: "unknown state" } } }
        : documented(r),
    );
    const { json } = await api("/api/tools/mission", request);
    const { offers, reports, rules } = MissionResponse.parse(json);
    expect([offers.ok, reports.ok]).toEqual([true, true]);
    expect(rules).toMatchObject({ ok: false, error: { code: "provider_error" } });
  });
});

describe("scout", () => {
  const coffee = "ChIJexample0001"; // +15125550100 in the Maps fixture
  const tyres = "ChIJexample0003"; // +15125550101
  const request = {
    requestId: "3f0c2b9e-8f1a-4c4e-9a57-2d1b6c0e7a11",
    question: "How much for four 225/45R17 tyres fitted today?",
    onBehalfOf: "Sam",
    targets: [{ placeId: coffee }, { placeId: tyres }],
  };
  const placed = (requests: MonidRequest[]) => requests.filter((r) => r.body?.endpoint === "/place-calls");

  // Scout dials only numbers a lookup listed, so each test looks the places up first.
  beforeEach(async () => {
    fakeMonid();
    await api("/api/tools/lookup", { query: "tyres", near: "Austin, TX" });
    vi.unstubAllGlobals();
  });

  it("starts one disclosed, time-boxed call per place, to the number the lookup listed", async () => {
    const requests = fakeMonid();
    const { status, json } = await api("/api/tools/scout", request);
    expect(status).toBe(200);
    const { calls } = ScoutResponse.parse(json);
    expect(calls.map((c) => c.status)).toEqual(["live", "live"]);
    expect(calls[0]!.receipt).toEqual({ source: "AgentLine call", tool: "agentline /place-calls", costUsd: 0.1, estimated: true });
    const bodies = placed(requests).map((r) => r.body.input.body);
    expect(bodies.map((b) => b.to)).toEqual(["+15125550100", "+15125550101"]);
    expect(bodies[0]).toMatchObject({ fromNumberId: "num_example", greeting: expect.stringContaining("AI assistant calling on behalf of Sam") });
    expect(bodies[0].instructions).toContain("Do not agree to");
    expect(bodies[0].instructions).toContain("under 3 minutes");
  });

  describe("business lines only", () => {
    it.each([
      ["a place no lookup listed", "ChIJneverLookedUp"],
      ["a listed place without a US number", "ChIJexample0002"], // the London cafe
    ])("refuses %s and calls nobody", async (_, placeId) => {
      const requests = fakeMonid();
      const { status, json } = await api("/api/tools/scout", { ...request, targets: [{ placeId: coffee }, { placeId }] });
      expect(status).toBe(400);
      expect(ErrorBody.parse(json).error).toMatchObject({ code: "bad_request", message: expect.stringContaining("Look the business up first") });
      expect(requests).toHaveLength(0);
    });

    it("never dials a number sent in the request", async () => {
      const requests = fakeMonid();
      const { status } = await api("/api/tools/scout", { ...request, targets: [{ placeId: coffee, phone: "+15125559999" }] });
      expect(status).toBe(200);
      expect(placed(requests).map((r) => r.body.input.body.to)).toEqual(["+15125550100"]);
    });
  });

  describe("double submission", () => {
    it("sends one idempotency key per request and place, so a repeat gets the same calls", async () => {
      const requests = fakeMonid();
      const first = ScoutResponse.parse((await api("/api/tools/scout", request)).json);
      const again = ScoutResponse.parse((await api("/api/tools/scout", request)).json);
      const keys = placed(requests).map((r) => r.headers.get("idempotency-key"));
      expect(keys).toEqual([
        `scout:${request.requestId}:${coffee}`,
        `scout:${request.requestId}:${tyres}`,
        `scout:${request.requestId}:${coffee}`,
        `scout:${request.requestId}:${tyres}`,
      ]);
      expect(again.calls.map((c) => c.callId)).toEqual(first.calls.map((c) => c.callId)); // Monid answers a repeat with the same run
    });

    it("asks to repeat while the first request is still starting", async () => {
      fakeMonid((r) =>
        r.body?.endpoint === "/place-calls"
          ? { status: 409, body: { code: 409, message: "Idempotency key in use", errorCode: "IDEMPOTENCY_KEY_IN_USE" } }
          : documented(r),
      );
      const { calls } = ScoutResponse.parse((await api("/api/tools/scout", request)).json);
      expect(calls[0]).toMatchObject({ status: "failed", error: { code: "rate_limited", retryAfterSec: 1 } });
    });

    it("refuses a request id reused for a different question", async () => {
      fakeMonid((r) =>
        r.body?.endpoint === "/place-calls"
          ? { status: 422, body: { code: 422, message: "Idempotency key reused", errorCode: "IDEMPOTENCY_KEY_REUSED" } }
          : documented(r),
      );
      const { calls } = ScoutResponse.parse((await api("/api/tools/scout", { ...request, question: "Other?" })).json);
      expect(calls[0]).toMatchObject({ status: "failed", error: { code: "bad_request" } });
    });

    it("refuses the same place twice", async () => {
      const requests = fakeMonid();
      const { status } = await api("/api/tools/scout", { ...request, targets: [{ placeId: coffee }, { placeId: coffee }] });
      expect(status).toBe(400);
      expect(requests).toHaveLength(0);
    });
  });

  it("polls calls into transcripts with the final cost", async () => {
    const requests = fakeMonid();
    const { json } = await api("/api/tools/scout?calls=01JH7Q2KX9MDF4ZB1N8RW3TCVF");
    const [call] = ScoutResponse.parse(json).calls;
    expect(call).toMatchObject({ callId: "01JH7Q2KX9MDF4ZB1N8RW3TCVF", status: "done", outcome: "completed", receipt: { costUsd: 0.1 } });
    expect(call!.receipt!.estimated).toBeUndefined();
    expect(call!.transcript.map((t) => t.speaker)).toEqual(["line", "agent"]);
    expect(requests[0]).toMatchObject({ method: "GET", path: "/v1/runs/01JH7Q2KX9MDF4ZB1N8RW3TCVF" });
  });

  it("keeps the call id of a call it could not read, and marks a stopped call", async () => {
    fakeMonid((r) =>
      r.path.endsWith("TCVQ")
        ? { body: { runId: "01JH7Q2KX9MDF4ZB1N8RW3TCVQ", status: "TIMED_OUT" } }
        : { body: { ...fixture("agentline-place-calls-done"), status: "STOPPED", output: null } },
    );
    const { calls } = ScoutResponse.parse((await api("/api/tools/scout?calls=01JH7Q2KX9MDF4ZB1N8RW3TCVQ,01JH7Q2KX9MDF4ZB1N8RW3TCVF")).json);
    expect(calls[0]).toMatchObject({ callId: "01JH7Q2KX9MDF4ZB1N8RW3TCVQ", status: "failed", error: { code: "timeout" } });
    expect(calls[1]).toMatchObject({ callId: "01JH7Q2KX9MDF4ZB1N8RW3TCVF", status: "failed", outcome: "stopped" });
  });

  it("reports a call that could not start without failing the others", async () => {
    fakeMonid((r) =>
      r.body?.input?.body?.to === "+15125550101"
        ? { body: { runId: "01JH7Q2KX9MDF4ZB1N8RW3TCVQ", status: "BLOCKED", reason: "Run cap of $0.20 reached" } }
        : documented(r),
    );
    const { calls } = ScoutResponse.parse((await api("/api/tools/scout", request)).json);
    expect(calls[0]!.status).toBe("live");
    expect(calls[1]).toMatchObject({ status: "failed", error: { code: "blocked", message: "Run cap of $0.20 reached" } });
  });

  it("needs an AgentLine number in the workspace", async () => {
    fakeMonid((r) => (r.body.endpoint === "/list-numbers" ? { body: { runId: "01JH7Q2KX9MDF4ZB1N8RW3TCVE", status: "COMPLETED", output: { items: [] } } } : documented(r)));
    const { status, json } = await api("/api/tools/scout", request);
    expect(status).toBe(503);
    expect(ErrorBody.parse(json).error.code).toBe("not_configured");
  });

  it.each([
    ["six targets", { ...request, targets: Array.from({ length: 6 }, (_, i) => ({ placeId: `p${i}` })) }],
    ["no request id", { ...request, requestId: undefined }],
    ["no question", { ...request, question: " " }],
  ])("rejects %s", async (_, body) => {
    const requests = fakeMonid();
    const { status, json } = await api("/api/tools/scout", body);
    expect(status).toBe(400);
    expect(ErrorBody.parse(json).error.code).toBe("bad_request");
    expect(requests).toHaveLength(0);
  });

  describe("stop", () => {
    const callId = "01JH7Q2KX9MDF4ZB1N8RW3TCVF";

    it("hangs up a scout call through Monid's stop", async () => {
      const requests = fakeMonid();
      const { status, json } = await api("/api/tools/scout/stop", { callId });
      expect(status).toBe(200);
      expect(ScoutStopResponse.parse(json)).toEqual({ callId, stopping: true });
      expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual([`GET /v1/runs/${callId}`, `POST /v1/runs/${callId}/stop`]);
      expect(requests[1]!.headers.get("content-type")).toBeNull(); // no body
    });

    it("answers stopping: false for a call that had already ended", async () => {
      fakeMonid((r) => (r.method === "POST" ? { status: 409, body: { code: 409, message: "Run is terminal", errorCode: "CONFLICT" } } : documented(r)));
      expect(ScoutStopResponse.parse((await api("/api/tools/scout/stop", { callId })).json)).toEqual({ callId, stopping: false });
    });

    it("never stops a run that is not a call (a letter in its cancellation window)", async () => {
      const requests = fakeMonid(() => ({ body: fixture("lob-letters-send-accepted") }));
      const { status, json } = await api("/api/tools/scout/stop", { callId: "01JH7Q2KX9MDF4ZB1N8RW3TCVP" });
      expect(status).toBe(404);
      expect(ErrorBody.parse(json).error.code).toBe("not_found");
      expect(requests.map((r) => r.method)).toEqual(["GET"]);
    });

    it("rejects an id that is not a run id", async () => {
      const requests = fakeMonid();
      expect((await api("/api/tools/scout/stop", { callId: "../wallet" })).status).toBe(400);
      expect(requests).toHaveLength(0);
    });
  });
});

describe("sms", () => {
  it("sends from our number", async () => {
    const requests = fakeMonid();
    const { json } = await api("/api/tools/sms", { requestId, to: "+15125550100", text: "Do you have 4 tyres?" });
    expect(SmsSendResponse.parse(json)).toMatchObject({ message: { id: "msg_out_1", direction: "out", status: "sent" }, receipt: { costUsd: 0.02 } });
    expect(runFor(requests, "/send-messages").input.body).toEqual({ fromNumberId: "num_example", to: "+15125550100", body: "Do you have 4 tyres?" });
    expect(keysFor(requests, "/send-messages")).toEqual([`sms:${requestId}`]);
  });

  it("needs a request id to send", async () => {
    const requests = fakeMonid();
    const { status } = await api("/api/tools/sms", { to: "+15125550100", text: "Do you have 4 tyres?" });
    expect(status).toBe(400);
    expect(requests).toHaveLength(0);
  });

  it("polls only the conversation with that number, oldest first", async () => {
    const requests = fakeMonid();
    const { json } = await api(`/api/tools/sms?with=${encodeURIComponent("+15125550100")}`);
    const { messages, receipt } = SmsPollResponse.parse(json);
    expect(messages.map((m) => [m.id, m.direction])).toEqual([["msg_out_1", "out"], ["msg_in_2", "in"]]);
    expect(receipt.costUsd).toBe(0);
    expect(runFor(requests, "/list-messages").input).toEqual({ body: { numberId: "num_example", limit: 50 } }); // in the body, not the query
  });
});

describe("letter", () => {
  it("previews for free with a proof", async () => {
    const requests = fakeMonid();
    const { json } = await api("/api/tools/letter/preview", letter);
    expect(LetterPreviewResponse.parse(json)).toMatchObject({ proofUrl: expect.stringMatching(/\.pdf$/), sheets: 1, receipt: { costUsd: 0 } });
    const run = runFor(requests, "/letters/preview");
    expect(run.maxCost).toBe(0);
    expect(run.input.body).toMatchObject({ file: letter.html, color: false, mail_type: "usps_first_class" });
    expect(run.input.body.to).toMatchObject({ address_line1: "1 Example Plaza", address_state: "PA", address_zip: "19103" });
  });

  it("waits for a proof Lob is still rendering", async () => {
    const proof = fixture("lob-letters-preview");
    fakeMonid((r) => (r.method === "GET" ? { body: proof } : { status: 202, body: { runId: proof.runId, status: "RUNNING" } }));
    const { json } = await api("/api/tools/letter/preview", letter);
    expect(LetterPreviewResponse.parse(json).proofUrl).toBe(proof.output.url);
  });

  it("refuses letter HTML over Lob's 10,000 characters before asking Monid", async () => {
    const requests = fakeMonid();
    const html = `<p>${"x".repeat(10_000)}</p>`;
    const { status, json } = await api("/api/tools/letter/preview", { ...letter, html });
    expect(status).toBe(400);
    expect(ErrorBody.parse(json).error.message).toMatch(/at most 10,000 characters/);
    expect((await api("/api/tools/letter/send", { ...letter, html, requestId })).status).toBe(400);
    expect(requests).toHaveLength(0);
  });

  it("sends, scheduled inside Lob's cancellation window", async () => {
    const requests = fakeMonid();
    const { json } = await api("/api/tools/letter/send", { ...letter, requestId });
    expect(LetterSendResponse.parse(json)).toEqual({
      letterId: "01JH7Q2KX9MDF4ZB1N8RW3TCVP",
      status: "scheduled",
      receipt: { source: "Letter (Lob)", tool: "lob /letters/send", costUsd: 0.834, estimated: true },
    });
    expect(runFor(requests, "/letters/send").input.body).not.toHaveProperty("requestId"); // ours, not Lob's
  });

  describe("no double mailing", () => {
    it("sends one idempotency key per request, so a repeat gets the same letter", async () => {
      const requests = fakeMonid();
      const first = LetterSendResponse.parse((await api("/api/tools/letter/send", { ...letter, requestId })).json);
      const again = LetterSendResponse.parse((await api("/api/tools/letter/send", { ...letter, requestId })).json);
      expect(keysFor(requests, "/letters/send")).toEqual([`letter:${requestId}`, `letter:${requestId}`]);
      expect(again.letterId).toBe(first.letterId); // Monid answers a repeat with the same run
    });

    it("asks to repeat while the first send is still starting", async () => {
      fakeMonid((r) =>
        r.body?.endpoint === "/letters/send"
          ? { status: 409, body: { code: 409, message: "Idempotency key in use", errorCode: "IDEMPOTENCY_KEY_IN_USE" } }
          : documented(r),
      );
      const { status, json } = await api("/api/tools/letter/send", { ...letter, requestId });
      expect(status).toBe(429);
      expect(ErrorBody.parse(json).error).toMatchObject({ code: "rate_limited", retryAfterSec: 1 });
    });

    it("refuses a request id reused for a different letter", async () => {
      fakeMonid((r) =>
        r.body?.endpoint === "/letters/send"
          ? { status: 422, body: { code: 422, message: "Idempotency key reused", errorCode: "IDEMPOTENCY_KEY_REUSED" } }
          : documented(r),
      );
      const { status, json } = await api("/api/tools/letter/send", { ...letter, html: "<p>Another letter</p>", requestId });
      expect(status).toBe(400);
      expect(ErrorBody.parse(json).error.code).toBe("bad_request");
    });

    it("needs a request id to send, not to preview", async () => {
      const requests = fakeMonid();
      expect((await api("/api/tools/letter/send", letter)).status).toBe(400);
      expect(requests).toHaveLength(0);
      expect((await api("/api/tools/letter/preview", letter)).status).toBe(200);
    });
  });

  it("rejects a bad ZIP code", async () => {
    fakeMonid();
    const { status } = await api("/api/tools/letter/preview", { ...letter, to: { ...letter.to, zip: "1910" } });
    expect(status).toBe(400);
  });
});

describe("email", () => {
  const email = { to: "billing@example.com", subject: "Our agreement", text: "Confirming $55/month for 12 months." };

  it("previews exactly what send sends, from our inbox", async () => {
    fakeMonid();
    const { json } = await api("/api/tools/email/preview", email);
    expect(EmailPreviewResponse.parse(json)).toEqual({ from: "line@agentmail.to", ...email });
  });

  it("sends and returns the message id with a receipt", async () => {
    const requests = fakeMonid();
    const { json } = await api("/api/tools/email/send", { ...email, requestId });
    expect(EmailSendResponse.parse(json)).toMatchObject({ messageId: "<example@agentmail.to>", receipt: { costUsd: 0.001 } });
    expect(runFor(requests, "/send-messages").input.body).toEqual({ inboxId: "line@agentmail.to", to: ["billing@example.com"], subject: email.subject, text: email.text });
    expect(keysFor(requests, "/send-messages")).toEqual([`email:${requestId}`]);
  });
});

describe("HTTP errors", () => {
  it.each([
    [402, "insufficient_funds", { status: 402, body: { code: 402, message: "Insufficient funds", errorCode: "WALLET_INSUFFICIENT_FUNDS" } }],
    [502, "monid_auth", { status: 401, body: { code: 401, message: "Unauthorized", errorCode: "UNAUTHENTICATED" } }],
    [429, "rate_limited", { status: 429, body: { code: 429, errorCode: "RATE_LIMITED" }, headers: { "Retry-After": "20" } }],
  ])("answers %i with %s", async (httpStatus, code, reply) => {
    fakeMonid(() => reply);
    const { status, json } = await api("/api/tools/lookup", { query: "coffee" });
    expect(status).toBe(httpStatus);
    expect(ErrorBody.parse(json).error.code).toBe(code);
  });

  it("answers 400 for a body that is not JSON and 404 for an unknown route", async () => {
    const res = await fetch(`${base}/api/tools/lookup`, { method: "POST", body: "{" });
    expect([res.status, ErrorBody.parse(await res.json()).error.code]).toEqual([400, "bad_request"]);
    expect((await api("/api/tools/nope")).status).toBe(404);
  });
});
