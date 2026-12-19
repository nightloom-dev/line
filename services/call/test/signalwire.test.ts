// The SignalWire line (LINE_PHONE=signalwire) against fakes: SignalWire's LaML REST endpoint, its media stream
// on /relay/:id fed with μ-law frames made here, and ElevenLabs (speech-to-text socket, text-to-speech stream).
// The session must see what ConversationRelay would send it. Nothing beyond 127.0.0.1.
import { once } from "node:events";
import { createServer, type IncomingMessage, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { ServerEvent } from "@line/contract";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import WebSocket, { WebSocketServer } from "ws";
import * as stub from "./stub-brain.ts";
import { createCallServer } from "../src/index.ts";
import { signature } from "../src/twilio.ts";

const publicUrl = "https://line.example";
const signingKey = "PSK_fake";
const mission = { goal: "Lower the internet bill", business: "Brightwave Internet", customer: "Alex Rivera", redLines: [], facts: [], phone: "+15555550100" };
const brain = { ...stub, hear: vi.fn(stub.hear) };

/** G.711 μ-law of one 16-bit sample. */
function ulaw(sample: number): number {
  const sign = sample < 0 ? 0x80 : 0;
  const s = Math.min(Math.abs(sample), 32635) + 0x84;
  let exponent = 7;
  for (let mask = 0x4000; (s & mask) === 0 && exponent > 0; mask >>= 1) exponent--;
  return ~(sign | (exponent << 4) | ((s >> (exponent + 3)) & 0x0f)) & 0xff;
}
const silence = (ms: number) => Buffer.alloc(ms * 8, ulaw(0));
const tone = (ms: number) => Buffer.from(Array.from({ length: ms * 8 }, (_, i) => ulaw(Math.round(8000 * Math.sin((2 * Math.PI * 440 * i) / 8000)))));
/** What the caller says, as SignalWire sends it: 20 ms frames. */
const recorded = Buffer.concat([silence(200), tone(400)]);
const frames = Array.from({ length: recorded.length / 160 }, (_, i) => recorded.subarray(i * 160, (i + 1) * 160).toString("base64"));

let call: Server;
let rest: Server;
let elevenLabs: Server;
let base: string;
let env: NodeJS.ProcessEnv;
let dialed: { path?: string; auth?: string; form: URLSearchParams }[];
let spoken: { url?: string; text: string }[];
let stt: { req: IncomingMessage; ws: WebSocket; chunks: Record<string, unknown>[] }[];

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(async () => {
  brain.hear.mockClear();
  [dialed, spoken, stt] = [[], [], []];
  rest = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    dialed.push({ path: req.url, auth: req.headers.authorization, form: new URLSearchParams(raw) });
    res.writeHead(201, { "Content-Type": "application/json" }).end(JSON.stringify({ sid: "sw-call-1", status: "queued" }));
  });
  // Text to speech: the greeting is 1 s of audio, every other line 2 s.
  elevenLabs = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    const { text } = JSON.parse(raw);
    spoken.push({ url: req.url, text });
    res.writeHead(200, { "Content-Type": "audio/basic" }).end(tone(text === stub.openingLine(mission) ? 1000 : 2000));
  });
  new WebSocketServer({ server: elevenLabs }).on("connection", (ws, req) => {
    const session = { req, ws, chunks: [] as Record<string, unknown>[] };
    stt.push(session);
    ws.on("message", (data) => session.chunks.push(JSON.parse(String(data))));
  });
  env = {
    LINE_PHONE: "signalwire",
    SIGNALWIRE_SPACE_URL: `http://${await listen(rest)}`,
    SIGNALWIRE_PROJECT_ID: "PJ0001",
    SIGNALWIRE_API_TOKEN: "PT_fake",
    SIGNALWIRE_SIGNING_KEY: signingKey,
    SIGNALWIRE_FROM_NUMBER: "+15555550101",
    PUBLIC_URL: publicUrl,
    ELEVENLABS_API_KEY: "el-key",
    ELEVENLABS_API_URL: `http://${await listen(elevenLabs)}`,
  };
  call = createCallServer({ brain, env, holdMs: 60_000 });
  base = await listen(call);
});

afterEach(() => {
  vi.useRealTimers();
  for (const server of [call, rest, elevenLabs]) {
    server.closeAllConnections();
    server.close();
  }
});

