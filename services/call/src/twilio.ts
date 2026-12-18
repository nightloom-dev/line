// Twilio over plain HTTP: place a call (REST), check X-Twilio-Signature, write the ConversationRelay TwiML.
import { createHmac, timingSafeEqual } from "node:crypto";

export type TwilioEnv = {
  accountSid: string;
  authToken: string;
  from: string;
  /** https://<host> Twilio reaches this service at, without a trailing slash. */
  publicUrl: string;
  /** REST base; tests point it at a fake. */
  api: string;
  /** CALL_TO: dial this number instead of the mission phone (sample missions use fictional numbers). */
  callTo?: string;
  /** CALL_RECORD=1: record both sides of the call, one channel each. */
  record: boolean;
};

/** The Twilio settings from the environment, or the names of the missing ones. */
export function twilioEnv(env: NodeJS.ProcessEnv): TwilioEnv | { missing: string[] } {
  const names = ["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "PUBLIC_URL"] as const;
  const missing = names.filter((n) => !env[n]);
  if (missing.length) return { missing };
  return {
    accountSid: env.TWILIO_ACCOUNT_SID!,
    authToken: env.TWILIO_AUTH_TOKEN!,
    from: env.TWILIO_FROM_NUMBER!,
    publicUrl: env.PUBLIC_URL!.replace(/\/+$/, ""),
    api: (env.TWILIO_API_URL ?? "https://api.twilio.com").replace(/\/+$/, ""),
    callTo: env.CALL_TO || undefined,
    record: env.CALL_RECORD === "1",
  };
}

/**
 * One outbound call; resolves to its Call SID. Twilio then fetches `/twiml/:id` and reports the end to
 * `/status/:id`.
 */
export async function placeCall(t: TwilioEnv, id: string, to: string): Promise<string> {
  if (t.callTo) console.log("call: CALL_TO is set, dialing it instead of the mission phone");
  const body = new URLSearchParams({
    To: t.callTo ?? to,
    From: t.from,
    Url: `${t.publicUrl}/twiml/${id}`,
    StatusCallback: `${t.publicUrl}/status/${id}`,
    TimeLimit: "1200", // 20 minutes at most, whatever happens to this service
    // Untrimmed, so the recording starts when the call does and lines up with what the screen showed.
    ...(t.record && { Record: "true", RecordingChannels: "dual", Trim: "do-not-trim" }),
  });
  const { sid } = (await calls(t, "Calls.json", body)) as { sid: string };
  console.log(`call: placed ${sid}${t.record ? ", recording" : ""}`);
  return sid;
}

/** Hangs up a call that never reached the relay: cancelled while it rings, ended once answered. */
export async function hangUp(t: TwilioEnv, sid: string): Promise<void> {
  await calls(t, `Calls/${sid}.json`, new URLSearchParams({ Status: "completed" }));
}

async function calls(t: TwilioEnv, path: string, body: URLSearchParams): Promise<unknown> {
  const res = await fetch(`${t.api}/2010-04-01/Accounts/${t.accountSid}/${path}`, {
    method: "POST",
    headers: { Authorization: `Basic ${btoa(`${t.accountSid}:${t.authToken}`)}` },
    body,
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json().catch(() => ({}))) as { message?: string; code?: number };
  if (!res.ok) {
    // Twilio's message can name the number or the account: it stays in this log, the web gets the code.
    console.error(`call: Twilio answered ${res.status}: ${json.message ?? "no message"}`);
    throw new Error(`Twilio answered ${res.status}${json.code ? ` (code ${json.code})` : ""}`);
  }
  return json;
}

/** Twilio's request signature: HMAC-SHA1 of the URL plus each POST field name and value, sorted by name. */
export function signature(authToken: string, url: string, params: URLSearchParams): string {
  const fields = [...params].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return createHmac("sha1", authToken)
    .update(url + fields.map(([k, v]) => k + v).join(""))
    .digest("base64");
}

export function validSignature(authToken: string, url: string, params: URLSearchParams, header: string | undefined): boolean {
  if (!header) return false;
  const expected = Buffer.from(signature(authToken, url, params));
  const got = Buffer.from(header);
  return expected.length === got.length && timingSafeEqual(expected, got);
}

/** For a call that ended before it was answered. */
export const hangupTwiml = `<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>`;

const xml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

/** Hands the answered call to ConversationRelay: Twilio does STT, TTS, turns and barge-in, we get text. */
export function relayTwiml(t: TwilioEnv, id: string, greeting: string): string {
  const url = `wss://${new URL(t.publicUrl).host}/relay/${id}`;
  return (
    `<?xml version="1.0" encoding="UTF-8"?><Response><Connect>` +
    // The greeting is the AI and recording disclosure (SPEC §6): the other side cannot talk it away.
    `<ConversationRelay url="${xml(url)}" welcomeGreeting="${xml(greeting)}" welcomeGreetingInterruptible="none" ` +
    // Since May 2025 Twilio reports nothing said over Line unless asked to; amounts like "$55" are read out
    // as words only with text normalization on (the default voice is ElevenLabs).
    `dtmfDetection="true" partialPrompts="true" reportInputDuringAgentSpeech="any" elevenlabsTextNormalization="on"/>` +
    `</Connect></Response>`
  );
}
