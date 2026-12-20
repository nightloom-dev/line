// The call service against a fake Twilio: a fake REST endpoint, a fake ConversationRelay client on
// /relay/:id, and the stub brain with a scripted `hear` and `lineForTap`. No network beyond 127.0.0.1.
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import { connect } from "node:net";
import type { AddressInfo } from "node:net";
import type { Card, Heard, Turn } from "@line/brain";
import type { ServerEvent } from "@line/contract";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import WebSocket from "ws";
import * as stub from "./stub-brain.ts";
import { createCallServer } from "../src/index.ts";
import { signature } from "../src/twilio.ts";

const authToken = "fake-auth";
const publicUrl = "https://line.example";
const mission = {
  goal: "Lower the internet bill",
  business: "Brightwave Internet",
  customer: "Alex Rivera",
  target: 55,
  redLines: ["No new contract"],
  facts: ["Internet 500 at $89/mo"],
  phone: "+12125550147",
};

const brain = {
  ...stub,
  hear: vi.fn(async (_m: unknown, _t: Turn[], said: string, patient?: boolean): Promise<Heard> => {
    if (said.includes("slow model") && !patient) throw new Error("timed out after 3s");
    if (said.includes("press 2")) return { state: "menu", menu: { digits: "2", step: "pressed 2 — billing" }, facts: [] };
    if (said.includes("accept this offer")) return { state: "human", menu: { digits: "1", step: "press 1 to accept" }, facts: [] };
    if (said.includes("rate limit")) throw new Error("429 rate limited");
    if (said.includes("PIN")) return { facts: [], card: { id: "pin-1", openui: 'root = InfoRequest("Account PIN", null, 4)' } };
    const price = /\$(\d+)/.exec(said)?.[1];
    if (!price) return { state: "human", facts: [] };
    return { state: "human", facts: [`Offer: $${price}/mo`], card: { id: `offer-${price}`, openui: `root = Offer("Internet 500", ${price})` } };
  }),
  lineForTap: vi.fn(async (_m: unknown, _t: Turn[], _c: Card, action: string, value?: string | number) =>
    action === "accept"
      ? { refused: "Accepting needs a new contract, which is a red line" }
      : action === "send"
        ? { text: `It's ${value}.` }
        : { text: `Could you do ${value}?` },
  ),
};

let call: Server;
let twilio: Server;
let base: string;
let env: NodeJS.ProcessEnv;
let dialed: { path?: string; auth?: string; form: URLSearchParams }[];
let twilioReply: { status: number; body: object };

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return (server.address() as AddressInfo).port;
}

beforeEach(async () => {
  vi.clearAllMocks();
  dialed = [];
  twilioReply = { status: 201, body: { sid: "CA0001" } };
  twilio = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    dialed.push({ path: req.url, auth: req.headers.authorization, form: new URLSearchParams(raw) });
    res.writeHead(twilioReply.status, { "Content-Type": "application/json" }).end(JSON.stringify(twilioReply.body));
  });
  env = {
    TWILIO_ACCOUNT_SID: "AC0001",
    TWILIO_AUTH_TOKEN: authToken,
    TWILIO_FROM_NUMBER: "+15005550001",
    TWILIO_API_URL: `http://127.0.0.1:${await listen(twilio)}`,
    PUBLIC_URL: publicUrl,
  };
  call = createCallServer({ brain, env });
  base = `127.0.0.1:${await listen(call)}`;
});

afterEach(() => {
  vi.useRealTimers();
  call.closeAllConnections();
  call.close();
  twilio.close();
});

/** A socket that keeps every JSON message it gets; `until` waits for a condition on them. */
async function socket<T extends { type: string } = { type: string }>(path: string) {
  const ws = new WebSocket(`ws://${base}${path}`);
  const got: T[] = [];
  let wake = () => {};
  ws.on("message", (data) => {
    got.push(JSON.parse(String(data)));
    wake();
  });
  await once(ws, "open");
  return {
    got,
    close: () => ws.close(),
    send: (message: object) => ws.send(JSON.stringify(message)),
    async until(done: (all: T[]) => unknown) {
      while (!done(got)) await new Promise<void>((resolve) => (wake = resolve));
    },
  };
}
const has = (type: string) => (all: { type: string }[]) => all.some((m) => m.type === type);

