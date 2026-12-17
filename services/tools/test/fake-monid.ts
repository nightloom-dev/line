// Stands in for https://api.monid.ai at the fetch boundary, answering with the doc-derived fixtures.
// Requests to any other origin (our own server under test) go to the real fetch.
import { readFileSync } from "node:fs";
import { vi } from "vitest";

export type MonidRequest = { method: string; path: string; body: any; headers: Headers };
export type MonidReply = { status?: number; body: unknown; headers?: Record<string, string> };

export const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`./fixtures/doc-derived/${name}.json`, import.meta.url), "utf8"));

const fixtureByTool: Record<string, string> = {
  "serpapi /google/maps": "serpapi-google-maps",
  "exa /search": "exa-search",
  "scrapecreators /reddit/search": "scrapecreators-reddit-search",
  "vaquill /us/statutes/search": "vaquill-statutes-search",
  "agentline /list-numbers": "agentline-list-numbers",
  "agentline /place-calls": "agentline-place-calls-accepted",
  "agentline /send-messages": "agentline-send-messages",
  "agentline /list-messages": "agentline-list-messages",
  "agentmail /list-inboxes": "agentmail-list-inboxes",
  "agentmail /send-messages": "agentmail-send-messages",
  "lob /letters/preview": "lob-letters-preview",
  "lob /letters/send": "lob-letters-send-accepted",
};

/**
 * What Monid would answer per the docs: 202 for runs still RUNNING, the finished call for GET /v1/runs/{id},
 * 202 STOPPING for POST /v1/runs/{id}/stop (RunStopAccepted).
 */
export function documented(request: MonidRequest): MonidReply {
  if (request.method === "GET") return { body: fixture("agentline-place-calls-done") };
  const stop = request.path.match(/^\/v1\/runs\/([^/]+)\/stop$/);
  if (stop) return { status: 202, body: { runId: stop[1], status: "STOPPING", message: "Stop requested" } };
  const name = fixtureByTool[`${request.body.provider} ${request.body.endpoint}`];
  if (!name) return { status: 404, body: { code: 404, message: "Endpoint not found for provider", errorCode: "NOT_FOUND" } };
  const body = fixture(name);
  return { status: body.status === "RUNNING" ? 202 : 200, body };
}

/** Replaces fetch for Monid; returns the list of requests Monid received. Undo with vi.unstubAllGlobals(). */
export function fakeMonid(reply: (request: MonidRequest) => MonidReply = documented): MonidRequest[] {
  const realFetch = globalThis.fetch;
  const requests: MonidRequest[] = [];
  vi.stubGlobal("fetch", async (input: string | URL, init: RequestInit = {}) => {
    const url = new URL(String(input));
    if (url.origin !== "https://api.monid.ai") return realFetch(input, init);
    const request = {
      method: init.method ?? "GET",
      path: url.pathname,
      body: init.body ? JSON.parse(String(init.body)) : undefined,
      headers: new Headers(init.headers),
    };
    requests.push(request);
    const { status = 200, body, headers } = reply(request);
    return new Response(JSON.stringify(body), { status, headers });
  });
  return requests;
}
