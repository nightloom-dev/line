// The Retell line (LINE_PHONE=retell) and public mode against fakes: Retell's REST API and a stand-in for the
// LLM socket Retell opens at /retell/llm/:callId. Nothing beyond 127.0.0.1.
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import type { ServerEvent } from "@line/contract";
import { afterEach, beforeEach, expect, it } from "vitest";
import WebSocket from "ws";
import * as stub from "./stub-brain.ts";
import { createCallServer } from "../src/index.ts";
import { dialable } from "../src/public.ts";

const mission = { goal: "Lower the internet bill", business: "Brightwave Internet", customer: "Alex Rivera", redLines: [], facts: [], phone: "+12125550147" };
const site = "https://line.example";

let call: Server;
let retell: Server;
let base: string;
let env: NodeJS.ProcessEnv;
let requests: { method?: string; path?: string; auth?: string; body: Record<string, unknown> }[];
let callStatus: string;

async function listen(server: Server) {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
}

beforeEach(async () => {
  [requests, callStatus] = [[], "registered"];
  let calls = 0;
  retell = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    requests.push({ method: req.method, path: req.url, auth: req.headers.authorization, body: raw ? JSON.parse(raw) : {} });
    if (req.url === "/v2/create-phone-call") return void res.writeHead(201).end(JSON.stringify({ call_id: `call_${++calls}abc`, call_status: "registered" }));
    if (req.url?.startsWith("/v2/get-call/")) return void res.writeHead(200).end(JSON.stringify({ call_status: callStatus, disconnection_reason: "dial_no_answer" }));
    res.writeHead(204).end();
  });
  env = {
    LINE_PHONE: "retell",
    RETELL_API_KEY: "key_fake",
    RETELL_FROM_NUMBER: "+14155550100",
    RETELL_AGENT_ID: "agent_fake",
    RETELL_API_URL: `http://${await listen(retell)}`,
  };
});

afterEach(() => {
  for (const server of [call, retell]) {
    server.closeAllConnections();
    server.close();
  }
});

const start = async (extra: NodeJS.ProcessEnv = {}, brain: typeof stub = stub) => {
  call = createCallServer({ brain, env: { ...env, ...extra }, holdMs: 60_000 });
  base = await listen(call);
};