/** Twilio's POST to /twiml/:id or /status/:id, signed with `key`. */
function twilioPost(path: string, fields: Record<string, string>, key = authToken) {
  const form = new URLSearchParams(fields);
  return fetch(`http://${base}${path}`, {
    method: "POST",
    headers: { "X-Twilio-Signature": signature(key, publicUrl + path, form) },
    body: form,
  });
}

/** The web starts a live call and Twilio's relay connects; returns both sockets. */
async function liveCall(id: string) {
  const web = await socket<ServerEvent>(`/ws/call/${id}`);
  web.send({ type: "start", mission });
  await vi.waitFor(() => expect(dialed).toHaveLength(1));
  expect((await twilioPost(`/twiml/${id}`, { CallSid: "CA0001" })).status).toBe(200);
  const relay = await socket(`/relay/${id}`);
  relay.send({ type: "setup", sessionId: "VX0001", callSid: "CA0001", from: "+15005550001", to: mission.phone });
  return { web, relay };
}

it("places the call over REST and answers with the ConversationRelay TwiML", async () => {
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-000000000001");
  web.send({ type: "start", mission });
  await vi.waitFor(() => expect(dialed).toHaveLength(1));
  const [{ path, auth, form }] = dialed as [(typeof dialed)[0]];
  expect(path).toBe("/2010-04-01/Accounts/AC0001/Calls.json");
  expect(auth).toBe(`Basic ${btoa(`AC0001:${authToken}`)}`);
  expect(Object.fromEntries(form)).toEqual({
    To: mission.phone,
    From: "+15005550001",
    Url: `${publicUrl}/twiml/00000000-0000-4000-8000-000000000001`,
    StatusCallback: `${publicUrl}/status/00000000-0000-4000-8000-000000000001`,
    TimeLimit: "1200",
  });

  const res = await twilioPost("/twiml/00000000-0000-4000-8000-000000000001", { CallSid: "CA0001", CallStatus: "in-progress" });
  expect(res.status).toBe(200);
  const twiml = await res.text();
  expect(twiml).toContain('<ConversationRelay url="wss://line.example/relay/00000000-0000-4000-8000-000000000001"');
  expect(twiml).toContain('welcomeGreeting="Hi, this is an AI assistant calling on behalf of Alex Rivera.');
  expect(twiml).toContain('dtmfDetection="true"');
  expect(twiml).toContain('reportInputDuringAgentSpeech="any"'); // what is said over Line still reaches us
  expect(twiml).toContain('welcomeGreetingInterruptible="none"'); // the AI and recording disclosure is heard whole
});

it("rejects Twilio requests with a bad or missing signature", async () => {
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-000000000002");
  web.send({ type: "start", mission });
  await vi.waitFor(() => expect(dialed).toHaveLength(1));
  expect((await twilioPost("/twiml/00000000-0000-4000-8000-000000000002", { CallSid: "CA0001" }, "not-the-token")).status).toBe(403);
  expect((await fetch(`http://${base}/twiml/00000000-0000-4000-8000-000000000002`, { method: "POST", body: "CallSid=CA0001" })).status).toBe(403);
  expect((await twilioPost("/status/00000000-0000-4000-8000-000000000002", { CallStatus: "completed" }, "not-the-token")).status).toBe(403);
  expect(web.got.map((e) => e.type)).toEqual(["state"]); // the forged status did not end the call
});

