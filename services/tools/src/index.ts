// Process 2: the tools HTTP API (packages/tools-api) over Monid. Start with `npm start` in this folder;
// the npm script loads the repo root .env, where MONID_API_KEY lives.
import { createServer, type IncomingMessage, type Server } from "node:http";
import {
  EmailRequest,
  EmailSendRequest,
  LetterRequest,
  LetterSendRequest,
  LookupRequest,
  MissionRequest,
  ScoutPollRequest,
  ScoutRequest,
  ScoutStopRequest,
  SmsPollRequest,
  SmsSendRequest,
  type ErrorCode,
} from "@line/tools-api";
import { previewEmail, sendEmail } from "./email.ts";
import { previewLetter, sendLetter } from "./letter.ts";
import { mission } from "./leverage.ts";
import { lookup } from "./lookup.ts";
import { toApiError, ToolsError } from "./monid.ts";
import { pollScout, startScout, stopScout } from "./scout.ts";
import { pollSms, sendSms } from "./sms.ts";

const maxBodyBytes = 200_000;

type Schema<T> = { safeParse(data: unknown): { success: true; data: T } | { success: false; error: { issues: Issue[] } } };
type Issue = { path: PropertyKey[]; message: string };

const route =
  <T>(schema: Schema<T>, handle: (request: T) => Promise<unknown>) =>
  async (input: unknown) => {
    const parsed = schema.safeParse(input);
    if (!parsed.success)
      throw new ToolsError("bad_request", parsed.error.issues.map((i) => `${i.path.join(".") || "body"}: ${i.message}`).join("; "));
    return handle(parsed.data);
  };

// POST routes read the JSON body; GET routes read the query string.
const routes: Record<string, (input: unknown) => Promise<unknown>> = {
  "POST /api/tools/lookup": route(LookupRequest, lookup),
  "POST /api/tools/mission": route(MissionRequest, mission),
  "POST /api/tools/scout": route(ScoutRequest, startScout),
  "GET /api/tools/scout": route(ScoutPollRequest, pollScout),
  "POST /api/tools/scout/stop": route(ScoutStopRequest, stopScout),
  "POST /api/tools/sms": route(SmsSendRequest, sendSms),
  "GET /api/tools/sms": route(SmsPollRequest, pollSms),
  "POST /api/tools/letter/preview": route(LetterRequest, previewLetter),
  "POST /api/tools/letter/send": route(LetterSendRequest, sendLetter),
  "POST /api/tools/email/preview": route(EmailRequest, previewEmail),
  "POST /api/tools/email/send": route(EmailSendRequest, sendEmail),
};

const httpStatus: Record<ErrorCode, number> = {
  bad_request: 400,
  not_found: 404,
  not_configured: 503,
  monid_auth: 502,
  over_budget: 402,
  insufficient_funds: 402,
  blocked: 402,
  rate_limited: 429,
  timeout: 504,
  provider_error: 502,
  monid_unavailable: 502,
  internal: 500,
};

export function createToolsServer(): Server {
  return createServer(async (req, res) => {
    let status = 200;
    let payload: unknown;
    try {
      const url = new URL(req.url ?? "/", "http://tools");
      const handle = routes[`${req.method} ${url.pathname}`];
      if (!handle) throw new ToolsError("not_found", `No route ${req.method} ${url.pathname}`);
      payload = await handle(req.method === "GET" ? query(url) : await readJson(req));
    } catch (error) {
      const apiError = toApiError(error);
      if (!(error instanceof ToolsError)) console.error("tools: unexpected error", error);
      status = httpStatus[apiError.code];
      payload = { error: apiError };
    }
    res.writeHead(status, { "Content-Type": "application/json", "Cache-Control": "no-store" });
    res.end(JSON.stringify(payload));
  });
}

/** `?calls=a,b` → `{ calls: ["a", "b"] }`; other parameters stay strings. */
function query(url: URL): Record<string, unknown> {
  const params: Record<string, unknown> = Object.fromEntries(url.searchParams);
  if (typeof params.calls === "string") params.calls = params.calls.split(",");
  return params;
}

async function readJson(req: IncomingMessage): Promise<unknown> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > maxBodyBytes) throw new ToolsError("bad_request", "Body is too large");
  }
  try {
    return raw ? JSON.parse(raw) : {};
  } catch {
    throw new ToolsError("bad_request", "Body is not JSON");
  }
}

if (import.meta.main) {
  const port = Number(process.env.TOOLS_PORT || 5302);
  createToolsServer().listen(port, "127.0.0.1", () => console.log(`tools: http://127.0.0.1:${port}/api/tools`));
}
