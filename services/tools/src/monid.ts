// Monid REST client: POST /v1/run, GET /v1/runs/{runId}, POST /v1/runs/{runId}/stop (https://monid.ai/openapi.json).
// The key comes from MONID_API_KEY and goes only into the Authorization header: never logged, never in errors.
import type { ApiError, ErrorCode, Receipt } from "@line/tools-api";

const baseUrl = "https://api.monid.ai";
const runTimeoutMs = 60_000; // synchronous runs; Monid answers 408 itself when a run outlives its own budget
const readTimeoutMs = 15_000;
const maxRetryWaitSec = 5; // a Monid 429 ran and held nothing, so one short wait and retry is safe

export class ToolsError extends Error {
  code: ErrorCode;
  retryAfterSec?: number;
  constructor(code: ErrorCode, message: string, retryAfterSec?: number) {
    super(scrub(message));
    this.code = code;
    this.retryAfterSec = retryAfterSec;
  }
}

/** Any thrown value as an API error; unknown errors are not echoed. */
export function toApiError(error: unknown): ApiError {
  if (error instanceof ToolsError) {
    return error.retryAfterSec === undefined
      ? { code: error.code, message: error.message }
      : { code: error.code, message: error.message, retryAfterSec: error.retryAfterSec };
  }
  return { code: "internal", message: "Unexpected error in the tools service" };
}

export type ToolCall = {
  provider: string;
  endpoint: string;
  /** Receipt label, e.g. "Google Maps (SerpApi)". */
  source: string;
  input: { body?: object; queryParams?: object; pathParams?: object };
  /** USD cap on the run's estimate; 0 allows only free runs. */
  maxCost: number;
  /** Monid's `idempotency-key`: a repeat with the same key gets the same run instead of a new one and a new charge. */
  idempotencyKey?: string;
};

export type Run = {
  runId: string;
  /** READY, RUNNING, STOPPING, COMPLETED or STOPPED; failures are thrown as ToolsError. */
  status: string;
  output: unknown;
  receipt: Receipt;
};

export async function runTool(call: ToolCall): Promise<Run> {
  const init: Init = {
    method: "POST",
    body: JSON.stringify({ provider: call.provider, endpoint: call.endpoint, input: call.input, maxCost: call.maxCost }),
    headers: call.idempotencyKey ? { "idempotency-key": call.idempotencyKey } : {},
  };
  return toRun(await request("/v1/run", init, runTimeoutMs), call.source, call.maxCost);
}

/** Polls an asynchronous run (a call, a letter); `source` labels the receipt. */
export async function getRun(runId: string, source: string): Promise<Run> {
  return toRun(await request(`/v1/runs/${encodeURIComponent(runId)}`, { method: "GET" }, readTimeoutMs), source);
}

/**
 * Asks Monid to stop a run still in flight (a call hangs up). Stopping happens in the background: poll the run
 * to see it end. False when the run had already ended (Monid's 409).
 */
export async function stopRun(runId: string, source: string): Promise<boolean> {
  const res = await request(`/v1/runs/${encodeURIComponent(runId)}/stop`, { method: "POST" }, readTimeoutMs);
  if (res.status === 409) return false;
  if (res.status === 404) throw new ToolsError("not_found", `No such ${source}`);
  toRun(res, source); // every other failure, mapped as for runs
  return true;
}

/**
 * The items of a list output: a bare array (agentline /list-numbers) or the first array in an object
 * (agentmail /list-inboxes answers `{ count, inboxes: [...] }`).
 * ponytail: the /list-messages output shape is still a guess; the first array covers `{ items }` and `{ messages }`.
 */
export function listOf(output: unknown): Record<string, unknown>[] {
  const items = Array.isArray(output) ? output : output && typeof output === "object" ? Object.values(output).find(Array.isArray) : undefined;
  return Array.isArray(items) ? items.filter((item) => item && typeof item === "object") : [];
}

/**
 * Id of the first resource a free list endpoint returns: our AgentLine number, our AgentMail inbox.
 * ponytail: looked up on every request (free, one round trip); cache it if that latency shows up.
 */
export async function ownResource(provider: string, endpoint: string, field: string, missing: string): Promise<string> {
  const run = await runTool({ provider, endpoint, source: provider, maxCost: 0, input: {} });
  const id = listOf(run.output)[0]?.[field];
  if (typeof id !== "string") throw new ToolsError("not_configured", missing);
  return id;
}

type Response = { status: number; headers: Headers; body: any };

type Init = { method: string; body?: string; headers?: Record<string, string> };