it("starts calls only from this machine: not through the tunnel, not from a foreign page", async () => {
  const refused = async (headers: Record<string, string>) => {
    const ws = new WebSocket(`ws://${base}/ws/call/00000000-0000-4000-8000-000000000009`, { headers });
    const [, res] = await once(ws, "unexpected-response");
    return res.statusCode;
  };
  expect(await refused({ Host: "line.example" })).toBe(404);
  expect(await refused({ Host: "LINE.EXAMPLE" })).toBe(404);
  expect(await refused({ "CF-Connecting-IP": "203.0.113.7" })).toBe(404);
  expect(await refused({ Origin: "https://evil.example" })).toBe(404);
  expect(await refused({ Origin: "http://localhost.evil.example" })).toBe(404);
  expect(dialed).toEqual([]);
  // The web through the Vite proxy: Host and Origin are the dev server's.
  const ws = new WebSocket(`ws://${base}/ws/call/00000000-0000-4000-8000-000000000009`, { headers: { Host: "localhost:5281", Origin: "http://localhost:5281" } });
  await once(ws, "open");
  ws.close();
});

const counter = "Could you do 50?"; // what the scripted brain says for a counter of 50

it("steers a live call: menu digits, a card, a tap spoken, a refused line kept silent, hang up with a summary", async () => {
  const { web, relay } = await liveCall("00000000-0000-4000-8000-000000000003");
  relay.send({ type: "prompt", voicePrompt: "Thank you for", lang: "en-US", last: false });
  relay.send({ type: "prompt", voicePrompt: "For billing, press 2.", lang: "en-US", last: true });
  await relay.until(has("sendDigits"));
  relay.send({ type: "dtmf", digit: "5" });
  relay.send({ type: "interrupt", utteranceUntilInterrupt: "Hi, this is", durationUntilInterruptMs: 460 });
  relay.send({ type: "prompt", voicePrompt: "I can offer $65 a month for 12 months.", lang: "en-US", last: true });
  await web.until(has("card"));

  web.send({ type: "tap", cardId: "offer-65", action: "accept" });
  await web.until(has("refused"));
  web.send({ type: "tap", cardId: "offer-65", action: "counter", value: 50 });
  await relay.until(has("text"));
  web.send({ type: "tap", cardId: "offer-65", action: "counter", value: 50 }); // a double tap: said once
  relay.send({ type: "prompt", voicePrompt: "To accept this offer, press 1.", last: true }); // not a menu
  await web.until((all) => all.filter((e) => e.type === "utterance" && e.speaker === "agent" && e.final).length === 3);
  await web.until((all) => all.filter((e) => e.type === "menu").length === 2);
  web.send({ type: "hangup" });
  await web.until(has("summary"));
  await relay.until(has("end"));

  expect(web.got.map((e) => (e.type === "state" ? `state:${e.state}` : e.type === "utterance" ? `${e.speaker}${e.final ? "" : "…"}` : e.type))).toEqual([
    "state:dialing",
    "line", // the welcome greeting, spoken by Twilio once the relay is up
    "agent…",
    "agent",
    "state:menu",
    "menu",
    "agent",
    "state:human",
    "fact",
    "card",
    "refused", // the refused line: its reason is shown on the card, nothing is spoken
    "line", // the tap, spoken once
    "agent", // "press 1" outside a phone menu: shown, but no keypad
    "menu",
    "state:ended",
    "summary",
  ]);
  expect(web.got.every((e) => typeof e.at === "number")).toBe(true);
  expect(web.got.find((e) => e.type === "menu")).toMatchObject({ step: "pressed 2 — billing" });
  expect(web.got.find((e) => e.type === "card")).toMatchObject({ id: "offer-65", openui: 'root = Offer("Internet 500", 65)' });
  expect(web.got.filter((e) => e.type === "fact").map((e) => e.type === "fact" && e.text)).toEqual(["Offer: $65/mo"]);
  // The refusal names its card, so the screen opens that card again with the reason.
  expect(web.got.find((e) => e.type === "refused")).toMatchObject({ cardId: "offer-65", reason: "Accepting needs a new contract, which is a red line" });
  expect(web.got.at(-1)).toMatchObject({ type: "summary", openui: expect.stringContaining("Summary(") });
  // The relay heard the digits, the tap's line and the hang-up; never the refused line, never our events.
  expect(relay.got).toEqual([
    { type: "sendDigits", digits: "2" },
    { type: "text", token: counter, last: true },
    { type: "end" },
  ]);
  // The interrupt cut Line's greeting down to what the other side heard.
  const transcript = brain.lineForTap.mock.calls[0]![1];
  expect(transcript[0]).toEqual({ speaker: "line", text: "Hi, this is" });
});

