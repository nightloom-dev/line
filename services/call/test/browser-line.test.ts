// The browser line (LINE_PHONE=browser): no Twilio, the call rings on /phone/calls and the page that
// answers opens /relay/:id itself. Stub brain, nothing beyond 127.0.0.1.
import { once } from "node:events";
import type { AddressInfo } from "node:net";
import { createServer, type Server } from "node:http";
import type { ServerEvent } from "@line/contract";
import { afterEach, expect, it } from "vitest";
import WebSocket from "ws";
import * as brain from "./stub-brain.ts";
import { createCallServer } from "../src/index.ts";

const mission = { goal: "Lower the internet bill", business: "Brightwave Internet", customer: "Alex Rivera", redLines: [], facts: [], phone: "+12125550147" };
const id = "00000000-0000-4000-8000-200000000001";
let call: Server;
let base: string;

async function serve(env: NodeJS.ProcessEnv) {
  call = createCallServer({ brain, env });
  call.listen(0, "127.0.0.1");
  await once(call, "listening");
  base = `127.0.0.1:${(call.address() as AddressInfo).port}`;
}
afterEach(() => {
  call.closeAllConnections();
  call.close();
});

/** A socket that keeps every JSON message it gets; `next` waits for one of a type. */
async function socket<T extends { type: string }>(path: string) {
  const ws = new WebSocket(`ws://${base}${path}`);
  const got: T[] = [];
  let wake = () => {};
  ws.on("message", (data) => (got.push(JSON.parse(String(data))), wake()));
  await once(ws, "open");
  return {
    got,
    send: (message: object) => ws.send(JSON.stringify(message)),
    async next(type: string) {
      while (!got.some((m) => m.type === type)) await new Promise<void>((resolve) => (wake = resolve));
      return got.find((m) => m.type === type)!;
    },
  };
}

/** The phone page's event stream: resolves with each event in turn. */
async function phone() {
  const res = await fetch(`http://${base}/phone/calls`);
  const reader = res.body!.pipeThrough(new TextDecoderStream()).getReader();
  let buffer = "";
  return async () => {
    while (!buffer.includes("\n\n")) buffer += (await reader.read()).value ?? "";
    const [event, ...rest] = buffer.split("\n\n");
    buffer = rest.join("\n\n");
    return JSON.parse(event!.replace(/^data: /, ""));
  };
}

it("rings the phone page, then runs the call over the relay the page opens", async () => {
  await serve({ LINE_PHONE: "browser" });
  const page = await fetch(`http://${base}/phone`);
  expect(page.status).toBe(200);
  expect(await page.text()).toContain("/phone/calls");

  const event = await phone();
  const web = await socket<ServerEvent>(`/ws/call/${id}`);
  web.send({ type: "start", mission });
  expect(await event()).toEqual({ type: "ring", id, greeting: brain.openingLine(mission), voice: false });

  const relay = await socket<{ type: string; token?: string }>(`/relay/${id}`);
  relay.send({ type: "setup", callSid: "browser-line" });
  // Answered by a person: no menu or hold music to wait out.
  await expect.poll(() => web.got.flatMap((m) => (m.type === "state" ? [m.state] : []))).toEqual(["dialing", "human"]);
  relay.send({ type: "prompt", voicePrompt: "I can offer $70 a month.", last: true });
  const card = (await web.next("card")) as Extract<ServerEvent, { type: "card" }>;
  web.send({ type: "tap", cardId: card.id, action: "counter", value: 55 });
  expect((await relay.next("text")).token).toMatch(/55/);

  web.send({ type: "hangup" });
  await relay.next("end");
  await web.next("summary");
});

it("shows a call already ringing to a phone page opened late, and tells it when the caller hangs up", async () => {
  await serve({ LINE_PHONE: "browser" });
  const web = await socket<ServerEvent>(`/ws/call/${id}`);
  web.send({ type: "start", mission });
  await web.next("state");
  const event = await phone();
  expect(await event()).toMatchObject({ type: "ring", id });
  web.send({ type: "hangup" });
  expect(await event()).toEqual({ type: "over", id });
});

