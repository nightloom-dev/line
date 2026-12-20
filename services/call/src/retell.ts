// The Retell line (LINE_PHONE=retell): Retell owns the number, the dialling and the speech (speech-to-text, end
// of turn, barge-in, text-to-speech); this service is the agent's "custom LLM" over a WebSocket. This file places
// and stops calls over Retell's REST API and turns the LLM socket into the ConversationRelay messages the session
// already speaks, as signalwire.ts does for SignalWire's media stream.
// docs.retellai.com: LLM WebSocket, Create Phone Call, Get Call, Stop Call.
import { EventEmitter } from "node:events";
import WebSocket from "ws";

export type RetellEnv = {
  apiKey: string;
  from: string;
  agentId: string;
  /** REST base; tests point it at a fake. */
  api: string;
  /** CALL_TO: dial this number instead of the mission phone. Never set in public mode. */
  callTo?: string;
};

/** The Retell settings from the environment, or the names of the missing ones. */
export function retellEnv(env: NodeJS.ProcessEnv): RetellEnv | { missing: string[] } {
  const missing = (["RETELL_API_KEY", "RETELL_FROM_NUMBER", "RETELL_AGENT_ID"] as const).filter((n) => !env[n]);
  if (missing.length) return { missing };
  return {
    apiKey: env.RETELL_API_KEY!,
    from: env.RETELL_FROM_NUMBER!,
    agentId: env.RETELL_AGENT_ID!,
    api: (env.RETELL_API_URL ?? "https://api.retellai.com").replace(/\/+$/, ""),
    callTo: (!env.PUBLIC_ORIGIN && env.CALL_TO) || undefined,
  };
}

