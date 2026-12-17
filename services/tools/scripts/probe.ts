// Records real Monid responses as test fixtures. Run by hand with the real key (see services/tools/README.md):
//   npm run probe                                                    ~$0.07: one paid run per read-only tool
//   npm run probe -- --with-calls --to +1XXXXXXXXXX --email you@x   adds one SMS, one call and one email (~$0.13+)
// For every endpoint the service uses it also saves the free `POST /v1/inspect` answer (input schema and price).
// Raw responses go to test/fixtures/live/; the console shows only status codes and the shape (keys and types).
// Inputs mirror the ones in src/ on purpose: a 400 here means the service's guessed field names need fixing.
import { mkdirSync, writeFileSync } from "node:fs";
import { parseArgs } from "node:util";

const { values: args } = parseArgs({
  options: { "with-calls": { type: "boolean", default: false }, to: { type: "string" }, email: { type: "string" } },
});
const key = process.env.MONID_API_KEY;
if (!key) throw new Error("MONID_API_KEY is not set: put it in the repo root .env");
if (args["with-calls"] && !/^\+1\d{10}$/.test(args.to ?? ""))
  throw new Error("--with-calls needs --to +1XXXXXXXXXX: your own phone, never a business");

const liveDir = new URL("../test/fixtures/live/", import.meta.url);
mkdirSync(new URL("inspect/", liveDir), { recursive: true });

type Input = { body?: object; queryParams?: object };
let spentUsd = 0;

async function monid(method: string, path: string, body?: object) {
  const res = await fetch(`https://api.monid.ai${path}`, {
    method,
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: body && JSON.stringify(body),
    signal: AbortSignal.timeout(120_000),
  });
  return { status: res.status, body: (await res.json().catch(() => null)) as any };
}

function save(file: string, body: unknown) {
  writeFileSync(new URL(file, liveDir), JSON.stringify(body, null, 2) + "\n");
}

/** Keys and types only, never values. */
function shape(value: unknown, depth = 0): string {
  if (Array.isArray(value)) return value.length ? `[${shape(value[0], depth)}] (${value.length})` : "[]";
  if (value === null) return "null";
  if (typeof value !== "object") return typeof value;
  if (depth > 5) return "{…}";
  const pad = "  ".repeat(depth + 1);
  const lines = Object.entries(value).map(([k, v]) => `${pad}${k}: ${shape(v, depth + 1)}`);
  return lines.length ? `{\n${lines.join("\n")}\n${"  ".repeat(depth)}}` : "{}";
}

async function inspect(name: string, provider: string, endpoint: string) {
  const { status, body } = await monid("POST", "/v1/inspect", { provider, endpoint });
  save(`inspect/${name}.json`, body);
  console.log(`inspect ${provider} ${endpoint}: HTTP ${status}`);
}

async function run(name: string, provider: string, endpoint: string, input: Input, maxCost: number) {
  const { status, body } = await monid("POST", "/v1/run", { provider, endpoint, input, maxCost });
  save(`${name}.json`, body);
  const reported = body?.billing?.reportedCost;
  if (reported) spentUsd += reported.value * ({ MICRO_DOLLAR: 1e-6, CENT: 0.01, DOLLAR: 1 }[reported.unit as string] ?? 0);
  console.log(`\n${provider} ${endpoint}: HTTP ${status}, run ${body?.status ?? "-"} → ${name}.json\n${shape(body)}`);
  return body;
}

/** Follows an asynchronous run (a call) until it ends, for at most five minutes. */
async function follow(name: string, runId: string) {
  for (let i = 0; i < 60; i++) {
    const { status, body } = await monid("GET", `/v1/runs/${runId}`);
    if (!["READY", "RUNNING", "STOPPING"].includes(body?.status)) {
      save(`${name}.json`, body);
      console.log(`\nGET /v1/runs/{id}: HTTP ${status}, run ${body?.status} → ${name}.json\n${shape(body)}`);
      return;
    }
    await new Promise((resolve) => setTimeout(resolve, 5000));
  }
  console.log(`\n${name}: still running after 5 minutes, not saved`);
}

const lobAddress = (name: string) => ({
  name,
  address_line1: "210 King St",
  address_city: "San Francisco",
  address_state: "CA",
  address_zip: "94107",
});

