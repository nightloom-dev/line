// Scout: the same question to up to 5 businesses in parallel AgentLine calls. One Monid run is one call:
// it stays RUNNING while the call is live and completes with the call record and transcript.
import type { ScoutCall, ScoutPollRequest, ScoutRequest, ScoutResponse } from "@line/tools-api";
import { ownNumber, turns } from "./agentline.ts";
import { getRun, runTool, toApiError, type Run } from "./monid.ts";

const source = "AgentLine call";

export async function startScout({ question, onBehalfOf, targets }: ScoutRequest): Promise<ScoutResponse> {
  const fromNumberId = await ownNumber();
  const calls = await Promise.all(
    targets.map((target) =>
      runTool({
        provider: "agentline",
        endpoint: "/place-calls",
        source,
        maxCost: 0.5,
        input: {
          body: {
            fromNumberId,
            toNumber: target.phone,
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
  return { calls: await Promise.all(calls.map((id) => getRun(id, source).then(toCall, failed))) };
}

/** Red lines for the scout persona (SPEC §6): ask, listen, commit to nothing, share nothing. */
function brief(question: string, onBehalfOf: string): string {
  return [
    `You are an AI assistant calling a business on behalf of ${onBehalfOf}.`,
    `Ask this one question: "${question}"`,
    "Get a clear answer (price, availability, conditions), repeat it back to confirm, thank them and end the call.",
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
    outcome: typeof call?.status === "string" ? call.status : undefined,
    transcript: turns(call?.transcript),
    receipt: run.receipt,
  };
}

const failed = (error: unknown): ScoutCall => ({ status: "failed", error: toApiError(error), transcript: [] });