/** A socket that keeps every JSON message it gets; `until` waits for a condition on them. */
async function socket<T>(path: string, headers: Record<string, string> = {}) {
  const ws = new WebSocket(`ws://${base}${path}`, { headers });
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
type RetellOut = { response_type: string; response_id?: number; interrupt_id?: number; content?: string; end_call?: boolean; no_interruption_allowed?: boolean; timestamp?: number };
const until = async (done: () => unknown) => {
  while (!done()) await new Promise((resolve) => setTimeout(resolve, 5));
};
const refusedWith = async (path: string, headers: Record<string, string> = {}) => {
  const ws = new WebSocket(`ws://${base}${path}`, { headers });
  const [, res] = await once(ws, "unexpected-response");
  return res.statusCode;
};

it("places the call through Retell and steers it over the LLM socket: greeting, turns, taps, hang-up", async () => {
  await start();
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-500000000001");
  web.send({ type: "start", mission });
  await until(() => requests.length === 1);
  expect(requests[0]).toEqual({
    method: "POST",
    path: "/v2/create-phone-call",
    auth: "Bearer key_fake",
    body: { from_number: "+14155550100", to_number: mission.phone, override_agent_id: "agent_fake" },
  });
  // Only the call we placed gets the LLM socket, once.
  expect(await refusedWith("/retell/llm/call_9abc")).toBe(404);
  const agent = await socket<RetellOut>("/retell/llm/call_1abc");
  expect(await refusedWith("/retell/llm/call_1abc")).toBe(404);

  // The socket opens while it rings: config, an empty begin message (Line waits), and a reminder after 4 s of silence.
  await agent.until((all) => all.length >= 3);
  expect(agent.got).toEqual([
    { response_type: "config", config: { auto_reconnect: true, call_details: false } },
    { response_type: "response", response_id: 0, content: "", content_complete: true },
    { response_type: "update_agent", agent_config: { reminder_trigger_ms: 4000, reminder_max_count: 1 } },
  ]);
  expect(web.got.filter((e) => e.type === "utterance")).toEqual([]); // nothing said into the ringing
  expect(web.got.at(-1)).toMatchObject({ type: "state", state: "dialing" });
  // Their first words get the greeting, which they cannot talk away.
  agent.send({ interaction_type: "response_required", response_id: 1, transcript: [{ role: "user", content: "Hello?" }] });
  await agent.until((all) => all.some((m) => m.response_id === 1));
  expect(agent.got.at(-1)).toEqual({ response_type: "response", response_id: 1, content: stub.openingLine(mission), content_complete: true, no_interruption_allowed: true });
  expect(web.got.filter((e) => e.type === "utterance").map((e) => (e as { text: string }).text)).toEqual(["Hello?", stub.openingLine(mission)]);
  agent.send({ interaction_type: "ping_pong", timestamp: 1234 });
  await agent.until((all) => all.some((m) => m.response_type === "ping_pong"));
  expect(agent.got.at(-1)).toEqual({ response_type: "ping_pong", timestamp: 1234 });

  // The other side's turn: a caption while it talks, then the finished turn becomes a card.
  const greeting = { role: "agent", content: stub.openingLine(mission) };
  const hello = { role: "user", content: "Hello?" };
  agent.send({ interaction_type: "update_only", transcript: [hello, greeting, { role: "user", content: "I can offer" }] });
  const offer = [hello, greeting, { role: "user", content: "I can offer $65 a month." }];
  agent.send({ interaction_type: "response_required", response_id: 2, transcript: offer });
  await web.until((all) => all.some((e) => e.type === "card"));
  expect(web.got).toContainEqual(expect.objectContaining({ type: "utterance", speaker: "agent", text: "I can offer", final: false }));
  expect(web.got).toContainEqual(expect.objectContaining({ type: "utterance", speaker: "agent", text: "I can offer $65 a month.", final: true }));
  const card = web.got.find((e) => e.type === "card") as Extract<ServerEvent, { type: "card" }>;

  // A tap answers the open request; the next line has none open, so Retell says it at once.
  web.send({ type: "tap", cardId: card.id, action: "counter", value: 50 });
  await agent.until((all) => all.some((m) => m.response_id === 2));
  expect(agent.got.at(-1)).toEqual({ response_type: "response", response_id: 2, content: "Could you do 50 dollars a month?", content_complete: true });
  web.send({ type: "say", text: "And no new contract, please." });
  await agent.until((all) => all.some((m) => m.response_type === "agent_interrupt"));
  expect(agent.got.at(-1)).toEqual({ response_type: "agent_interrupt", interrupt_id: 1, content: "And no new contract, please.", content_complete: true });

  // A turn Retell extends in the same entry reaches the session as only what is new.
  agent.send({ interaction_type: "response_required", response_id: 3, transcript: [...offer.slice(0, 2), { role: "user", content: "I can offer $65 a month. Or $58." }] });
  await web.until((all) => all.some((e) => e.type === "utterance" && e.text === "Or $58."));

  web.send({ type: "hangup" });
  await agent.until((all) => all.some((m) => m.end_call));
  expect(agent.got.at(-1)).toEqual({ response_type: "response", response_id: 3, content: "", content_complete: true, end_call: true });
  await web.until((all) => all.some((e) => e.type === "summary"));
  expect(requests.map((r) => r.path)).toEqual(["/v2/create-phone-call"]); // answered: hung up over the socket, not REST
});

it("answers every turn that gets no card, and re-introduces Line to someone new; takes corrected entries by words", async () => {
  await start();
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-500000000004");
  web.send({ type: "start", mission: { ...mission, target: 55, redLines: ["No new contract"] } });
  await until(() => requests.length === 1);
  const agent = await socket<RetellOut>("/retell/llm/call_1abc");
  await agent.until((all) => all.length >= 3);
  const greeted = { role: "agent", content: stub.openingLine(mission) };
  const said = (id: number, content: string) =>
    agent.send({ interaction_type: "response_required", response_id: id, transcript: [{ role: "user", content }, ...(id > 1 ? [greeted] : [])] });
  // Their first words get the greeting, not a reply.
  said(1, "BrightBio. This is Sam.");
  await agent.until((all) => all.some((m) => m.response_id === 1));
  expect(agent.got.at(-1)!.content).toBe(stub.openingLine(mission));
  // Retell corrects the first words while it extends the entry: only the words after them are new. The stub brain
  // says what it is asked to; a turn with no card is answered, toward the goal.
  said(2, "BrightWave. This is Sam. How can I help you today?");
  await agent.until((all) => all.some((m) => m.response_id === 2));
  expect(agent.got.at(-1)!.content).toMatch(/^Answer what they just said .*\(Lower the internet bill, \$55 a month, No new contract\)/);
  expect(web.got.filter((e) => e.type === "utterance" && e.speaker === "agent").map((e) => (e as { text: string }).text)).toEqual([
    "BrightBio. This is Sam.",
    "How can I help you today?",
  ]);
  // Someone new: who is calling, for whom, what for and where things stand, without a tap.
  said(3, "BrightWave. This is Sam. How can I help you today? I can offer $70 a month.");
  await web.until((all) => all.some((e) => e.type === "card"));
  said(4, "BrightWave. This is Sam. How can I help you today? I can offer $70 a month. Hi, this is Dana from the loyalty team.");
  // At once, from the words alone: no model between their words and Line's.
  await agent.until((all) => all.some((m) => m.response_id === 4));
  expect(agent.got.at(-1)!.content).toBe(
    "Hi Dana, this is an AI assistant calling on behalf of Alex Rivera. This call may be recorded. Alex would like to lower the internet bill, ideally $55 a month, no new contract. So far: Offered $70 a month.",
  );
  // The same name again is not someone new: an ordinary answer.
  said(5, "BrightWave. This is Sam. How can I help you today? I can offer $70 a month. Hi, this is Dana from the loyalty team. Yes, this is Dana.");
  await agent.until((all) => all.some((m) => m.response_id === 5));
  expect(agent.got.at(-1)!.content).toMatch(/^Answer what they just said/);
  expect(agent.got.filter((m) => /^Hi Dana/.test(m.content ?? ""))).toHaveLength(1);
});

it("a transfer: waits quietly, closes the old card for the new person, introduces Line, and never says a stale tap", async () => {
  await start();
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-500000000007");
  web.send({ type: "start", mission: { ...mission, target: 55 } });
  await until(() => requests.length === 1);
  const agent = await socket<RetellOut>("/retell/llm/call_1abc");
  await agent.until((all) => all.length >= 3);
  const turns: string[] = [];
  const said = (id: number, content: string) => {
    turns.push(content);
    const transcript = turns.map((t) => ({ role: "user", content: t }));
    if (id > 1) transcript.splice(1, 0, { role: "agent", content: stub.openingLine(mission) });
    agent.send({ interaction_type: "response_required", response_id: id, transcript });
  };
  said(1, "Hello?");
  await agent.until((all) => all.some((m) => m.response_id === 1));
  said(2, "I can offer $65 a month.");
  await web.until((all) => all.some((e) => e.type === "card"));
  const card = web.got.find((e) => e.type === "card") as Extract<ServerEvent, { type: "card" }>;
  const spoken = () => agent.got.filter((m) => m.response_type === "response" || m.response_type === "agent_interrupt").length;
  const before = spoken();

  // An announced transfer: Line says nothing and holds no phrase while it waits.
  said(3, "I can't go lower. Let me transfer you to our loyalty team. One moment.");
  await web.until((all) => all.some((e) => e.type === "state" && e.state === "hold"));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(spoken()).toBe(before);

  // Someone new with a direct question: the old card is closed, and Line answers at once with who it is.
  said(4, "Hi. This is Jordan from loyalty team. Who am I speaking with?");
  await agent.until((all) => all.some((m) => m.response_id === 4));
  expect(web.got).toContainEqual(expect.objectContaining({ type: "withdrawn", cardId: card.id }));
  expect(agent.got.at(-1)!.content).toBe(
    "Hi Jordan, this is an AI assistant calling on behalf of Alex Rivera. This call may be recorded. Alex would like to lower the internet bill, ideally $55 a month. So far: Offered $65 a month.",
  );
  // "Hello?" into a silence: answered at once.
  said(5, "Hello?");
  await agent.until((all) => all.some((m) => m.response_id === 5));
  expect(agent.got.at(-1)!.content).toBe("Yes, I'm still here. Alex would like to lower the internet bill, ideally $55 a month.");

  // A tap on the closed card is never spoken.
  const after = spoken();
  web.send({ type: "tap", cardId: card.id, action: "counter", value: 50 });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(spoken()).toBe(after);
});

it("says one line per turn: a reply still being prepared is dropped once Line says something else", async () => {
  let release = () => {};
  const slow = new Promise<void>((resolve) => (release = resolve));
  await start({}, { ...stub, lineForSay: async (m, t, text) => (/^Answer what/.test(text) && (await slow), stub.lineForSay(m, t, text)) });
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-500000000005");
  web.send({ type: "start", mission });
  await until(() => requests.length === 1);
  const agent = await socket<RetellOut>("/retell/llm/call_1abc");
  await agent.until((all) => all.length >= 3);
  agent.send({ interaction_type: "response_required", response_id: 1, transcript: [{ role: "user", content: "Hello?" }] });
  await agent.until((all) => all.some((m) => m.response_id === 1));
  agent.send({
    interaction_type: "response_required",
    response_id: 2,
    transcript: [{ role: "user", content: "Hello? How can I help you today?" }, { role: "agent", content: stub.openingLine(mission) }],
  });
  await web.until((all) => all.some((e) => e.type === "utterance" && e.text === "How can I help you today?"));
  web.send({ type: "say", text: "I'd like to lower my bill." });
  await agent.until((all) => all.some((m) => m.response_id === 2));
  release();
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(agent.got.filter((m) => m.response_type === "response" || m.response_type === "agent_interrupt").map((m) => m.content)).toEqual([
    "",
    stub.openingLine(mission),
    "I'd like to lower my bill.",
  ]);
});

it("says the greeting first even when the first turn comes in two parts and Retell drops the first answer", async () => {
  await start();
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-500000000008");
  web.send({ type: "start", mission });
  await until(() => requests.length === 1);
  const agent = await socket<RetellOut>("/retell/llm/call_1abc");
  await agent.until((all) => all.length >= 3);
  const lines = () => agent.got.filter((m) => m.content).map((m) => `${m.response_id}: ${m.content}`);
  // Retell ends the turn early; the greeting answers it, but they keep talking and Retell drops that answer.
  agent.send({ interaction_type: "response_required", response_id: 1, transcript: [{ role: "user", content: "BrightWave billing. This" }] });
  await agent.until((all) => all.some((m) => m.response_id === 1));
  // The rest of their sentence: still no greeting in Retell's transcript, so the greeting again, and nothing else.
  agent.send({ interaction_type: "response_required", response_id: 2, transcript: [{ role: "user", content: "BrightWave billing. This is Sam. How can I help you?" }] });
  await agent.until((all) => all.some((m) => m.response_id === 2));
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(lines()).toEqual([`1: ${stub.openingLine(mission)}`, `2: ${stub.openingLine(mission)}`]);
  expect(agent.got.find((m) => m.response_id === 2)).toMatchObject({ no_interruption_allowed: true });
  // Once Retell shows it said, Line goes on as usual.
  const greeted = [{ role: "user", content: "BrightWave billing. This is Sam. How can I help you?" }, { role: "agent", content: stub.openingLine(mission) }];
  agent.send({ interaction_type: "update_only", transcript: greeted });
  agent.send({ interaction_type: "response_required", response_id: 3, transcript: [...greeted, { role: "user", content: "Sure, what's the account name?" }] });
  await agent.until((all) => all.some((m) => m.response_id === 3));
  expect(agent.got.find((m) => m.response_id === 3)!.content).toMatch(/^Answer what they just said/);
});

it("greets someone who answers and stays silent, when Retell reports the silence", async () => {
  await start();
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-500000000006");
  web.send({ type: "start", mission });
  await until(() => requests.length === 1);
  const agent = await socket<RetellOut>("/retell/llm/call_1abc");
  await agent.until((all) => all.length >= 3);
  agent.send({ interaction_type: "reminder_required", response_id: 1, transcript: [] });
  await agent.until((all) => all.some((m) => m.response_id === 1));
  expect(agent.got.at(-1)).toEqual({ response_type: "response", response_id: 1, content: stub.openingLine(mission), content_complete: true, no_interruption_allowed: true });
  expect(web.got).toContainEqual(expect.objectContaining({ type: "state", state: "human" }));
  // Later silences do not repeat it.
  agent.send({ interaction_type: "reminder_required", response_id: 2, transcript: [{ role: "agent", content: stub.openingLine(mission) }] });
  await new Promise((resolve) => setTimeout(resolve, 50));
  expect(agent.got.filter((m) => m.content === stub.openingLine(mission))).toHaveLength(1);
});

it("stops a call that is still ringing, and ends one Retell reports as never answered", async () => {
  await start();
  const web = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-500000000002");
  web.send({ type: "start", mission });
  await until(() => requests.length === 1);
  web.send({ type: "hangup" });
  await until(() => requests.length === 2);
  expect(requests[1]).toMatchObject({ method: "POST", path: "/v2/stop-call/call_1abc", auth: "Bearer key_fake" });

  callStatus = "not_connected";
  const second = await socket<ServerEvent>("/ws/call/00000000-0000-4000-8000-500000000003");
  second.send({ type: "start", mission });
  await second.until((all) => all.some((e) => e.type === "summary"));
  expect(second.got).toContainEqual(expect.objectContaining({ type: "fact", text: "The call ended: dial no answer" }));
  expect(requests.at(-1)).toMatchObject({ method: "GET", path: "/v2/get-call/call_2abc" });
}, 10_000);

it("public mode: the site's origin may start calls, within limits, to +1 numbers only, never CALL_TO", async () => {
  await start({ PUBLIC_ORIGIN: site, CALL_TO: "+380000000000", LIVE_CALLS_PER_IP_HOUR: "1" });
  let n = 0;
  const id = () => `/ws/call/00000000-0000-4000-8000-6000000000${String(++n).padStart(2, "0")}`;
  const visitor = (ip: string) => ({ Host: "line.example", Origin: site, "X-Forwarded-For": `${ip}, 10.0.0.1` });
  expect(await refusedWith(id(), { Host: "line.example", Origin: "https://evil.example" })).toBe(404);

  const refusal = async (headers: Record<string, string>, start: object) => {
    const web = await socket<ServerEvent>(id(), headers);
    web.send({ type: "start", ...start });
    await web.until((all) => all.length > 0 || web.ws.readyState === web.ws.CLOSED);
    return (web.got.find((e) => e.type === "error") as { message: string } | undefined)?.message;
  };
  expect(await refusal(visitor("203.0.113.1"), { mission: { ...mission, phone: "+380441234567" } })).toMatch(/US and Canada/);
  expect(await refusal(visitor("203.0.113.1"), { mission: { ...mission, phone: "+12125550147" } })).toMatch(/fictional/);
  expect(requests).toEqual([]);

  const web = await socket<ServerEvent>(id(), visitor("203.0.113.1"));
  web.send({ type: "start", mission: { ...mission, phone: "+16175551234" } });
  await until(() => requests.length === 1);
  expect(requests[0]!.body.to_number).toBe("+16175551234"); // the visitor's number, not CALL_TO
  // One live call an hour for this visitor here; another visitor still gets through.
  expect(await refusal(visitor("203.0.113.1"), { mission: { ...mission, phone: "+16175551235" } })).toMatch(/most live calls/);
  const other = await socket<ServerEvent>(id(), visitor("198.51.100.7"));
  other.send({ type: "start", mission: { ...mission, phone: "+16175551235" } });
  await until(() => requests.length === 2);
  // Three sessions at once at most.
  const third = await socket<ServerEvent>(id(), visitor("198.51.100.8"));
  third.send({ type: "start", practice: { company: "Brightwave", product: "Internet 500", price: 89, floor: 55, style: "firm" } });
  await third.until((all) => all.some((e) => e.type === "utterance"));
  expect(await refusal(visitor("198.51.100.9"), { practice: { company: "B", product: "P", price: 89, floor: 55, style: "firm" } })).toMatch(/busy/);
});

it("dials only real-looking US and Canada numbers in public mode", () => {
  expect(dialable("+14163921234")).toBeUndefined();
  expect(dialable("+12125550100")).toMatch(/fictional/);
  expect(dialable("+447911123456")).toMatch(/US and Canada/);
  expect(dialable("+11234567890")).toMatch(/US and Canada/); // area codes never start with 1
});