const used: [string, string, string][] = [
  ["serpapi-google-maps", "serpapi", "/google/maps"],
  ["exa-search", "exa", "/search"],
  ["scrapecreators-reddit-search", "scrapecreators", "/reddit/search"],
  ["vaquill-statutes-search", "vaquill", "/us/statutes/search"],
  ["agentline-list-numbers", "agentline", "/list-numbers"],
  ["agentline-place-calls", "agentline", "/place-calls"],
  ["agentline-send-messages", "agentline", "/send-messages"],
  ["agentline-list-messages", "agentline", "/list-messages"],
  ["agentmail-list-inboxes", "agentmail", "/list-inboxes"],
  ["agentmail-send-messages", "agentmail", "/send-messages"],
  ["lob-letters-preview", "lob", "/letters/preview"],
  ["lob-letters-send", "lob", "/letters/send"],
];
for (const [name, provider, endpoint] of used) await inspect(name, provider, endpoint);

const maps = await run("serpapi-google-maps", "serpapi", "/google/maps", { queryParams: { type: "search", q: "coffee near Austin, TX" } }, 0.02);
if (maps?.runId) {
  const { status, body } = await monid("GET", `/v1/runs/${maps.runId}`);
  save("get-run.json", body);
  console.log(`\nGET /v1/runs/{id}: HTTP ${status} → get-run.json\n${shape(body)}`);
}
await run(
  "exa-search",
  "exa",
  "/search",
  { body: { query: "Home internet plans and promotions available in Austin, TX", type: "auto", numResults: 3, contents: { highlights: true } } },
  0.01,
);
await run(
  "scrapecreators-reddit-search",
  "scrapecreators",
  "/reddit/search",
  { queryParams: { query: "Xfinity", filter: "posts", sort: "relevance", timeframe: "month" } },
  0.005,
);
await run(
  "vaquill-statutes-search",
  "vaquill",
  "/us/statutes/search",
  { body: { query: "early termination fee for internet service", limit: 2, excludeRepealed: true, state: ["tx", "federal"] } },
  0.05,
);
const numbers = await run("agentline-list-numbers", "agentline", "/list-numbers", {}, 0);
const inboxes = await run("agentmail-list-inboxes", "agentmail", "/list-inboxes", {}, 0);
await run(
  "lob-letters-preview",
  "lob",
  "/letters/preview",
  {
    body: {
      to: lobAddress("Line Probe"),
      from: lobAddress("Line Probe"),
      file: "<html><body><p>Line probe: a preview only, nothing is mailed.</p></body></html>",
      color: false,
      mail_type: "usps_first_class",
    },
  },
  0,
);

// Bare array (/list-numbers) or the first array in an object (/list-inboxes: { count, inboxes }).
const items = (output: any): any[] => (Array.isArray(output) ? output : Object.values(output ?? {}).find(Array.isArray)) ?? [];
const numberId = items(numbers?.output)[0]?.externalId;
const inboxId = items(inboxes?.output)[0]?.inboxId;
if (numberId) await run("agentline-list-messages", "agentline", "/list-messages", { body: { numberId, limit: 50 } }, 0);
else console.log("\nNo AgentLine number in the workspace: list-messages, SMS and calls skipped");

if (args["with-calls"] && numberId) {
  await run("agentline-send-messages", "agentline", "/send-messages", { body: { fromNumberId: numberId, to: args.to, body: "Line probe: a test text, no reply needed." } }, 0.05);
  const call = await run(
    "agentline-place-calls",
    "agentline",
    "/place-calls",
    {
      body: {
        fromNumberId: numberId,
        to: args.to,
        greeting: "Hi, this is an AI assistant calling on behalf of Line. This call may be recorded.",
        instructions: "This is a short test call. Ask the person to say hello, thank them and end the call. Do not ask for anything else.",
      },
    },
    0.5,
  );
  if (call?.runId) await follow("agentline-place-calls-done", call.runId);
}
if (args["with-calls"] && args.email && inboxId)
  await run("agentmail-send-messages", "agentmail", "/send-messages", { body: { inboxId, to: [args.email], subject: "Line probe", text: "A test email, no reply needed." } }, 0.01);

console.log(`\nReported spend of finished runs: $${spentUsd.toFixed(5)}. Fixtures: ${liveDir.pathname}`);
