// Creates the Retell agent that hands every call to this service (custom LLM over a WebSocket), or updates the
// one in RETELL_AGENT_ID. Prints only the agent id: put it in the root .env as RETELL_AGENT_ID.
// Run `npm run retell:agent` in services/call after setting PUBLIC_URL (https://, where Retell reaches this service).
// docs.retellai.com: Create Voice Agent, Update Voice Agent.
export {};
const { RETELL_API_KEY: key, RETELL_AGENT_ID: agentId, PUBLIC_URL: publicUrl } = process.env;
if (!key || !publicUrl) {
  console.error("retell:agent needs RETELL_API_KEY and PUBLIC_URL in the root .env");
  process.exit(1);
}
const api = (process.env.RETELL_API_URL ?? "https://api.retellai.com").replace(/\/+$/, "");
const agent = {
  agent_name: "Line",
  // Retell opens <llm_websocket_url>/<call id> for each call.
  response_engine: { type: "custom-llm", llm_websocket_url: `${publicUrl.replace(/^http/, "ws").replace(/\/+$/, "")}/retell/llm` },
  voice_id: "11labs-Kate", // ElevenLabs, American English, a calm adult voice
  language: "en-US",
  max_call_duration_ms: 300_000, // five minutes at most, whatever happens to this service
};
const res = await fetch(agentId ? `${api}/update-agent/${encodeURIComponent(agentId)}` : `${api}/create-agent`, {
  method: agentId ? "PATCH" : "POST",
  headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
  body: JSON.stringify(agent),
});
const json = (await res.json().catch(() => ({}))) as { agent_id?: string; message?: string };
if (!res.ok || !json.agent_id) {
  console.error(`retell:agent: Retell answered ${res.status}: ${json.message ?? "no message"}`);
  process.exit(1);
}
console.log(json.agent_id);
