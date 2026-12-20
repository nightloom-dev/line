// Client for the tools API (packages/tools-api) at /api/tools. Responses are checked against the same schemas.
import {
  EmailPreviewResponse,
  EmailSendResponse,
  ErrorBody,
  LetterPreviewResponse,
  LetterSendResponse,
  LookupResponse,
  ScoutResponse,
  ScoutStopResponse,
  SmsPollResponse,
  SmsSendResponse,
  type ApiError,
  type EmailRequest,
  type EmailSendRequest,
  type LetterRequest,
  type LetterSendRequest,
  type LookupRequest,
  type ScoutRequest,
  type SmsSendRequest,
} from "@line/tools-api";

/** The tools service answered with an error. */
export class ToolsError extends Error {
  constructor(readonly error: ApiError) {
    super(error.message);
  }
}

/** Nothing answered for the tools service, or something else did (a dev proxy's empty 502). */
export class Unreachable extends Error {}

/** The tools API as the screens use it; `demo` is the stand-in with made-up data (./demo.ts). */
export type Tools = {
  /** True when nothing is real: made-up businesses, no call placed. */
  demo: boolean;
  lookup(request: LookupRequest): Promise<LookupResponse>;
  startScout(request: ScoutRequest): Promise<ScoutResponse>;
  pollScout(callIds: string[]): Promise<ScoutResponse>;
  stopScout(callId: string): Promise<ScoutStopResponse>;
  /** The text conversation with one number, oldest first. */
  pollSms(phone: string): Promise<SmsPollResponse>;
  sendSms(request: SmsSendRequest): Promise<SmsSendResponse>;
  previewLetter(request: LetterRequest): Promise<LetterPreviewResponse>;
  sendLetter(request: LetterSendRequest): Promise<LetterSendResponse>;
  previewEmail(request: EmailRequest): Promise<EmailPreviewResponse>;
  sendEmail(request: EmailSendRequest): Promise<EmailSendResponse>;
};

/** A failed request in words for the screen. */
export const messageOf = (error: unknown) =>
  error instanceof ToolsError || error instanceof Unreachable ? error.message : "Something went wrong, try again";

/**
 * Whether a failed billed request (scout calls, texts, letters, emails) must be repeated with the same request
 * id: nothing answered, so it may have gone through, or the service says the same request is still starting.
 * After any other answer the next attempt is a new request with a new id.
 */
export const sameRequestOnRetry = (error: unknown) =>
  error instanceof Unreachable || (error instanceof ToolsError && error.error.code === "rate_limited");

/**
 * `use(tools)`; when nothing answers and a stand-in is given (development only), switches to it through
 * `onDemo` and runs `use` there instead.
 */
export async function orDemo<T>(
  tools: Tools,
  demo: (() => Promise<Tools>) | undefined,
  onDemo: (standIn: Tools) => void,
  use: (tools: Tools) => Promise<T>,
): Promise<T> {
  try {
    return await use(tools);
  } catch (error) {
    if (!(error instanceof Unreachable) || !demo || tools.demo) throw error;
    const standIn = await demo();
    onDemo(standIn);
    return use(standIn);
  }
}

async function call<T>(schema: { parse(data: unknown): T }, path: string, body?: unknown): Promise<T> {
  // The public site never reaches the tools service: visitors get the demo data, never a real text, letter,
  // email or paid lookup.
  if (import.meta.env.VITE_PUBLIC === "1") throw new Unreachable("The tools run on demo data on this site");
  let res: Response;
  try {
    res = await fetch(`/api/tools${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) });
  } catch {
    throw new Unreachable("The tools service is not reachable");
  }
  // The service always answers JSON, errors included; anything else came from something in between.
  const json = res.headers.get("content-type")?.includes("application/json") ? await res.json().catch(() => undefined) : undefined;
  if (json === undefined) throw new Unreachable(`The tools service is not reachable (HTTP ${res.status})`);
  if (!res.ok) {
    const error = ErrorBody.safeParse(json);
    throw new ToolsError(error.success ? error.data.error : { code: "internal", message: `The tools service answered ${res.status}` });
  }
  return schema.parse(json);
}

export const httpTools: Tools = {
  demo: false,
  lookup: (request) => call(LookupResponse, "/lookup", request),
  startScout: (request) => call(ScoutResponse, "/scout", request),
  pollScout: (callIds) => call(ScoutResponse, `/scout?calls=${callIds.map(encodeURIComponent).join(",")}`),
  stopScout: (callId) => call(ScoutStopResponse, "/scout/stop", { callId }),
  pollSms: (phone) => call(SmsPollResponse, `/sms?with=${encodeURIComponent(phone)}`),
  sendSms: (request) => call(SmsSendResponse, "/sms", request),
  previewLetter: (request) => call(LetterPreviewResponse, "/letter/preview", request),
  sendLetter: (request) => call(LetterSendResponse, "/letter/send", request),
  previewEmail: (request) => call(EmailPreviewResponse, "/email/preview", request),
  sendEmail: (request) => call(EmailSendResponse, "/email/send", request),
};
