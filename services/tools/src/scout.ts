// Scout: the same question to up to 5 businesses in parallel AgentLine calls. One Monid run is one call:
// it stays RUNNING while the call is live and completes with the call record and transcript.
import type { ScoutCall, ScoutPollRequest, ScoutRequest, ScoutResponse, ScoutStopRequest, ScoutStopResponse } from "@line/tools-api";
import { ownNumber, turns } from "./agentline.ts";
import { listedBusiness } from "./lookup.ts";
import { getRun, runTool, stopRun, toApiError, ToolsError, type Run } from "./monid.ts";

const source = "AgentLine call";
const tool = "agentline /place-calls";

export async function startScout({ requestId, question, onBehalfOf, targets }: ScoutRequest): Promise<ScoutResponse> {
  // Business lines only (SPEC §6): the number comes from our own lookup of the place, never from the request.
  const businesses = targets.map(({ placeId }) => {
    const business = listedBusiness(placeId);
    if (!business) throw new ToolsError("bad_request", `Look the business up first: scout calls only numbers a lookup listed (${placeId})`);
    return business;
  });
  const fromNumberId = await ownNumber();
  const calls = await Promise.all(
    businesses.map((business) =>
      runTool({
        provider: "agentline",
        endpoint: "/place-calls",
        source,
        maxCost: 0.5,
        // The same request repeated (a retry, a double submit) gets the same calls back, not new ones.
        idempotencyKey: `scout:${requestId}:${business.placeId}`,
        input: {
          body: {
            fromNumberId,
            toNumber: business.phone,
            greeting: `Hi, this is an AI assistant calling on behalf of ${onBehalfOf}. This call may be recorded.`,
            instructions: brief(question, onBehalfOf),
          },
        },
      }).then(toCall, failed),
    ),
  );
  return { calls };
}

export async function pollScout({ calls }: ScoutPollRequest): Promise<ScoutResponse> {
  return { calls: await Promise.all(calls.map((id) => getRun(id, source).then(toCall, (error) => ({ ...failed(error), callId: id })))) };
}

/** Hangs up a scout call. Only AgentLine calls: this route never stops another kind of run (a letter). */
export async function stopScout({ callId }: ScoutStopRequest): Promise<ScoutStopResponse> {
  const run = await getRun(callId, source);
  if (run.receipt.tool !== tool) throw new ToolsError("not_found", "No scout call with this id");
  return { callId, stopping: await stopRun(callId, source) };
}

/** Red lines for the scout persona (SPEC §6): ask, listen, commit to nothing, share nothing, keep it short. */
function brief(question: string, onBehalfOf: string): string {
  return [
    `You are an AI assistant calling a business on behalf of ${onBehalfOf}.`,
    `Ask this one question: "${question}"`,
    "Get a clear answer (price, availability, conditions), repeat it back to confirm, thank them and end the call.",
    "Keep the call under 3 minutes. If you have no clear answer by then, thank them and end the call.",
    "Do not agree to, book, buy or cancel anything. Do not share any personal or account details.",
    `If asked who you are, say you are an AI assistant calling on behalf of ${onBehalfOf}.`,
    "If you reach voicemail, hang up without leaving a message.",
  ].join("\n");
}

function toCall(run: Run): ScoutCall {
  const call = run.output as { status?: unknown; transcript?: unknown } | null;
  return {
    callId: run.runId,
    status: run.status === "READY" ? "dialing" : run.status === "COMPLETED" ? "done" : run.status === "STOPPED" ? "failed" : "live",
    outcome: typeof call?.status === "string" ? call.status : run.status === "STOPPED" ? "stopped" : undefined,
    transcript: turns(call?.transcript),
    receipt: run.receipt,
  };
}

const failed = (error: unknown): ScoutCall => ({ status: "failed", error: toApiError(error), transcript: [] });
