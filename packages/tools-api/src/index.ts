// HTTP API between apps/web and services/tools: request and response schemas with their types.
// Every response that carries external data has a receipt: where the data came from and what it cost.
import { z } from "zod";

const text = (max: number) => z.string().trim().min(1).max(max);

/** US or Canadian number in E.164 (AgentLine calls and texts only these). */
export const Phone = z.string().regex(/^\+1\d{10}$/, "use a US or Canadian number in E.164, e.g. +12125551234");
export const UsState = z.string().regex(/^[A-Z]{2}$/, "use a two-letter state code, e.g. TX");
/** Monid run id (ULID); identifies a scout call or a mailed letter. */
export const RunId = z.string().regex(/^[0-9A-HJKMNP-TV-Z]{26}$/, "not a run id");

export const Receipt = z.object({
  /** Human-readable source, e.g. "Google Maps (SerpApi)". */
  source: z.string(),
  /** Monid provider and endpoint, e.g. "serpapi /google/maps". */
  tool: z.string(),
  costUsd: z.number().nonnegative(),
  /** True while the cost is the listed price of a run still in flight, not the final charge. */
  estimated: z.boolean().optional(),
});
export type Receipt = z.infer<typeof Receipt>;

export const ErrorCode = z.enum([
  "bad_request", // the request to this API is invalid
  "not_found", // no such route, or the provider found nothing
  "not_configured", // MONID_API_KEY, an AgentLine number or an AgentMail inbox is missing
  "monid_auth", // Monid rejected the key or its scopes
  "over_budget", // the run's estimate is above our per-call cap
  "insufficient_funds", // the Monid wallet is too low
  "blocked", // a Monid workspace budget or run cap refused the run
  "rate_limited",
  "timeout",
  "provider_error", // the provider behind Monid failed or refused the input
  "monid_unavailable",
  "internal", // a bug in the tools service
]);
export type ErrorCode = z.infer<typeof ErrorCode>;

export const ApiError = z.object({
  code: ErrorCode,
  message: z.string(),
  retryAfterSec: z.number().optional(),
});
export type ApiError = z.infer<typeof ApiError>;
/** Body of every non-2xx response. */
export const ErrorBody = z.object({ error: ApiError });
export type ErrorBody = z.infer<typeof ErrorBody>;

// POST /api/tools/lookup
export const LookupRequest = z.object({ query: text(200), near: text(200).optional() });
export type LookupRequest = z.infer<typeof LookupRequest>;
export const Business = z.object({
  name: z.string(),
  address: z.string().optional(),
  phone: Phone.optional(),
  rating: z.number().optional(),
  reviews: z.number().optional(),
  website: z.string().optional(),
  category: z.string().optional(),
  placeId: z.string().optional(),
});
export type Business = z.infer<typeof Business>;
export const LookupResponse = z.object({ businesses: z.array(Business), receipt: Receipt });
export type LookupResponse = z.infer<typeof LookupResponse>;

// POST /api/tools/mission — leverage for the Mission screen (SPEC §2.1)
export const MissionRequest = z.object({
  business: text(200),
  address: text(300),
  goal: text(500),
  /** Narrows the rules to this state (plus federal); read from the address when absent. */
  state: UsState.optional(),
});
export type MissionRequest = z.infer<typeof MissionRequest>;
export const Offer = z.object({ title: z.string(), url: z.string(), snippet: z.string(), publishedAt: z.string().optional() });
export type Offer = z.infer<typeof Offer>;
export const Report = z.object({
  title: z.string(),
  url: z.string(),
  subreddit: z.string(),
  text: z.string(),
  postedAt: z.string().optional(),
  score: z.number().optional(),
});
export type Report = z.infer<typeof Report>;
export const Rule = z.object({ citation: z.string(), title: z.string(), quote: z.string(), url: z.string().optional() });
export type Rule = z.infer<typeof Rule>;
const section = <T extends z.ZodType>(item: T) =>
  z.discriminatedUnion("ok", [
    z.object({ ok: z.literal(true), items: z.array(item), receipt: Receipt }),
    z.object({ ok: z.literal(false), error: ApiError }),
  ]);
/** Each section succeeds or fails on its own, so one failed source does not hide the others. */
export const MissionResponse = z.object({ offers: section(Offer), reports: section(Report), rules: section(Rule) });
export type MissionResponse = z.infer<typeof MissionResponse>;

