// The SignalWire line (LINE_PHONE=signalwire): SignalWire has no ConversationRelay, only a bidirectional media
// stream (<Connect><Stream>, μ-law 8 kHz). This turns that stream into the ConversationRelay messages the session
// already speaks: ElevenLabs realtime speech-to-text hears the call (its turn prediction ends turns), ElevenLabs
// text-to-speech says Line's lines into it, and the other side talking over Line clears the audio (barge-in).
// signalwire.com: Compatibility API, cXML <Stream> (WebSocket messages); elevenlabs.io: Realtime speech to text.
import { EventEmitter } from "node:events";
import { setTimeout as sleep } from "node:timers/promises";
import WebSocket from "ws";
import { elevenLabsApi, speech } from "./voice.ts";

/** What SignalWire sends on the stream; other events (`connected`, `mark`) are ignored. */
type StreamEvent =
  | { event: "start"; start: { streamSid: string; callSid?: string; customParameters?: Record<string, string> } }
  | { event: "media"; media: { payload: string } }
  | { event: "dtmf"; dtmf: { digit: string } }
  | { event: "stop" };
/** What ConversationRelay sends the session, and what the session sends back (see session.ts). */
type RelayIn = { type: "text"; token: string } | { type: "sendDigits"; digits: string } | { type: "end" };
/** A line Line is saying: `start` is when its first audio plays at SignalWire, `bytes` how much was sent. */
type Line = { text: string; start?: number; bytes: number };

const msPerByte = 1 / 8; // μ-law 8 kHz: one byte per sample

/** Speech-to-text for one call: scribe_v3_live, the realtime model that predicts the end of a turn. */
export const sttUrl = (env: NodeJS.ProcessEnv) =>
  `${elevenLabsApi(env).replace(/^http/, "ws")}/v1/speech-to-text/realtime?` +
  new URLSearchParams({ model_id: "scribe_v3_live", audio_format: "ulaw_8000", commit_strategy: "turn_prediction", language_code: "en" });

const parse = (data: unknown): Record<string, any> | undefined => {
  try {
    return JSON.parse(String(data));
  } catch {
    return undefined;
  }
};

/**
 * Wraps SignalWire's media socket in an object the session takes for a ConversationRelay socket: it emits
 * `message` (relay JSON), `error` and `close`, and has `send` and `readyState`. Nothing else is used.
 */
