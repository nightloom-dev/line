// Monid client: error mapping, receipts and key handling, against the response shapes in https://monid.ai/openapi.json.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getRun, runTool, ToolsError } from "../src/monid.ts";
import { fakeMonid, fixture, type MonidReply } from "./fake-monid.ts";

const key = "monid_live_test_key_0123456789";
const call = { provider: "serpapi", endpoint: "/google/maps", source: "Google Maps (SerpApi)", input: {}, maxCost: 0.02 };

beforeEach(() => vi.stubEnv("MONID_API_KEY", key));
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

async function failure(reply: MonidReply): Promise<ToolsError> {
  fakeMonid(() => reply);
  const error = await runTool(call).catch((e) => e);
  expect(error).toBeInstanceOf(ToolsError);
  return error;
}

const completed = (providerStatus: number, error?: unknown) => ({
  runId: "01JH7Q2KX9MDF4ZB1N8RW3TCVA",
  provider: "serpapi",
  endpoint: "/google/maps",
  status: "COMPLETED",
  providerResponse: { httpStatus: providerStatus, error },
});

describe("error mapping", () => {
  it.each([
    ["401", { status: 401, body: { code: 401, message: "Unauthorized", errorCode: "UNAUTHENTICATED" } }, "monid_auth"],
    ["403", { status: 403, body: { code: 403, message: "Missing scope runs:create", errorCode: "FORBIDDEN" } }, "monid_auth"],
    ["402 wallet", { status: 402, body: { code: 402, message: "Insufficient funds", errorCode: "WALLET_INSUFFICIENT_FUNDS" } }, "insufficient_funds"],
    ["400 over maxCost", { status: 400, body: { code: 400, message: "Estimate $0.05", errorCode: "MAX_COST_EXCEEDED" } }, "over_budget"],
    ["400 bad input", { status: 400, body: { code: 400, message: "q is required", errorCode: "VALIDATION_FAILED" } }, "provider_error"],
    ["404 unknown endpoint", { status: 404, body: { code: 404, message: "Endpoint not found", errorCode: "NOT_FOUND" } }, "provider_error"],
    ["410 retired", { status: 410, body: { code: 410, message: "Retired", errorCode: "ENDPOINT_RETIRED" } }, "provider_error"],
    ["408 timed out", { status: 408, body: { runId: "01JH7Q2KX9MDF4ZB1N8RW3TCVA", status: "TIMED_OUT" } }, "timeout"],
    ["500", { status: 500, body: { code: 500, message: "Internal", errorCode: "INTERNAL_ERROR" } }, "monid_unavailable"],
    ["FAILED run", { status: 200, body: { runId: "01JH7Q2KX9MDF4ZB1N8RW3TCVA", status: "FAILED" } }, "monid_unavailable"],
    ["provider 404", { status: 404, body: completed(404, { message: "no results" }) }, "not_found"],
    ["provider 429", { status: 429, body: completed(429), headers: { "Retry-After": "0" } }, "rate_limited"],
    ["provider 402 (sent as 502)", { status: 502, body: completed(402, "vendor account out of credit") }, "provider_error"],
    ["provider 500", { status: 500, body: completed(500, { error: "boom" }) }, "provider_error"],
  ] satisfies [string, MonidReply, string][])("maps %s", async (_, reply, code) => {
    expect((await failure(reply)).code).toBe(code);
  });

  it("passes the reason of a BLOCKED run to the user", async () => {
    const error = await failure({ body: { runId: "01JH7Q2KX9MDF4ZB1N8RW3TCVA", status: "BLOCKED", reason: "Daily budget of $5 reached" } });
    expect(error).toMatchObject({ code: "blocked", message: "Daily budget of $5 reached" });
  });

  it("keeps the provider's error text, shortened", async () => {
    const error = await failure({ status: 500, body: completed(500, "x".repeat(1000)) });
    expect(error.message.length).toBeLessThan(400);
  });

  it("does not retry a long Retry-After and reports it", async () => {
    const requests = fakeMonid(() => ({ status: 429, body: { code: 429, errorCode: "RATE_LIMITED" }, headers: { "Retry-After": "30" } }));
    await expect(runTool(call)).rejects.toMatchObject({ code: "rate_limited", retryAfterSec: 30 });
    expect(requests).toHaveLength(1);
  });

  it("does not retry a provider 429: that run already happened", async () => {
    const requests = fakeMonid(() => ({ status: 429, body: completed(429), headers: { "Retry-After": "0" } }));
    await expect(runTool(call)).rejects.toMatchObject({ code: "rate_limited" });
    expect(requests).toHaveLength(1);
  });

  it("retries once after a short Retry-After", async () => {
    const requests = fakeMonid(() =>
      requests.length === 1
        ? { status: 429, body: { code: 429, errorCode: "RATE_LIMITED" }, headers: { "Retry-After": "0" } }
        : { body: fixture("serpapi-google-maps") },
    );
    await expect(runTool(call)).resolves.toMatchObject({ status: "COMPLETED" });
    expect(requests).toHaveLength(2);
  });

  it("maps network failures and our own timeout", async () => {
    vi.stubGlobal("fetch", async () => {
      throw new TypeError("fetch failed");
    });
    await expect(runTool(call)).rejects.toMatchObject({ code: "monid_unavailable" });
    vi.stubGlobal("fetch", async () => {
      throw new DOMException("The operation timed out.", "TimeoutError");
    });
    await expect(runTool(call)).rejects.toMatchObject({ code: "timeout" });
  });
});

