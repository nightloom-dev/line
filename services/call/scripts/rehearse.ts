// A whole call rehearsed against the real brain (the model, ANTHROPIC_API_KEY from .env) over a stand-in Retell:
// no phone and no Retell account. The other side speaks a fixed script with realistic gaps, the user taps cards,
// and it prints how fast Line answered each turn, then checks the call. Exit code 1 when a check fails.
//   npm run rehearse -w @line/call
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { WebSocket } from "ws";
import { openingLine } from "@line/brain";
import { createCallServer } from "../src/index.ts";

const mission = {
  goal: "Lower the internet bill",
  business: "Brightwave Internet",
  customer: "Alex Rivera",
  target: 55,
  redLines: ["No new contract", "Keep 500 Mbps or faster", "No TV or phone bundle"],
  facts: [
    "Internet 500 at $89/mo, Promo ended Oct 31",
    "Cascade Fiber sells 500 Mbps for $45/mo at this address, no contract.",
    "4 customers in the last 3 months got $50–55/mo from the loyalty team after asking to cancel.",
  ],
  phone: "+16175551234",
};

type Step =
  | { say: string; expect: "answer" | "silent"; tap?: { price: number; action: string; value?: number } }
  | { wait: number };
const script: Step[] = [
  { say: "BrightWave billing. This is Sam. How can I help you?", expect: "answer" },
  { say: "I can do seventy a month, but needs a two year contract.", expect: "answer", tap: { price: 70, action: "leverage" } },
  { say: "Okay, I can do sixty-five a month with no contract.", expect: "answer", tap: { price: 65, action: "counter", value: 55 } },
  { say: "I can't go lower. Let me transfer you to our loyalty team. One moment.", expect: "silent" },
  { wait: 5_000 }, // hold music, after the 6 s the transfer turn is watched for silence
  { say: "Hi. This is Jordan. Who am I speaking with?", expect: "answer" },
  { say: "Hello?", expect: "answer" },
  { say: "Okay. I can do fifty-five a month, no contract, same 500 megabit speed.", expect: "answer", tap: { price: 55, action: "accept" } },
  { say: "Done. Your confirmation number is B W 4 4 7 9.", expect: "answer" },
  { say: "Anything else I can help with? Have a nice day.", expect: "answer" },
];

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const listen = async (server: Server) => {
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  return `127.0.0.1:${(server.address() as AddressInfo).port}`;
};
const words = (text: string) => text.split(/\s+/).filter(Boolean).length;

// Retell's REST API, stood in: the call is placed and stays ongoing.
const retell = createServer((req, res) => {
  req.resume();
  if (req.url === "/v2/create-phone-call") return void res.writeHead(201).end(JSON.stringify({ call_id: "call_rehearsal", call_status: "registered" }));
  if (req.url?.startsWith("/v2/get-call/")) return void res.writeHead(200).end(JSON.stringify({ call_status: "ongoing" }));
  res.writeHead(204).end();
});
const env: NodeJS.ProcessEnv = {
  ...process.env,
  LINE_PHONE: "retell",
  RETELL_API_KEY: "key_rehearsal",
  RETELL_FROM_NUMBER: "+14155550100",
  RETELL_AGENT_ID: "agent_rehearsal",
  RETELL_API_URL: `http://${await listen(retell)}`,
};
delete env.CALL_TO;
delete env.PUBLIC_ORIGIN;
if (!env.ANTHROPIC_API_KEY) throw new Error("ANTHROPIC_API_KEY is not set: the rehearsal uses the real brain");
const call = createCallServer({ env });
const base = await listen(call);

// The screen.
type Event = { type: string; at: number; [k: string]: unknown };
const events: Event[] = [];
const web = new WebSocket(`ws://${base}/ws/call/${randomUUID()}`);
web.on("message", (data) => events.push({ ...JSON.parse(String(data)), at: Date.now() }));
await once(web, "open");
web.send(JSON.stringify({ type: "start", mission }));

// Retell's LLM socket, stood in: it keeps the transcript the way Retell does, and an answer to a request it
// no longer waits for (a newer one came) is never spoken.
await sleep(300);
const agent = new WebSocket(`ws://${base}/retell/llm/call_rehearsal`);
await once(agent, "open");
const transcript: { role: "user" | "agent"; content: string }[] = [];
const lines: { at: number; text: string }[] = [];
let request = 0;
agent.on("message", (data) => {
  const m = JSON.parse(String(data));
  const spoken = (m.response_type === "response" && m.response_id === request && request > 0) || m.response_type === "agent_interrupt";
  if (spoken && m.content) {
    transcript.push({ role: "agent", content: m.content });
    lines.push({ at: Date.now(), text: m.content });
  }
});
const send = (message: object) => agent.send(JSON.stringify(message));

