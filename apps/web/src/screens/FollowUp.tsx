import {
  EmailRequest,
  LetterRequest,
  type Address,
  type EmailPreviewResponse,
  type LetterPreviewResponse,
  type Receipt,
} from "@line/tools-api";
import { ExternalLink, FileText, FlaskConical, Mail, Send, TriangleAlert } from "lucide-react";
import { useRef, useState } from "react";
import { ReceiptLine } from "../cards/Receipt";
import { messageOf, orDemo, sameRequestOnRetry, type Tools } from "../tools/client";
import { customer, type Mission } from "./Mission";

export type FollowUpKind = "email" | "letter";

/** Lob's listed price for one letter; the receipt after sending shows the real charge. */
const LETTER_FROM_USD = 0.83;

/** The first draft: what was confirmed on the call, signed with the AI disclosure. */
const draft = (business: string, facts: string[]) =>
  [
    "Hello,",
    `This confirms what was agreed with ${business} on the phone today:`,
    facts.map((f) => `- ${f}`).join("\n"),
    "Please reply if any of this is not right.",
    `${customer.name}\nSent by Line, an AI assistant, on behalf of ${customer.name}.`,
  ].join("\n\n");

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&${{ "&": "amp", "<": "lt", ">": "gt", '"': "quot" }[c]};`);
/**
 * The letter as Lob prints it: paragraphs of the edited text.
 * ponytail: the 3.5in top margin keeps text clear of the address window Lob prints on page 1; check the proof.
 * Lob's other option is `address_placement: "insert_blank_page"` (a blank first page, charged as a page).
 */
export const letterHtml = (text: string) =>
  `<html><body style="font: 11pt/1.5 Georgia, serif; padding-top: 3.5in">${text
    .split(/\n{2,}/)
    .map((p) => `<p>${escape(p).replaceAll("\n", "<br>")}</p>`)
    .join("")}</body></html>`;

// An empty optional line is left out: the API takes only non-empty strings.
const address = (a: Address): Address => ({ ...a, line2: a.line2?.trim() || undefined });
const blank = (name: string): Address => ({ name, line1: "", city: "", state: "", zip: "" });

type Body = EmailRequest | LetterRequest;
type Step =
  | { at: "edit" }
  /** `answer` is the preview the tools service (or, in development, its demo stand-in) rendered. */
  | { at: "preview" | "confirm"; body: Body; answer: EmailPreviewResponse | LetterPreviewResponse }
  | { at: "sent"; id: string; receipt: Receipt; status?: string };

type Props = {
  kind: FollowUpKind;
  business: string;
  contact?: Mission["contact"];
  /** Facts confirmed on the call; the draft lists them. */
  facts: string[];
  /** The call was a sample log: the draft lists sample facts, and the panel says so. */
  sample?: boolean;
  tools: Tools;
  /** Loads the stand-in for `tools` when it is not reachable (development only): previews work, sending is off. */
  demo?: () => Promise<Tools>;
  onClose: () => void;
};

/**
 * After the call: an email (AgentMail) or a letter (Lob) to the business. The user edits a draft, sees the
 * preview the tools service renders, and only then sends; a letter costs real money, so it asks twice.
 */
export function FollowUp({ kind, business, contact, facts, sample, tools, demo, onClose }: Props) {
  const [api, setApi] = useState(tools);
  const [email, setEmail] = useState({ to: contact?.email ?? "", subject: "Confirming our call today", text: draft(business, facts) });
  const [letter, setLetter] = useState({ to: contact?.address ?? blank(business), from: customer.address, text: draft(business, facts) });
  const [step, setStep] = useState<Step>({ at: "edit" });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  // Kept while a send of the previewed body got no answer: the repeat then sends (and charges) once.
  const requestId = useRef<string>(undefined);
  const idBody = useRef<string>(undefined); // the body requestId was made for
  const Icon = kind === "email" ? Mail : FileText;

  const preview = async () => {
    const parsed =
      kind === "email"
        ? EmailRequest.safeParse(email)
        : LetterRequest.safeParse({ to: address(letter.to), from: address(letter.from), html: letterHtml(letter.text) });
    if (!parsed.success) return setError(parsed.error.issues.map((i) => `${i.path.join(" ")}: ${i.message}`).join("; "));
    const body = parsed.data;
    setBusy(true);
    setError(undefined);
    try {
      const answer = await orDemo<EmailPreviewResponse | LetterPreviewResponse>(api, demo, setApi, (t) =>
        kind === "email" ? t.previewEmail(body as EmailRequest) : t.previewLetter(body as LetterRequest),
      );
      // a changed body is a new request; the same body keeps an unanswered send's id, so it cannot go out twice
      if (idBody.current !== JSON.stringify(body)) requestId.current = undefined;
      idBody.current = JSON.stringify(body);
      setStep({ at: "preview", body, answer });
    } catch (e) {
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  // Sends exactly the body that was previewed, never the form as it is now.
  const send = async (body: Body) => {
    const id = (requestId.current ??= crypto.randomUUID());
    setBusy(true);
    setError(undefined);
    try {
      if (kind === "email") {
        const sent = await api.sendEmail({ ...(body as EmailRequest), requestId: id });
        setStep({ at: "sent", id: sent.messageId, receipt: sent.receipt });
      } else {
        const sent = await api.sendLetter({ ...(body as LetterRequest), requestId: id });
        setStep({ at: "sent", id: sent.letterId, receipt: sent.receipt, status: sent.status });
      }
      requestId.current = undefined;
    } catch (e) {
      if (!sameRequestOnRetry(e)) requestId.current = undefined; // answered: a repeat is a new request
      setError(messageOf(e));
    } finally {
      setBusy(false);
    }
  };

  return (
    <section className="card follow-up" aria-label={kind === "email" ? "Follow-up email" : "Follow-up letter"}>
      <header className="card-head">
        <Icon aria-hidden size={16} /> {kind === "email" ? "Follow-up email" : "Follow-up letter"}
      </header>
      {sample && step.at !== "sent" && (
        <p className="card-note">Sample call: the draft lists the sample's facts, not a real agreement. Check it before you send.</p>
      )}

      {step.at === "edit" && (
        <form
          className="follow-form"
          onSubmit={(e) => {
            e.preventDefault();
            void preview();
          }}
        >
          {kind === "email" ? (
            <>
              <Field label="To" type="email" value={email.to} onChange={(to) => setEmail({ ...email, to })} />
              <Field label="Subject" value={email.subject} onChange={(subject) => setEmail({ ...email, subject })} />
            </>
          ) : (
            <div className="addresses">
              <AddressFields legend="To" value={letter.to} onChange={(to) => setLetter({ ...letter, to })} />
              <AddressFields legend="From" value={letter.from} onChange={(from) => setLetter({ ...letter, from })} />
            </div>
          )}
          <label className="form-field">
            <span>{kind === "email" ? "Message" : "Letter"}</span>
            <textarea
              className="field"
              rows={12}
              value={kind === "email" ? email.text : letter.text}
              onChange={(e) =>
                kind === "email" ? setEmail({ ...email, text: e.target.value }) : setLetter({ ...letter, text: e.target.value })
              }
            />
          </label>
          <div className="card-actions">
            <button type="submit" className="btn primary" disabled={busy}>
              Preview
            </button>
            <button type="button" className="btn ghost" onClick={onClose}>
              Cancel
            </button>
          </div>
        </form>
      )}

      {(step.at === "preview" || step.at === "confirm") && (
        <>
          <Preview kind={kind} step={step} demo={api.demo} />
          {api.demo && (
            <p className="demo-note" role="note">
              <FlaskConical aria-hidden size={16} />
              Demo data: the tools service is not running, so this preview is built in the browser and sending is off.
            </p>
          )}
          {step.at === "preview" ? (
            <div className="card-actions">
              <button
                className="btn primary"
                disabled={busy || api.demo}
                onClick={() => (kind === "email" ? void send(step.body) : setStep({ ...step, at: "confirm" }))}
              >
                <Send aria-hidden size={15} /> {kind === "email" ? "Send email" : "Mail the letter"}
              </button>
              <button className="btn ghost" disabled={busy} onClick={() => setStep({ at: "edit" })}>
                Edit
              </button>
            </div>
          ) : (
            <div className="confirm" role="group" aria-label="Confirm mailing">
              <p className="card-title">
                <TriangleAlert aria-hidden size={16} /> Mail this letter for real?
              </p>
              <p className="card-note">
                Lob prints and mails it, and the Monid wallet pays (listed from ${LETTER_FROM_USD} a letter). The
                receipt shows the charge.
              </p>
              <div className="card-actions">
                <button className="btn primary" disabled={busy} onClick={() => void send(step.body)}>
                  Yes, mail it
                </button>
                <button className="btn ghost" disabled={busy} onClick={() => setStep({ ...step, at: "preview" })}>
                  Not now
                </button>
              </div>
            </div>
          )}
        </>
      )}

      {step.at === "sent" && (
        <>
          <p className="card-title">
            {kind === "email"
              ? "Email sent."
              : step.status === "mailed"
                ? "Letter mailed."
                : "Letter scheduled: Lob prints it within 4 hours."}
          </p>
          <p className="card-note">
            Reference <span className="mono">{step.id}</span>
          </p>
          <ReceiptLine
            source={step.receipt.source}
            cost={step.receipt.costUsd}
            detail={step.receipt.estimated ? "listed price, final charge pending" : step.receipt.tool}
          />
          <div className="card-actions">
            <button className="btn" onClick={onClose}>
              Done
            </button>
          </div>
        </>
      )}

      {error && (
        <p className="card-note" role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

/** What will go out, as the tools service rendered it. The demo has no PDF: it shows the letter's HTML inline. */
function Preview({ kind, step, demo }: { kind: FollowUpKind; step: Extract<Step, { body: Body }>; demo: boolean }) {
  if (kind === "email") {
    const shown = step.answer as EmailPreviewResponse;
    return (
      <div className="preview">
        <dl className="summary-facts">
          {(["from", "to", "subject"] as const).map((key) => (
            <div key={key}>
              <dt>{key}</dt>
              <dd>{shown[key]}</dd>
            </div>
          ))}
        </dl>
        <pre className="preview-text">{shown.text}</pre>
      </div>
    );
  }
  const body = step.body as LetterRequest;
  const proof = step.answer as LetterPreviewResponse;
  const lines = (a: Address) => [a.name, a.line1, a.line2, `${a.city}, ${a.state} ${a.zip}`].filter(Boolean).join("\n");
  return (
    <div className="preview">
      <dl className="summary-facts">
        <div>
          <dt>To</dt>
          <dd className="address-lines">{lines(body.to)}</dd>
        </div>
        <div>
          <dt>From</dt>
          <dd className="address-lines">{lines(body.from)}</dd>
        </div>
      </dl>
      {demo ? (
        <iframe className="preview-letter" title="Letter preview" sandbox="" src={proof.proofUrl} />
      ) : (
        <>
          <div className="card-actions proof">
            <a className="btn" href={proof.proofUrl} target="_blank" rel="noreferrer">
              <ExternalLink aria-hidden size={15} /> Open the PDF proof
            </a>
            {proof.pages !== undefined && (
              <span className="card-note">
                {proof.pages} page{proof.pages === 1 ? "" : "s"}
                {proof.sheets !== undefined && `, ${proof.sheets} sheet${proof.sheets === 1 ? "" : "s"}`}
              </span>
            )}
          </div>
          <ReceiptLine source={proof.receipt.source} cost={proof.receipt.costUsd} detail="PDF proof" />
        </>
      )}
    </div>
  );
}

function Field({ label, value, onChange, type = "text" }: { label: string; value: string; onChange: (v: string) => void; type?: string }) {
  return (
    <label className="form-field">
      <span>{label}</span>
      <input className="field" type={type} value={value} onChange={(e) => onChange(e.target.value)} />
    </label>
  );
}

const addressFields = [
  ["name", "Name"],
  ["line1", "Street or PO box"],
  ["line2", "Apt, suite (optional)"],
  ["city", "City"],
  ["state", "State"],
  ["zip", "ZIP"],
] as const;

function AddressFields({ legend, value, onChange }: { legend: string; value: Address; onChange: (a: Address) => void }) {
  return (
    <fieldset className="address">
      <legend className="card-head">{legend}</legend>
      {addressFields.map(([key, label]) => (
        <label key={key} className="form-field" data-key={key}>
          <span>{label}</span>
          <input
            className="field"
            value={value[key] ?? ""}
            maxLength={key === "state" ? 2 : undefined}
            onChange={(e) => onChange({ ...value, [key]: key === "state" ? e.target.value.toUpperCase() : e.target.value })}
          />
        </label>
      ))}
    </fieldset>
  );
}