describe("receipts", () => {
  it.each([
    ["micro-dollars", { value: 1880, unit: "MICRO_DOLLAR" }, 0.00188],
    ["cents", { value: 7, unit: "CENT" }, 0.07],
    ["dollars", { value: 2, unit: "DOLLAR" }, 2],
  ])("reads billing.reportedCost in %s", async (_, reportedCost, usd) => {
    fakeMonid(() => ({ body: { ...fixture("serpapi-google-maps"), billing: { reportedCost: { currency: "USD", ...reportedCost } } } }));
    const run = await runTool(call);
    expect(run.receipt).toEqual({ source: "Google Maps (SerpApi)", tool: "serpapi /google/maps", costUsd: usd });
  });

  it("reads the cost of a finished run from GET /v1/runs/{id}", async () => {
    fakeMonid(() => ({ body: fixture("agentline-place-calls-done") }));
    const run = await getRun("01JH7Q2KX9MDF4ZB1N8RW3TCVF", "AgentLine call");
    expect(run.receipt).toEqual({ source: "AgentLine call", tool: "agentline /place-calls", costUsd: 0.1 });
  });

  it("marks the listed price of a run in flight as an estimate", async () => {
    fakeMonid(() => ({ status: 202, body: fixture("lob-letters-send-accepted") }));
    const run = await runTool({ ...call, provider: "lob", endpoint: "/letters/send", source: "Letter (Lob)" });
    expect(run).toMatchObject({ status: "RUNNING", receipt: { tool: "lob /letters/send", costUsd: 0.834, estimated: true } });
  });
});

describe("the API key", () => {
  it("is required before any request", async () => {
    vi.stubEnv("MONID_API_KEY", "");
    const requests = fakeMonid();
    await expect(runTool(call)).rejects.toMatchObject({ code: "not_configured" });
    expect(requests).toHaveLength(0);
  });

  it("goes only into the Authorization header, with the documented run body", async () => {
    const requests = fakeMonid();
    await runTool({ ...call, input: { queryParams: { q: "coffee" } } });
    expect(requests[0]).toMatchObject({ method: "POST", path: "/v1/run" });
    expect(requests[0]!.headers.get("authorization")).toBe(`Bearer ${key}`);
    expect(requests[0]!.body).toEqual({ provider: "serpapi", endpoint: "/google/maps", input: { queryParams: { q: "coffee" } }, maxCost: 0.02 });
  });

  it("is scrubbed from error messages that echo it", async () => {
    const error = await failure({ status: 400, body: { code: 400, message: `bad header Bearer ${key}`, errorCode: "BAD_REQUEST" } });
    expect(error.message).not.toContain(key);
    expect(error.message).toContain("[redacted]");
  });
});