it("holds 3 s after a card nobody tapped, then keeps the line alive every 8 s until the tap", async () => {
  const { web, relay } = await liveCall("00000000-0000-4000-8000-000000000004");
  await web.until(has("utterance"));
  vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
  relay.send({ type: "prompt", voicePrompt: "I can offer $65 a month.", last: true });
  await web.until(has("card"));
  await vi.advanceTimersByTimeAsync(2999);
  expect(relay.got).toEqual([]);
  await vi.advanceTimersByTimeAsync(1);
  await relay.until(has("text"));
  expect(relay.got).toEqual([{ type: "text", token: stub.holdPhrase(), last: true }]);
  await vi.advanceTimersByTimeAsync(7999);
  expect(relay.got).toHaveLength(1);
  await vi.advanceTimersByTimeAsync(1);
  await relay.until((all) => all.length === 2);
  expect(relay.got[1]!).toMatchObject({ type: "text", token: expect.stringMatching(/^The customer is still deciding/) });
  web.send({ type: "tap", cardId: "offer-65", action: "counter", value: 50 });
  await relay.until((all) => all.length === 3);
  await vi.advanceTimersByTimeAsync(60_000);
  expect(relay.got.map((m) => (m as { token?: string }).token)).toEqual([stub.holdPhrase(), expect.any(String), counter]);
});

it("speaks an InfoRequest value once and keeps it masked on screen and in the transcript", async () => {
  const { web, relay } = await liveCall("00000000-0000-4000-8000-000000000011");
  relay.send({ type: "prompt", voicePrompt: "Can I get the account PIN?", last: true });
  await web.until(has("card"));
  web.send({ type: "tap", cardId: "pin-1", action: "send", value: "4471" });
  await relay.until(has("text"));
  expect(relay.got).toEqual([{ type: "text", token: "It's 4471.", last: true }]);
  // The business talks over it: Twilio reports what was heard so far, which holds the digits.
  relay.send({ type: "interrupt", utteranceUntilInterrupt: "It's 447", durationUntilInterruptMs: 900 });
  relay.send({ type: "prompt", voicePrompt: "Thanks, you are verified.", last: true });
  await web.until((all) => all.filter((e) => e.type === "utterance" && e.speaker === "agent").length === 2);
  expect(JSON.stringify(web.got)).not.toContain("4471");
  expect(web.got).toContainEqual(expect.objectContaining({ type: "utterance", speaker: "line", text: "It's ••••" }));
  expect(JSON.stringify(brain.hear.mock.calls.at(-1)![1])).not.toContain("447");
  expect(brain.hear.mock.calls.at(-1)![1]).toContainEqual({ speaker: "line", text: "It's ••••" });
});

it("says the hold phrase once when the brain throws, and the call goes on", async () => {
  const { web, relay } = await liveCall("00000000-0000-4000-8000-000000000012");
  relay.send({ type: "prompt", voicePrompt: "Sorry, rate limit test.", last: true });
  await relay.until(has("text"));
  relay.send({ type: "prompt", voicePrompt: "I can offer $60 a month.", last: true });
  await web.until(has("card"));
  expect(relay.got).toEqual([{ type: "text", token: stub.holdPhrase(), last: true }]);
  expect(web.got.filter((e) => e.type === "utterance" && e.speaker === "line").map((e) => e.type === "utterance" && e.text)).toEqual([
    stub.openingLine(mission),
    stub.holdPhrase(),
  ]);
});