it("has no phone page unless LINE_PHONE=browser, and none for another site", async () => {
  await serve({});
  expect((await fetch(`http://${base}/phone`)).status).toBe(404);
  call.closeAllConnections();
  call.close();
  await serve({ LINE_PHONE: "browser" });
  expect((await fetch(`http://${base}/phone`, { headers: { Origin: "https://elsewhere.example" } })).status).toBe(404);
  expect((await fetch(`http://${base}/phone/calls`, { headers: { "CF-Connecting-IP": "203.0.113.7" } })).status).toBe(404);
  // A frame or a no-cors request from another site carries no Origin, but the browser marks it.
  expect((await fetch(`http://${base}/phone`, { headers: { "Sec-Fetch-Site": "cross-site" } })).status).toBe(404);
  expect((await fetch(`http://${base}/phone`, { headers: { "Sec-Fetch-Site": "same-origin" } })).status).toBe(200);
});

it("lets only this machine answer: the relay of a ringing call is refused to another site, and one answer stops the ring", async () => {
  await serve({ LINE_PHONE: "browser" });
  const event = await phone();
  const web = await socket<ServerEvent>(`/ws/call/${id}`);
  web.send({ type: "start", mission });
  expect(await event()).toMatchObject({ type: "ring", id });

  for (const headers of [{ Origin: "https://elsewhere.example" }, { "CF-Connecting-IP": "203.0.113.7" }, { Host: "elsewhere.example" }]) {
    const refused = new WebSocket(`ws://${base}/relay/${id}`, { headers });
    const [, res] = (await once(refused, "unexpected-response")) as [unknown, { statusCode: number }];
    expect(res.statusCode).toBe(404);
  }
  await socket<{ type: string }>(`/relay/${id}`);
  expect(await event()).toEqual({ type: "over", id }); // a second phone page would stop showing the call
});

it("voices the lines it sent to the phone page, by call id, and no other text", async () => {
  const asked: { url?: string; key?: string | string[]; text: string }[] = [];
  const elevenLabs = createServer(async (req, res) => {
    let raw = "";
    for await (const chunk of req) raw += chunk;
    asked.push({ url: req.url, key: req.headers["xi-api-key"], text: JSON.parse(raw).text });
    res.writeHead(200, { "Content-Type": "audio/mpeg" }).end("mp3 bytes");
  });
  elevenLabs.listen(0, "127.0.0.1");
  await once(elevenLabs, "listening");
  await serve({ LINE_PHONE: "browser", ELEVENLABS_API_KEY: "el-key", ELEVENLABS_API_URL: `http://127.0.0.1:${(elevenLabs.address() as AddressInfo).port}` });

  const event = await phone();
  const web = await socket<ServerEvent>(`/ws/call/${id}`);
  web.send({ type: "start", mission });
  expect(await event()).toMatchObject({ type: "ring", id, voice: true });
  const relay = await socket<{ type: string }>(`/relay/${id}`);
  relay.send({ type: "setup", callSid: "browser-line" });

  const greeting = await fetch(`http://${base}/phone/voice/${id}/0`);
  expect([greeting.status, greeting.headers.get("content-type"), await greeting.text()]).toEqual([200, "audio/mpeg", "mp3 bytes"]);
  expect(asked).toEqual([{ url: expect.stringMatching(/^\/v1\/text-to-speech\/\w+\/stream\?/), key: "el-key", text: brain.openingLine(mission) }]);

  // Not a line of this call, not this call, not this machine: nothing is voiced.
  expect((await fetch(`http://${base}/phone/voice/${id}/1`)).status).toBe(404);
  expect((await fetch(`http://${base}/phone/voice/00000000-0000-4000-8000-200000000009/0`)).status).toBe(404);
  expect((await fetch(`http://${base}/phone/voice/${id}/0`, { headers: { Origin: "https://elsewhere.example" } })).status).toBe(404);
  expect(asked).toHaveLength(1);
  // A line is voiced twice at most: each time is a paid request.
  expect((await fetch(`http://${base}/phone/voice/${id}/0`)).status).toBe(200);
  expect((await fetch(`http://${base}/phone/voice/${id}/0`)).status).toBe(404);
  expect(asked).toHaveLength(2);
  elevenLabs.close();
});