/** A socket that keeps every JSON message it gets; `until` waits for a condition on them. */
async function socket<T extends { type?: string; event?: string }>(path: string) {
  const ws = new WebSocket(`ws://${base}${path}`);
  const got: T[] = [];
  let wake = () => {};
  ws.on("message", (data) => (got.push(JSON.parse(String(data))), wake()));
  ws.on("close", () => wake());
  await once(ws, "open");
  return {
    ws,
    got,
    send: (message: object) => ws.send(JSON.stringify(message)),
    async until(done: (all: T[]) => unknown) {
      while (!done(got)) await new Promise<void>((resolve) => (wake = resolve));
    },
  };
}
type StreamOut = { event: string; streamSid?: string; media?: { payload: string }; dtmf?: { digit: string } };
const audio = (all: StreamOut[]) => Buffer.concat(all.flatMap((m) => (m.event === "media" ? [Buffer.from(m.media!.payload, "base64")] : [])));
const until = async (done: () => unknown) => {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 5));
};

/** SignalWire's POST to /twiml/:id or /status/:id, signed with `key` over `url`. */
function signalwirePost(path: string, fields: Record<string, string>, { key = signingKey, url = publicUrl + path, header = "X-SignalWire-Signature" } = {}) {
  const form = new URLSearchParams(fields);
  return fetch(`http://${base}${path}`, { method: "POST", headers: { [header]: signature(key, url, form) }, body: form });
}

it("places the call over SignalWire's LaML API and answers with a media stream that carries the greeting", async () => {
  const id = "00000000-0000-4000-8000-300000000001";
  const web = await socket<ServerEvent>(`/ws/call/${id}`);
  web.send({ type: "start", mission });
  await until(() => dialed.length === 1);
  expect(dialed[0]!.path).toBe("/api/laml/2010-04-01/Accounts/PJ0001/Calls.json");
  expect(dialed[0]!.auth).toBe(`Basic ${btoa("PJ0001:PT_fake")}`);
  // No TimeLimit: SignalWire does not document it. The <Hangup/> after the stream ends a call whose stream dropped.
  expect(Object.fromEntries(dialed[0]!.form)).toEqual({
    To: mission.phone,
    From: "+15555550101",
    Url: `${publicUrl}/twiml/${id}`,
    StatusCallback: `${publicUrl}/status/${id}`,
  });

  // Signed with the Signing Key, not the API token; the URL as given or with :443, either header name.
  expect((await signalwirePost(`/twiml/${id}`, { CallSid: "sw-call-1" }, { key: "PT_fake" })).status).toBe(403);
  expect((await signalwirePost(`/twiml/${id}`, { CallSid: "sw-call-1" }, { url: `https://line.example:443/twiml/${id}` })).status).toBe(200);
  expect((await signalwirePost(`/twiml/${id}`, { CallSid: "sw-call-1" }, { header: "X-Twilio-Signature" })).status).toBe(200);
  const res = await signalwirePost(`/twiml/${id}`, { CallSid: "sw-call-1", CallStatus: "in-progress" });
  expect(res.status).toBe(200);
  expect(await res.text()).toBe(
    `<?xml version="1.0" encoding="UTF-8"?><Response><Connect><Stream url="wss://line.example/relay/${id}">` +
      `<Parameter name="greeting" value="${stub.openingLine(mission)}"/></Stream></Connect><Hangup/></Response>`,
  );
  expect((await signalwirePost(`/status/${id}`, { CallStatus: "completed" }, { key: "PT_fake" })).status).toBe(403);
});