it("hears the same words once more after the brain failed, so a slow model does not lose an offer", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  const { web, relay } = await liveCall("00000000-0000-4000-8000-00000000001a");
  relay.send({ type: "prompt", voicePrompt: "A slow model test: I can offer $61 a month.", last: true });
  await web.until(has("card"));
  await relay.until(has("text"));
  expect(web.got.find((e) => e.type === "card")).toMatchObject({ id: "offer-61" });
  expect(relay.got).toEqual([{ type: "text", token: stub.holdPhrase(), last: true }]); // the stall, once
  expect(brain.hear.mock.calls.filter(([, , said]) => said.includes("$61")).map(([, , , patient]) => Boolean(patient))).toEqual([false, true]);
});

it("survives an oversized message and a malformed request path", async () => {
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-000000000013");
  web.send({ type: "say", text: "x".repeat(70_000) });
  const raw = connect(Number(base.split(":")[1]), "127.0.0.1");
  raw.on("error", () => {});
  raw.end("GET //[ HTTP/1.1\r\nHost: x\r\nConnection: Upgrade\r\nUpgrade: websocket\r\n\r\n");
  const post = connect(Number(base.split(":")[1]), "127.0.0.1");
  post.on("error", () => {});
  post.end("POST //[ HTTP/1.1\r\nHost: x\r\nContent-Length: 0\r\n\r\n");
  await new Promise((resolve) => setTimeout(resolve, 200));
  const next = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-000000000014"); // the process is still up
  next.send({ type: "start", mission });
  await next.until(has("state"));
});

it("shows a refused call with Twilio's code, never its message", async () => {
  const error = vi.spyOn(console, "error").mockImplementation(() => {});
  twilioReply = { status: 400, body: { code: 21211, message: "The 'To' number +12125550147 is not valid on AC0001" } };
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-000000000015");
  web.send({ type: "start", mission });
  await web.until(has("summary"));
  expect(web.got[1]).toMatchObject({ type: "fact", text: "The call did not go through: Twilio answered 400 (code 21211)" });
  expect(JSON.stringify(web.got)).not.toMatch(/\+1212|AC0001/);
  error.mockRestore();
});

it("hangs up the call when the browser socket closes mid-call", async () => {
  const { web, relay } = await liveCall("00000000-0000-4000-8000-000000000016");
  await web.until(has("utterance"));
  web.close();
  await relay.until(has("end"));
});

it("takes the relay only for a UUID call whose TwiML Twilio fetched", async () => {
  const id = "00000000-0000-4000-8000-000000000017";
  const refused = async (path: string) => {
    const ws = new WebSocket(`ws://${base}${path}`);
    const [, res] = await once(ws, "unexpected-response");
    return res.statusCode;
  };
  expect(await refused("/ws/call/not-a-uuid")).toBe(404);
  const web = await socket<ServerEvent>(`/ws/call/${id}`);
  web.send({ type: "start", mission });
  await vi.waitFor(() => expect(dialed).toHaveLength(1));
  expect(await refused(`/relay/${id}`)).toBe(404); // dialed, not answered yet
  await twilioPost(`/twiml/${id}`, { CallSid: "CA0001" });
  const relay = new WebSocket(`ws://${base}/relay/${id}`);
  await once(relay, "open");
  expect(await refused(`/relay/${id}`)).toBe(404); // one relay per call
  relay.close();
});

it("signs like Twilio's documented example", () => {
  const params = new URLSearchParams({ CallSid: "CA1234567890ABCDE", Caller: "+12349013030", Digits: "1234", From: "+12349013030", To: "+18005551212" });
  expect(signature("12345", "https://mycompany.com/myapp.php?foo=1&bar=2", params)).toBe("0/KCTR6DLpKmkAf8muzZqo1nDgQ=");
});

it("ends with a summary when Twilio reports no answer", async () => {
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-000000000005");
  web.send({ type: "start", mission });
  await vi.waitFor(() => expect(dialed).toHaveLength(1));
  expect((await twilioPost("/status/00000000-0000-4000-8000-000000000005", { CallSid: "CA0001", CallStatus: "no-answer" })).status).toBe(204);
  await web.until(has("summary"));
  expect(web.got.map((e) => e.type)).toEqual(["state", "fact", "state", "summary"]);
  expect(web.got[1]).toMatchObject({ type: "fact", text: "The call ended: no-answer" });
  expect(web.got[2]).toMatchObject({ type: "state", state: "ended" });
  expect(dialed).toHaveLength(1); // nothing to hang up
});