export function streamRelay(media: WebSocket, env: NodeJS.ProcessEnv): WebSocket {
  const relay = Object.assign(new EventEmitter(), {
    OPEN: WebSocket.OPEN,
    get readyState() {
      return media.readyState;
    },
    send: (data: string) => fromSession(parse(data) as RelayIn),
  });
  const toSession = (message: object) => relay.emit("message", JSON.stringify(message));
  const toCall = (message: object) => media.readyState === media.OPEN && media.send(JSON.stringify({ ...message, streamSid }));

  let streamSid = "";
  let playEnd = 0; // when the audio sent so far ends playing at SignalWire (epoch ms)
  let holdUntil = 0; // the greeting is not interruptible (the AI and recording disclosure): no barge-in before this
  let last: Line | undefined; // the line the session will cut on an interrupt: the last one it sent
  let lines = Promise.resolve(); // lines are said one after another
  let cut = new AbortController(); // aborted on barge-in: drops what is being said and what is queued
  let heardSoFar = ""; // the latest partial transcript, so a repeated one is not sent twice

  const stt = new WebSocket(sttUrl(env), { headers: { "xi-api-key": env.ELEVENLABS_API_KEY! } });
  const early: string[] = []; // audio that came before the speech-to-text socket opened
  stt.on("open", () => early.splice(0).forEach((chunk) => stt.send(chunk)));
  stt.on("message", (data) => {
    const m = parse(data);
    const type = String(m?.message_type ?? "");
    if (type === "partial_transcript" || type === "committed_transcript") {
      const text = String(m!.text ?? "").trim();
      const final = type === "committed_transcript"; // the whole turn, as ConversationRelay's last prompt
      if (!text || (!final && text === heardSoFar)) return;
      heardSoFar = final ? "" : text;
      bargeIn();
      toSession({ type: "prompt", voicePrompt: text, last: final });
    } else if (m?.error !== undefined) toSession({ type: "error", description: `speech-to-text ${type}: ${m.error}` }); // every error type has one
  });
  stt.on("error", (error) => toSession({ type: "error", description: `speech-to-text: ${error.message}` }));
  stt.on("close", () => media.readyState === media.OPEN && toSession({ type: "error", description: "speech-to-text closed" }));

  /** Queues `text` to be said; resolves when its audio has been sent. */
  const say = (text: string) => {
    const line: Line = { text, bytes: 0 };
    last = line;
    const { signal } = cut;
    lines = lines.then(async () => {
      if (signal.aborted) return;
      try {
        for await (const chunk of await speech(env, text, { format: "ulaw_8000", signal })) {
          if (signal.aborted) return;
          const now = Date.now();
          line.start ??= Math.max(playEnd, now);
          playEnd = Math.max(playEnd, now) + chunk.length * msPerByte;
          line.bytes += chunk.length;
          toCall({ event: "media", media: { payload: Buffer.from(chunk).toString("base64") } });
        }
      } catch (error) {
        if (!signal.aborted) toSession({ type: "error", description: `text-to-speech: ${(error as Error).message}` });
      }
    });
    return lines;
  };

  /** The other side talks over Line: stop the audio, and tell the session how much of the last line was heard. */
  const bargeIn = () => {
    const now = Date.now();
    if (now >= playEnd || now < holdUntil) return;
    cut.abort();
    cut = new AbortController();
    toCall({ event: "clear" });
    playEnd = 0;
    // ponytail: words heard in proportion to the time played; ElevenLabs' /with-timestamps stream if it must be exact.
    const played = last?.start === undefined || last.bytes === 0 ? 0 : (now - last.start) / (last.bytes * msPerByte);
    const words = last?.text.split(/\s+/) ?? [];
    toSession({ type: "interrupt", utteranceUntilInterrupt: words.slice(0, Math.floor(words.length * Math.min(1, Math.max(0, played)))).join(" ") });
  };

  /** Keys into the call; `w` waits half a second, as in Twilio's sendDigits. */
  let keys = Promise.resolve();
  const press = (digits: string) => {
    keys = keys.then(async () => {
      for (const digit of digits) digit === "w" ? await sleep(500) : toCall({ event: "dtmf", dtmf: { digit } });
    });
  };

  function fromSession(message: RelayIn | undefined) {
    if (message?.type === "text") void say(message.token);
    else if (message?.type === "sendDigits") press(message.digits);
    else if (message?.type === "end") media.close(); // the markup goes on to <Hangup/>
  }

  media.on("message", (data) => {
    const m = parse(data) as StreamEvent | undefined;
    if (m?.event === "media") {
      const chunk = JSON.stringify({ message_type: "input_audio_chunk", audio_base_64: m.media.payload, commit: false, sample_rate: 8000 });
      if (stt.readyState === stt.OPEN) stt.send(chunk);
      else if (stt.readyState === stt.CONNECTING && early.length < 500) early.push(chunk); // 10 s of 20 ms frames
    } else if (m?.event === "start") {
      streamSid = m.start.streamSid;
      toSession({ type: "setup", callSid: m.start.callSid });
      const greeting = m.start.customParameters?.greeting;
      if (!greeting) return;
      holdUntil = Infinity;
      void say(greeting).finally(() => (holdUntil = playEnd));
    } else if (m?.event === "dtmf") toSession({ type: "dtmf", digit: m.dtmf.digit });
    else if (m?.event === "stop") media.close();
  });
  media.on("error", (error) => relay.emit("error", error)); // `close` follows
  media.on("close", () => {
    cut.abort();
    stt.close();
    relay.emit("close");
  });
  return relay as unknown as WebSocket; // the session uses on, send and readyState only
}