async function request(path: string, init: Init, timeoutMs: number): Promise<Response> {
  const key = process.env.MONID_API_KEY;
  if (!key) throw new ToolsError("not_configured", "MONID_API_KEY is not set in the root .env");
  for (let attempt = 0; ; attempt++) {
    let res: globalThis.Response;
    let body: any;
    try {
      res = await fetch(baseUrl + path, {
        ...init,
        headers: { Authorization: `Bearer ${key}`, ...(init.body && { "Content-Type": "application/json" }), ...init.headers },
        signal: AbortSignal.timeout(timeoutMs),
      });
      body = await res.json().catch(() => null);
    } catch (error) {
      if ((error as Error).name === "TimeoutError") throw new ToolsError("timeout", "Monid did not answer in time");
      throw new ToolsError("monid_unavailable", "Could not reach Monid");
    }
    const retryAfter = Number(res.headers.get("retry-after") ?? NaN);
    const refused = res.status === 429 && !body?.runId; // a provider 429 is a finished run, not Monid's refusal
    if (refused && attempt === 0 && retryAfter >= 0 && retryAfter <= maxRetryWaitSec) {
      await new Promise((resolve) => setTimeout(resolve, retryAfter * 1000));
      continue;
    }
    return { status: res.status, headers: res.headers, body };
  }
}

function toRun({ status, headers, body }: Response, source: string, maxCost?: number): Run {
  const tool = body?.provider && body?.endpoint ? `${body.provider} ${body.endpoint}` : source;
  const message = typeof body?.message === "string" ? body.message : "";
  const retryAfter = Number(headers.get("retry-after") ?? NaN);
  const retryAfterSec = Number.isFinite(retryAfter) ? retryAfter : undefined;

  if (status === 429) throw new ToolsError("rate_limited", "Monid rate limit reached, try again shortly", retryAfterSec);
  if (status === 401 || status === 403) throw new ToolsError("monid_auth", "Monid rejected the API key or its scopes");
  if (status === 402) throw new ToolsError("insufficient_funds", "The Monid wallet balance is too low for this run");
  if (body?.errorCode === "MAX_COST_EXCEEDED")
    throw new ToolsError("over_budget", `${source} would cost more than the $${maxCost} cap for one call`);
  if (status === 408 || body?.status === "TIMED_OUT") throw new ToolsError("timeout", `${source} took too long`);
  if (body?.status === "BLOCKED")
    throw new ToolsError("blocked", body.reason ?? "A Monid workspace budget or run cap blocked this run");
  if (body?.status === "FAILED") throw new ToolsError("monid_unavailable", `Monid failed to run ${source}`);
  if (body?.errorCode === "IDEMPOTENCY_KEY_IN_USE")
    throw new ToolsError("rate_limited", "The same request is still being started, repeat it in a moment", 1);
  if (body?.errorCode === "IDEMPOTENCY_KEY_REUSED")
    throw new ToolsError("bad_request", "This request id was already used for a different request: send a new one");

  // A provider error comes back as a COMPLETED run with the provider's status (a provider 402 arrives as 502).
  const providerStatus = body?.providerResponse?.httpStatus;
  if (body?.status === "COMPLETED" && providerStatus >= 400) {
    if (providerStatus === 404) throw new ToolsError("not_found", `${source} found nothing for this request`);
    if (providerStatus === 429) throw new ToolsError("rate_limited", `${source} is rate limited, try again shortly`);
    throw new ToolsError("provider_error", `${source} failed (${providerStatus}): ${providerMessage(body.providerResponse.error)}`);
  }
  if (status === 404 || status === 410) throw new ToolsError("provider_error", `${tool} is not available on Monid`);
  if (status >= 400 && status < 500) throw new ToolsError("provider_error", `Monid refused the input for ${tool}: ${message}`);
  if (status >= 500 || typeof body?.runId !== "string")
    throw new ToolsError("monid_unavailable", `Monid answered ${status} without a run`);

  return { runId: body.runId, status: body.status, output: body.output ?? null, receipt: { source, tool, ...cost(body) } };
}

const usdPerUnit: Record<string, number> = { MICRO_DOLLAR: 1e-6, CENT: 0.01, DOLLAR: 1 };

/**
 * A finished run reports its charge in `billing.reportedCost` (POST /v1/run) or `cost` (GET /v1/runs/{id}).
 * A run still in flight only has its listed `price`, so that receipt is marked estimated.
 */
function cost(body: any): { costUsd: number; estimated?: true } {
  const reported = body.billing?.reportedCost;
  if (typeof reported?.value === "number" && reported.unit in usdPerUnit)
    return { costUsd: round(reported.value * usdPerUnit[reported.unit]!) };
  if (typeof body.cost?.value === "number") return { costUsd: round(body.cost.value) };
  const listed = body.price?.amount?.value;
  return { costUsd: typeof listed === "number" ? round(listed) : 0, estimated: true };
}

const round = (usd: number) => Math.round(usd * 1e6) / 1e6;

function providerMessage(error: unknown): string {
  const text = typeof error === "string" ? error : JSON.stringify(error ?? "no details");
  return text.slice(0, 300);
}

/** Last line of defence: the key never leaves the process, even if an upstream message echoes it. */
function scrub(message: string): string {
  const key = process.env.MONID_API_KEY;
  return key ? message.replaceAll(key, "[redacted]") : message;
}