it("cancels a call the user hangs up while it rings, and hangs up if Twilio still asks for TwiML", async () => {
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-000000000010");
  web.send({ type: "start", mission });
  await vi.waitFor(() => expect(dialed).toHaveLength(1));
  web.send({ type: "hangup" });
  await web.until(has("summary"));
  await vi.waitFor(() => expect(dialed).toHaveLength(2));
  expect(dialed[1]!.path).toBe("/2010-04-01/Accounts/AC0001/Calls/CA0001.json");
  expect(Object.fromEntries(dialed[1]!.form)).toEqual({ Status: "completed" });
  const res = await twilioPost("/twiml/00000000-0000-4000-8000-000000000010", { CallSid: "CA0001" });
  expect(await res.text()).toContain("<Hangup/>");
});

it("ends with a summary when the relay socket drops", async () => {
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-000000000006");
  web.send({ type: "start", mission });
  await vi.waitFor(() => expect(dialed).toHaveLength(1));
  await twilioPost("/twiml/00000000-0000-4000-8000-000000000006", { CallSid: "CA0001" });
  const relay = new WebSocket(`ws://${base}/relay/00000000-0000-4000-8000-000000000006`);
  await once(relay, "open");
  relay.close();
  await web.until(has("summary"));
  expect(web.got.at(-2)).toMatchObject({ type: "state", state: "ended" });
});

it("dials CALL_TO instead of the mission phone and records when CALL_RECORD=1, without logging the number", async () => {
  const log = vi.spyOn(console, "log").mockImplementation(() => {});
  Object.assign(env, { CALL_TO: "+15005550006", CALL_RECORD: "1" });
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-000000000007");
  web.send({ type: "start", mission });
  await vi.waitFor(() => expect(log).toHaveBeenCalledTimes(2));
  expect(Object.fromEntries(dialed[0]!.form)).toMatchObject({ To: "+15005550006", Record: "true", RecordingChannels: "dual" });
  const lines = log.mock.calls.map((args) => args.join(" "));
  expect(lines.join("\n")).not.toContain("+15005550006");
  expect(lines.some((l) => l.includes("CALL_TO"))).toBe(true);
  expect(lines.some((l) => l.includes("CA0001"))).toBe(true);
  log.mockRestore();
});

it("ends at once with the reason when Twilio is not configured", async () => {
  delete env.TWILIO_AUTH_TOKEN;
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-000000000008");
  web.send({ type: "start", mission });
  await web.until(has("summary"));
  expect(web.got[1]).toMatchObject({ type: "fact", text: "The call service is missing TWILIO_AUTH_TOKEN" });
  expect(dialed).toEqual([]);
});

it("runs a practice without Twilio: the operator answers each line Line says", async () => {
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-100000000001");
  web.send({ type: "start", practice: { company: "Brightwave", product: "Internet 500", price: 89, floor: 55, style: "firm" } });
  await web.until(has("card"));
  web.send({ type: "tap", cardId: "offer-89", action: "counter", value: 60 });
  await web.until((all) => all.filter((e) => e.type === "card").length === 2);
  web.send({ type: "hangup" });
  await web.until(has("summary"));
  expect(web.got.map((e) => (e.type === "utterance" ? `${e.speaker}: ${e.text}` : e.type === "state" ? `state:${e.state}` : e.type))).toEqual([
    "state:human",
    `line: ${stub.openingLine({ goal: "Lower the Internet 500 price from $89 a month", business: "Brightwave", customer: "a customer", redLines: [], facts: [] })}`,
    "agent: Thanks for calling Brightwave. I see Internet 500 at $89 a month. How can I help?",
    "fact",
    "card",
    "line: Could you do 60?",
    "agent: The best I can do is $79 a month.",
    "fact",
    "card",
    "state:ended",
    "summary",
  ]);
  expect(dialed).toEqual([]);
});
