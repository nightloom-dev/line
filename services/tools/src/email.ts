// Confirmation email from our AgentMail inbox.
import type { EmailPreviewResponse, EmailRequest, EmailSendRequest, EmailSendResponse } from "@line/tools-api";
import { ownResource, runTool, ToolsError } from "./monid.ts";

/** Address of the first inbox in the Monid workspace. */
const ownInbox = () =>
  ownResource("agentmail", "/list-inboxes", "inboxId", "No AgentMail inbox in the Monid workspace (agentmail /create-inboxes, $1/month)");

export async function previewEmail({ to, subject, text }: EmailRequest): Promise<EmailPreviewResponse> {
  return { from: await ownInbox(), to, subject, text };
}

export async function sendEmail({ requestId, to, subject, text }: EmailSendRequest): Promise<EmailSendResponse> {
  const run = await runTool({
    provider: "agentmail",
    endpoint: "/send-messages",
    source: "Email (AgentMail)",
    maxCost: 0.01,
    idempotencyKey: `email:${requestId}`, // a repeated send gets the first email back, not a second email
    input: { body: { inboxId: await ownInbox(), to: [to], subject, text } },
  });
  const sent = run.output as { message_id?: string } | null;
  if (!sent?.message_id) throw new ToolsError("provider_error", "AgentMail did not return a message id");
  return { messageId: sent.message_id, receipt: run.receipt };
}