it("hears the stream through ElevenLabs and speaks into it: the session sees what ConversationRelay sends", async () => {
  const id = "00000000-0000-4000-8000-300000000002";
  const greeting = stub.openingLine(mission);
  const web = await socket<ServerEvent>(`/ws/call/${id}`);
  web.send({ type: "start", mission });
  await until(() => dialed.length === 1);
  await signalwirePost(`/twiml/${id}`, { CallSid: "sw-call-1" });

  const stream = await socket<StreamOut>(`/relay/${id}`);
  stream.send({ event: "connected", protocol: "Call", version: "0.2.0" });
  stream.send({
    event: "start",
    sequenceNumber: "1",
    start: { streamSid: "st-1", callSid: "sw-call-1", tracks: ["inbound"], customParameters: { greeting }, mediaFormat: { encoding: "audio/x-mulaw", sampleRate: 8000, channels: 1 } },
  });
  frames.forEach((payload, i) => stream.send({ event: "media", sequenceNumber: String(i + 2), media: { track: "inbound", chunk: String(i + 1), timestamp: String(i * 20), payload } }));

  // The greeting: said into the call as μ-law, shown as Line's first line.
  await stream.until((all) => audio(all).length === 8000);
  expect(audio(stream.got).equals(tone(1000))).toBe(true);
  expect(stream.got.every((m) => m.streamSid === "st-1")).toBe(true);
  expect(spoken).toEqual([{ url: expect.stringMatching(/^\/v1\/text-to-speech\/\w+\/stream\?output_format=ulaw_8000$/), text: greeting }]);
  await web.until((all) => all.some((e) => e.type === "utterance" && e.speaker === "line"));

  // The caller's audio reaches speech-to-text unchanged, frame by frame.
  await until(() => stt.length === 1);
  const [heard] = stt as [(typeof stt)[0]];
  expect(heard.req.headers["xi-api-key"]).toBe("el-key");
  expect(Object.fromEntries(new URL(heard.req.url!, "ws://x").searchParams)).toEqual({
    model_id: "scribe_v3_live",
    audio_format: "ulaw_8000",
    commit_strategy: "turn_prediction",
    language_code: "en",
  });
  await until(() => heard.chunks.length === frames.length);
  expect(heard.chunks).toEqual(frames.map((audio_base_64) => ({ message_type: "input_audio_chunk", audio_base_64, commit: false, sample_rate: 8000 })));

  // Talking over the greeting does not cut it (the disclosure is heard whole), but is still heard.
  const say = (message_type: string, text: string) => heard.ws.send(JSON.stringify({ message_type, text }));
  say("partial_transcript", "Thank you for");
  say("partial_transcript", "Thank you for"); // a repeat is not sent twice
  say("committed_transcript", "For billing, press 2.");
  await stream.until((all) => all.some((m) => m.event === "dtmf"));
  expect(stream.got.filter((m) => m.event !== "media")).toEqual([{ event: "dtmf", streamSid: "st-1", dtmf: { digit: "2" } }]);

  say("committed_transcript", "I can offer $65 a month.");
  await web.until((all) => all.some((e) => e.type === "card"));
  const card = web.got.find((e) => e.type === "card") as Extract<ServerEvent, { type: "card" }>;

  // A tap is said into the call; the business talks over it halfway: the audio is cleared and the session is
  // told what was heard of the line. The clock is frozen so "halfway" is exact.
  vi.useFakeTimers({ toFake: ["Date"], now: Date.now() + 5000 });
  const start = Date.now();
  web.send({ type: "tap", cardId: card.id, action: "counter", value: 50 });
  await stream.until((all) => audio(all).length === 8000 + 16000);
  vi.setSystemTime(start + 1000);
  say("partial_transcript", "Sorry, hold on");
  await stream.until((all) => all.some((m) => m.event === "clear"));
  say("committed_transcript", "Sorry, hold on. I can do $60.");
  await web.until((all) => all.filter((e) => e.type === "card").length === 2);
  expect(spoken.map((s) => s.text)).toEqual([greeting, "Could you do 50 dollars a month?"]);
  // The transcript the brain reads keeps only the words heard: half of the line.
  expect(brain.hear.mock.calls[2]![1].at(-1)).toEqual({ speaker: "line", text: "Could you do" });

  expect(web.got.map((e) => (e.type === "state" ? `state:${e.state}` : e.type === "utterance" ? `${e.speaker}${e.final ? "" : "…"}` : e.type))).toEqual([
    "state:dialing",
    "line", // the greeting
    "agent…",
    "agent",
    "state:menu",
    "menu",
    "agent",
    "state:human",
    "fact",
    "card",
    "line", // the tap
    "agent…", // the barge-in
    "agent",
    "fact",
    "card",
  ]);

  web.send({ type: "hangup" });
  await web.until((all) => all.some((e) => e.type === "summary"));
  await stream.until(() => stream.ws.readyState === WebSocket.CLOSED); // closing the stream ends <Connect>: <Hangup/>
  await until(() => heard.ws.readyState === WebSocket.CLOSED);
});

it("ends at once with the reason when a SignalWire setting or the ElevenLabs key is missing", async () => {
  delete env.ELEVENLABS_API_KEY;
  delete env.SIGNALWIRE_SIGNING_KEY;
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-300000000003");
  web.send({ type: "start", mission });
  await web.until((all) => all.some((e) => e.type === "summary"));
  expect(web.got[1]).toMatchObject({ type: "fact", text: "The call service is missing SIGNALWIRE_SIGNING_KEY, ELEVENLABS_API_KEY" });
  expect(dialed).toEqual([]);
});
