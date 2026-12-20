// Twilio over plain HTTP: place a call (REST), check X-Twilio-Signature, write the ConversationRelay TwiML.
// LINE_PHONE=signalwire uses the same code: SignalWire's LaML (cXML) API is Twilio's, signatures included; only
// the markup differs, a media <Stream> that signalwire.ts turns into ConversationRelay messages.
import { createHmac, timingSafeEqual } from "node:crypto";

export type TwilioEnv = {
  provider: "Twilio" | "SignalWire";
  /** SignalWire: the Project ID. */
  accountSid: string;
  /** SignalWire: an API token. */
  authToken: string;
  /** What webhook requests are signed with: Twilio's auth token, SignalWire's Signing Key. */
  signingKey: string;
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

/** The Twilio (or SignalWire) settings from the environment, or the names of the missing ones. */
export function twilioEnv(env: NodeJS.ProcessEnv): TwilioEnv | { missing: string[] } {
  const sw = env.LINE_PHONE === "signalwire";
  const names = sw
    ? // ElevenLabs hears and speaks the call: SignalWire only carries the audio.
      (["SIGNALWIRE_SPACE_URL", "SIGNALWIRE_PROJECT_ID", "SIGNALWIRE_API_TOKEN", "SIGNALWIRE_SIGNING_KEY", "SIGNALWIRE_FROM_NUMBER", "PUBLIC_URL", "ELEVENLABS_API_KEY"] as const)
    : (["TWILIO_ACCOUNT_SID", "TWILIO_AUTH_TOKEN", "TWILIO_FROM_NUMBER", "PUBLIC_URL"] as const);
  const missing = names.filter((n) => !env[n]);
  if (missing.length) return { missing };
  const common = { publicUrl: env.PUBLIC_URL!.replace(/\/+$/, ""), callTo: (!env.PUBLIC_ORIGIN && env.CALL_TO) || undefined, record: env.CALL_RECORD === "1" };
  if (sw) {
    const space = env.SIGNALWIRE_SPACE_URL!.replace(/\/+$/, ""); // example.signalwire.com, with or without https://
    return {
      ...common,
      provider: "SignalWire",
      accountSid: env.SIGNALWIRE_PROJECT_ID!,
      authToken: env.SIGNALWIRE_API_TOKEN!,
      signingKey: env.SIGNALWIRE_SIGNING_KEY!,
      from: env.SIGNALWIRE_FROM_NUMBER!,
      api: `${/^https?:\/\//.test(space) ? space : `https://${space}`}/api/laml`,
    };
  }
  return {
    ...common,
    provider: "Twilio",
    accountSid: env.TWILIO_ACCOUNT_SID!,
    authToken: env.TWILIO_AUTH_TOKEN!,
    signingKey: env.TWILIO_AUTH_TOKEN!,
    from: env.TWILIO_FROM_NUMBER!,
    api: (env.TWILIO_API_URL ?? "https://api.twilio.com").replace(/\/+$/, ""),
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
    // 20 minutes at most, whatever happens to this service. SignalWire has no TimeLimit; there the markup ends
    // in <Hangup/>, so a call whose stream dropped hangs up.
    ...(t.provider === "Twilio" && { TimeLimit: "1200" }),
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
    console.error(`call: ${t.provider} answered ${res.status}: ${json.message ?? "no message"}`);
    throw new Error(`${t.provider} answered ${res.status}${json.code ? ` (code ${json.code})` : ""}`);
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

/** The URL as given or with its default port: both providers' own validators accept either. */
export function validSignature(key: string, url: string, params: URLSearchParams, header: string | undefined): boolean {
  if (!header) return false;
  const got = Buffer.from(header);
  return [url, url.replace(/^(https:\/\/[^/:]+)(?=\/|$)/, "$1:443")].some((u) => {
    const expected = Buffer.from(signature(key, u, params));
    return expected.length === got.length && timingSafeEqual(expected, got);
  });
}

/** For a call that ended before it was answered. */
export const hangupTwiml = `<?xml version="1.0" encoding="UTF-8"?><Response><Hangup/></Response>`;

const xml = (s: string) =>
  s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&apos;" })[c]!);

/**
 * Hands the answered call to ConversationRelay: Twilio does STT, TTS, turns and barge-in, we get text. On
 * SignalWire a bidirectional media stream to the same route instead (μ-law 8 kHz, the default codec), with the
 * greeting as a parameter for signalwire.ts to say.
 */
export function relayTwiml(t: TwilioEnv, id: string, greeting: string): string {
  const url = `wss://${new URL(t.publicUrl).host}/relay/${id}`;
  if (t.provider === "SignalWire")
    return (
      `<?xml version="1.0" encoding="UTF-8"?><Response><Connect><Stream url="${xml(url)}">` +
      `<Parameter name="greeting" value="${xml(greeting)}"/></Stream></Connect><Hangup/></Response>`
    );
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
