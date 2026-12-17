// Text mode: send an SMS from our AgentLine number, then poll the conversation with that number.
import type { SmsMessage, SmsPollRequest, SmsPollResponse, SmsSendRequest, SmsSendResponse } from "@line/tools-api";
import { ownNumber } from "./agentline.ts";
import { listOf, runTool } from "./monid.ts";

const source = "AgentLine SMS";

export async function sendSms({ requestId, to, text }: SmsSendRequest): Promise<SmsSendResponse> {
  const run = await runTool({
    provider: "agentline",
    endpoint: "/send-messages",
    source,
    maxCost: 0.05,
    idempotencyKey: `sms:${requestId}`, // a repeated send gets the first text back, not a second text
    input: { body: { fromNumberId: await ownNumber(), toNumber: to, body: text } },
  });
  return { message: toMessage((run.output ?? {}) as Record<string, unknown>), receipt: run.receipt };
}

export async function pollSms({ with: contact }: SmsPollRequest): Promise<SmsPollResponse> {
  const run = await runTool({
    provider: "agentline",
    endpoint: "/list-messages",
    source,
    maxCost: 0,
    input: { queryParams: { numberId: await ownNumber(), limit: 50 } },
  });
  // ponytail: newest 50 of the whole number, filtered here; filter by conversation id if threads get long.
  const messages = listOf(run.output)
    .filter((m) => m.from_number === contact || m.to_number === contact)
    .map(toMessage)
    .reverse();
  return { messages, receipt: run.receipt };
}

function toMessage(m: Record<string, unknown>): SmsMessage {
  return {
    id: String(m.id ?? ""),
    direction: m.direction === "inbound" || m.direction === "in" ? "in" : "out",
    text: typeof m.body === "string" ? m.body : "",
    at: typeof m.created_at === "string" ? m.created_at : undefined,
    status: typeof m.status === "string" ? m.status : undefined,
  };
}