/** The other side says `text`: partial captions as the words come, then the finished turn. */
async function speak(text: string) {
  const all = text.split(/\s+/);
  for (let i = 1; i <= all.length; i++) {
    await sleep(280);
    if (i % 3 === 0) send({ interaction_type: "update_only", transcript: [...transcript, { role: "user", content: all.slice(0, i).join(" ") }] });
  }
  transcript.push({ role: "user", content: text });
  send({ interaction_type: "response_required", response_id: ++request, transcript });
  return Date.now();
}
/** Line's first answer since `since`: a line into the call, or a card on the screen. */
async function answer(since: number, within: number) {
  for (const end = since + within; Date.now() < end; await sleep(20)) {
    const line = lines.find((l) => l.at >= since);
    const card = events.find((e) => e.type === "card" && e.at >= since);
    if (line || card) return line && (!card || line.at <= card.at) ? { at: line.at, what: `says "${line.text}"` } : { at: card!.at, what: `shows ${String(card!.openui).replace(/^root = /, "").slice(0, 60)}`, card };
  }
}
/** Time for Line to say its last line out loud, then a beat. */
const heard = () => sleep(Math.max(0, (lines.at(-1)?.at ?? 0) + words(lines.at(-1)?.text ?? "") * 370 + 800 - Date.now()));
const args = (openui: string) => JSON.parse(`[${openui.replace(/^root = \w+\(/, "").replace(/\)\s*$/, "")}]`) as unknown[];

const rows: string[] = [];
const failures: string[] = [];
for (const step of script) {
  if ("wait" in step) {
    await sleep(step.wait);
    continue;
  }
  const since = await speak(step.say);
  const got = await answer(since, 6_000);
  const ms = got ? got.at - since : undefined;
  rows.push(`${step.say.slice(0, 34).padEnd(34)} ${ms === undefined ? "  —  " : `${(ms / 1000).toFixed(1)}s`.padStart(5)}  ${got?.what ?? "(silent)"}`);
  if (step.expect === "silent" && got) failures.push(`"${step.say}" should get silence (a transfer), got ${got.what}`);
  if (step.expect === "answer" && (ms === undefined || ms > 3000)) failures.push(`"${step.say}" answered in ${ms ?? "never"} ms`);
  if (step.tap) {
    const card = [...events].reverse().find((e) => e.type === "card" && args(String(e.openui))[1] === step.tap!.price);
    if (!card) {
      failures.push(`no card at $${step.tap.price} to ${step.tap.action}`);
      continue;
    }
    await sleep(1500); // the user reads the card
    const tapped = Date.now();
    web.send(JSON.stringify({ type: "tap", cardId: card.id, action: step.tap.action, ...(step.tap.value !== undefined && { value: step.tap.value }) }));
    const line = await answer(tapped, 4000);
    rows.push(`${`  tap ${step.tap.action} on $${step.tap.price}`.padEnd(34)} ${line ? `${((line.at - tapped) / 1000).toFixed(1)}s`.padStart(5) : "  —  "}  ${line?.what ?? "(nothing said)"}`);
    if (!line?.what.startsWith("says")) failures.push(`tap ${step.tap.action} on $${step.tap.price} was not spoken`);
  }
  await heard();
}
agent.close(); // the owner hangs up
for (const end = Date.now() + 20_000; Date.now() < end && !events.some((e) => e.type === "summary"); ) await sleep(50);

const said = lines.map((l) => l.text);
if (!/^Hi, this is an AI assistant calling on behalf of .*This call may be recorded/.test(said[0] ?? "") || said[0] !== openingLine(mission))
  failures.push(`the first line is not the greeting: "${said[0]}"`);
const repeated = said.filter((t, i) => said.indexOf(t) !== i);
if (repeated.length) failures.push(`repeated lines: ${repeated.join(" | ")}`);
const summary = events.find((e) => e.type === "summary");
const facts = summary ? ((args(String(summary.openui))[6] as string[] | undefined) ?? []) : [];
const confirmation = summary ? String(args(String(summary.openui))[2] ?? "") : "";
if (!summary) failures.push("no summary");
if (facts.length < 3 || facts.length > 7) failures.push(`the summary has ${facts.length} facts`);
if (!/BW\s*-?\s*4479/i.test(confirmation)) failures.push(`the summary's confirmation is "${confirmation}"`);

console.log(rows.join("\n"));
console.log(`\nsummary: ${summary ? String(args(String(summary.openui))[0]) : "(none)"}\nconfirmation: ${confirmation}\nfacts:\n${facts.map((f) => `  - ${f}`).join("\n")}`);
console.log(failures.length ? `\nFAIL\n${failures.map((f) => `  - ${f}`).join("\n")}` : "\nPASS");
web.close();
for (const server of [call, retell]) {
  server.closeAllConnections();
  server.close();
}
process.exitCode = failures.length ? 1 : 0;