// POST /api/tools/scout starts the calls; GET /api/tools/scout?calls=<callId>,<callId> polls them;
// POST /api/tools/scout/stop hangs one up.
export const ScoutRequest = z.object({
  /** New for each attempt, the same when repeating one: a repeat then gets the same calls, not new ones. */
  requestId: z.uuid(),
  question: text(500),
  /** Name in the opening line: "calling on behalf of <name>" (SPEC §6). */
  onBehalfOf: text(80),
  /**
   * Place ids from a lookup this service answered. It dials the number that lookup listed for the place,
   * never a number from the request (SPEC §6: business lines only).
   */
  targets: z
    .array(z.object({ placeId: text(200) }))
    .min(1)
    .max(5)
    .refine((targets) => new Set(targets.map((t) => t.placeId)).size === targets.length, "each business only once"),
});
export type ScoutRequest = z.infer<typeof ScoutRequest>;
export const ScoutPollRequest = z.object({ calls: z.array(RunId).min(1).max(5) });
export type ScoutPollRequest = z.infer<typeof ScoutPollRequest>;
export const ScoutStopRequest = z.object({ callId: RunId });
export type ScoutStopRequest = z.infer<typeof ScoutStopRequest>;
/** `stopping: false` when the call had already ended. Either way, poll to see how it ended. */
export const ScoutStopResponse = z.object({ callId: RunId, stopping: z.boolean() });
export type ScoutStopResponse = z.infer<typeof ScoutStopResponse>;
export const Turn = z.object({ speaker: z.enum(["agent", "line", "unknown"]), text: z.string() });
export type Turn = z.infer<typeof Turn>;
export const ScoutCall = z.object({
  /** Absent when the call could not be started. */
  callId: RunId.optional(),
  status: z.enum(["dialing", "live", "done", "failed"]),
  /** The provider's own call result when done, e.g. "completed" or "no-answer"; "stopped" after a stop. */
  outcome: z.string().optional(),
  error: ApiError.optional(),
  transcript: z.array(Turn),
  receipt: Receipt.optional(),
});
export type ScoutCall = z.infer<typeof ScoutCall>;
/** Calls in the order of the request's targets (or of the polled ids). */
export const ScoutResponse = z.object({ calls: z.array(ScoutCall) });
export type ScoutResponse = z.infer<typeof ScoutResponse>;

// POST /api/tools/sms sends; GET /api/tools/sms?with=<phone> polls the conversation with that number.
/**
 * A billed send carries a request id: new for each send, the same when repeating one that got no answer.
 * The repeat then gets the first send back instead of sending (and paying) again.
 */
const SendId = z.uuid();
export const SmsSendRequest = z.object({ requestId: SendId, to: Phone, text: text(1600) });
export type SmsSendRequest = z.infer<typeof SmsSendRequest>;
export const SmsPollRequest = z.object({ with: Phone });
export type SmsPollRequest = z.infer<typeof SmsPollRequest>;
export const SmsMessage = z.object({
  id: z.string(),
  direction: z.enum(["in", "out"]),
  text: z.string(),
  at: z.string().optional(),
  status: z.string().optional(),
});
export type SmsMessage = z.infer<typeof SmsMessage>;
export const SmsSendResponse = z.object({ message: SmsMessage, receipt: Receipt });
export type SmsSendResponse = z.infer<typeof SmsSendResponse>;
/** Oldest first. */
export const SmsPollResponse = z.object({ messages: z.array(SmsMessage), receipt: Receipt });
export type SmsPollResponse = z.infer<typeof SmsPollResponse>;

// POST /api/tools/letter/preview takes the letter; POST /api/tools/letter/send the same letter and a request id.
export const Address = z.object({
  name: text(40),
  line1: text(64),
  line2: text(64).optional(),
  city: text(200),
  state: UsState,
  zip: z.string().regex(/^\d{5}(-\d{4})?$/, "use a US ZIP code"),
});
export type Address = z.infer<typeof Address>;
/** Lob takes the letter as an HTML string of at most 10,000 characters. */
const LetterHtml = z.string().trim().min(1).max(10_000, "Lob takes at most 10,000 characters of letter HTML");
export const LetterRequest = z.object({ to: Address, from: Address, html: LetterHtml });
export type LetterRequest = z.infer<typeof LetterRequest>;
export const LetterSendRequest = LetterRequest.extend({ requestId: SendId });
export type LetterSendRequest = z.infer<typeof LetterSendRequest>;
export const LetterPreviewResponse = z.object({
  proofUrl: z.string(),
  pages: z.number().optional(),
  sheets: z.number().optional(),
  receipt: Receipt,
});
export type LetterPreviewResponse = z.infer<typeof LetterPreviewResponse>;
/** "scheduled": accepted, cancellable until it prints (Lob gives 4 hours); "mailed": already final. */
export const LetterSendResponse = z.object({
  letterId: RunId,
  status: z.enum(["scheduled", "mailed"]),
  receipt: Receipt,
});
export type LetterSendResponse = z.infer<typeof LetterSendResponse>;

// POST /api/tools/email/preview takes the email; POST /api/tools/email/send the same email and a request id.
export const EmailRequest = z.object({ to: z.email(), subject: text(200), text: text(20_000) });
export type EmailRequest = z.infer<typeof EmailRequest>;
export const EmailSendRequest = EmailRequest.extend({ requestId: SendId });
export type EmailSendRequest = z.infer<typeof EmailSendRequest>;
/** Exactly what send would send; no external data, so no receipt. */
export const EmailPreviewResponse = z.object({ from: z.string(), to: z.string(), subject: z.string(), text: z.string() });
export type EmailPreviewResponse = z.infer<typeof EmailPreviewResponse>;
export const EmailSendResponse = z.object({ messageId: z.string(), receipt: Receipt });
export type EmailSendResponse = z.infer<typeof EmailSendResponse>;