async function rest(r: RetellEnv, method: string, path: string, body?: object): Promise<Record<string, any>> {
  const res = await fetch(`${r.api}${path}`, {
    method,
    headers: { Authorization: `Bearer ${r.apiKey}`, ...(body && { "Content-Type": "application/json" }) },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(10_000),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, any>;
  if (!res.ok) {
    // Retell's message can name the number: it stays in this log, the web gets the status.
    console.error(`call: Retell answered ${res.status}: ${json.message ?? json.error_message ?? "no message"}`);
    throw new Error(res.status === 409 ? "Retell holds new numbers for a few minutes, try again shortly" : `Retell answered ${res.status}`);
  }
  return json;
}

/** One outbound call through the agent in RETELL_AGENT_ID; resolves to Retell's call id. */
export async function placeRetellCall(r: RetellEnv, to: string): Promise<string> {
  if (r.callTo) console.log("call: CALL_TO is set, dialing it instead of the mission phone");
  const { call_id } = await rest(r, "POST", "/v2/create-phone-call", { from_number: r.from, to_number: r.callTo ?? to, override_agent_id: r.agentId });
  console.log(`call: placed ${call_id} through Retell`);
  return String(call_id);
}

/** Stops a call: cancelled while it rings, ended once answered. */
export const stopRetellCall = (r: RetellEnv, callId: string) => rest(r, "POST", `/v2/stop-call/${encodeURIComponent(callId)}`).then(() => {});

/** A call that is over before it was answered (busy, no answer, failed): the reason, else undefined. */
export async function retellCallOver(r: RetellEnv, callId: string): Promise<string | undefined> {
  const call = await rest(r, "GET", `/v2/get-call/${encodeURIComponent(callId)}`);
  return ["ended", "error", "not_connected"].includes(call.call_status) ? String(call.disconnection_reason ?? call.call_status) : undefined;
}

type Utterance = { role: string; content: string };
/** What Retell sends; `call_details` is not asked for and other types are ignored. */
type RetellIn =
  | { interaction_type: "ping_pong"; timestamp: number }
  | { interaction_type: "update_only"; transcript: Utterance[] }
  | { interaction_type: "response_required" | "reminder_required"; response_id: number; transcript: Utterance[] };
/** What the session sends a ConversationRelay socket (see session.ts). */
type RelayIn = { type: "text"; token: string } | { type: "sendDigits"; digits: string } | { type: "end" };

const parse = (data: unknown): Record<string, any> | undefined => {
  try {
    return JSON.parse(String(data));
  } catch {
    return undefined;
  }
};

/**
 * Wraps Retell's LLM socket in an object the session takes for a ConversationRelay socket: it emits `message`
 * (relay JSON), `error` and `close`, and has `send` and `readyState`. Nothing else is used.
 *
 * Retell asks for a response after each turn of the other side (`response_required`). The session answers only
 * when the user taps or a hold phrase is due, so that request stays open until then: Line's next line answers
 * it. A line with no open request (a second line, a hold phrase while the business is still talking) is an
 * `agent_interrupt`, which Retell says at once.
 */
export function retellRelay(socket: WebSocket): WebSocket {
  const relay = Object.assign(new EventEmitter(), {
    OPEN: WebSocket.OPEN,
    get readyState() {
      return socket.readyState;
    },
    send: (data: string) => fromSession(parse(data) as RelayIn | undefined),
  });
  const toSession = (message: object) => relay.emit("message", JSON.stringify(message));
  const toRetell = (message: object) => socket.readyState === socket.OPEN && socket.send(JSON.stringify(message));

  let open: number | undefined;
  let begin = true; // the first line Line says is the greeting: the other side cannot talk it away
  // The greeting until the other side speaks after Retell's transcript shows it said. Retell drops an answer when
  // the other side goes on talking ("BrightWave billing. This… is Sam, how can I help?"), so until then every new
  // request gets the greeting again and nothing else is said: the disclosure is always the first thing they hear,
  // and no other line answers or cuts into it.
  let greeting: string | undefined;
  let interrupts = 0;
  let heard = { index: -1, words: 0 }; // how much of Retell's transcript has reached the session as turns
  let partial = "";

  /**
   * What the other side said since the last turn the session got. Retell extends an entry it already sent, and
   * may correct its earlier words while it does ("BrightBio" → "BrightWave"), so what is new is counted in words.
   */
  const unheard = (transcript: Utterance[], keep: boolean) => {
    let mark = heard;
    const parts: string[] = [];
    transcript.forEach((u, i) => {
      if (u.role !== "user" || i < mark.index) return;
      const words = u.content.trim().split(/\s+/).filter(Boolean);
      parts.push(words.slice(i === mark.index ? mark.words : 0).join(" "));
      mark = { index: i, words: words.length };
    });
    if (keep) heard = mark;
    return parts.join(" ").trim();
  };

  /** Line says something: the open response, or an interruption when none is open. */
  const say = (fields: { content: string; end_call?: true; digit_to_press?: string }) => {
    const first = begin;
    if (first) [begin, greeting] = [false, fields.content];
    else if (greeting !== undefined && !fields.end_call) return void console.log("call: a line waits out the greeting, dropped");
    if (open !== undefined) {
      // The greeting is the AI and recording disclosure (SPEC §6): the other side cannot talk it away.
      toRetell({ response_type: "response", response_id: open, content_complete: true, ...(first && { no_interruption_allowed: true }), ...fields });
      open = undefined;
    } else toRetell({ response_type: "agent_interrupt", interrupt_id: ++interrupts, content_complete: true, ...(first && { no_interruption_allowed: true }), ...fields });
  };

  function fromSession(message: RelayIn | undefined) {
    if (message?.type === "text") say({ content: message.token });
    // ponytail: one key per line; Retell's digit_to_press takes a string, a multi-key menu path is rare.
    else if (message?.type === "sendDigits") {
      const digit = message.digits.replace(/w/g, "")[0];
      if (digit) say({ content: "", digit_to_press: digit });
    } else if (message?.type === "end") {
      say({ content: "", end_call: true });
      setTimeout(() => socket.close(), 2000).unref(); // if Retell does not hang up, dropping its socket does
    }
  }

  toRetell({ response_type: "config", config: { auto_reconnect: true, call_details: false } });
  // The socket opens while the phone still rings, so the begin message is empty: Line waits for the other side.
  // Their first words get the greeting; if they answer and say nothing, Retell's reminder after 4 s of silence
  // (one per silence) does.
  toRetell({ response_type: "response", response_id: 0, content: "", content_complete: true });
  toRetell({ response_type: "update_agent", agent_config: { reminder_trigger_ms: 4000, reminder_max_count: 1 } });
  setImmediate(() => toSession({ type: "setup" })); // once the session listens

  socket.on("message", (data) => {
    const m = parse(data) as RetellIn | undefined;
    if (m?.interaction_type === "ping_pong") toRetell({ response_type: "ping_pong", timestamp: m.timestamp });
    else if (m?.interaction_type === "update_only") {
      // Live captions: the turn being said, while the other side still has it.
      if (m.transcript.at(-1)?.role !== "user") return;
      const text = unheard(m.transcript, false);
      if (text && text !== partial) toSession({ type: "prompt", voicePrompt: (partial = text), last: false });
    } else if (m?.interaction_type === "response_required" || m?.interaction_type === "reminder_required") {
      open = m.response_id; // a newer request replaces an older one, which Retell no longer wants
      partial = "";
      if (m.transcript.some((u) => u.role === "agent")) greeting = undefined; // said, and they spoke after it
      if (greeting !== undefined) {
        toRetell({ response_type: "response", response_id: open, content: greeting, content_complete: true, no_interruption_allowed: true });
        open = undefined;
      }
      const text = unheard(m.transcript, true);
      if (text) toSession({ type: "prompt", voicePrompt: text, last: true });
      else if (m.interaction_type === "reminder_required") toSession({ type: "silence" });
    }
  });
  socket.on("error", (error) => relay.emit("error", error)); // `close` follows
  socket.on("close", () => relay.emit("close"));
  return relay as unknown as WebSocket; // the session uses on, send and readyState only
}
