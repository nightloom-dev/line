// Follow-up letters through Lob: a free PDF proof first, then the paid send with the same body.
import type { Address, LetterPreviewResponse, LetterRequest, LetterSendRequest, LetterSendResponse } from "@line/tools-api";
import { getRun, runTool, ToolsError } from "./monid.ts";

const source = "Letter (Lob)";
const maxSheets = 6; // Lob's send limit
const proofWaitSec = 20;

const lobAddress = (a: Address) => ({
  name: a.name,
  address_line1: a.line1,
  address_line2: a.line2,
  address_city: a.city,
  address_state: a.state,
  address_zip: a.zip,
});
// Lob prints the addresses in page 1's address window (address_placement top_first_page, the default): the web
// leaves that area blank. `file` is at most 10,000 characters of HTML, checked by LetterRequest before Monid.
const lobLetter = ({ to, from, html }: LetterRequest) => ({
  to: lobAddress(to),
  from: lobAddress(from),
  file: html,
  color: false,
  mail_type: "usps_first_class",
});

export async function previewLetter(request: LetterRequest): Promise<LetterPreviewResponse> {
  let run = await runTool({ provider: "lob", endpoint: "/letters/preview", source, maxCost: 0, input: { body: lobLetter(request) } });
  // Lob renders the proof asynchronously: Monid answers 202 RUNNING and the PDF lands seconds later (live probe 2026-12-17).
  for (let i = 0; i < proofWaitSec && (run.status === "READY" || run.status === "RUNNING"); i++) {
    await new Promise((resolve) => setTimeout(resolve, 1000));
    run = await getRun(run.runId, source);
  }
  const proof = run.output as { url?: string; pages?: number; sheets?: number; error?: unknown } | null;
  if (!proof?.url) throw new ToolsError("provider_error", `Lob could not render the letter: ${JSON.stringify(proof?.error ?? "no proof")}`);
  if (typeof proof.sheets === "number" && proof.sheets > maxSheets)
    throw new ToolsError("bad_request", `The letter is ${proof.sheets} sheets; Lob mails at most ${maxSheets}`);
  return { proofUrl: proof.url, pages: proof.pages, sheets: proof.sheets, receipt: run.receipt };
}

/** Lob keeps the run RUNNING through its 4-hour cancellation window; stopping the run cancels the letter. */
export async function sendLetter({ requestId, ...letter }: LetterSendRequest): Promise<LetterSendResponse> {
  const run = await runTool({
    provider: "lob",
    endpoint: "/letters/send",
    source,
    maxCost: 2,
    idempotencyKey: `letter:${requestId}`, // a repeated send gets the first letter back, not a second letter
    input: { body: lobLetter(letter) },
  });
  return { letterId: run.runId, status: run.status === "COMPLETED" ? "mailed" : "scheduled", receipt: run.receipt };
}
