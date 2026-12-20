import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { ofType } from "../call/client";
import { Card, propsOf } from "../cards/Card";
import { SummaryProps, type ServerEvent, type Tap } from "@line/contract";
import { Facts } from "../cards/FactList";
import { httpTools, type Tools } from "../tools/client";
import type { Bill } from "./billStore";
import { SaveToBill } from "./Bills";
import { FollowUp, type FollowUpKind } from "./FollowUp";
import { factsOf, SampleNote } from "./LiveCall";
import type { Mission } from "./Mission";

/** Downloads an all-day calendar event (.ics) for `date` (YYYY-MM-DD). */
function downloadReminder(date: string, text: string) {
  const ics = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//Line//Reminder//EN",
    "BEGIN:VEVENT",
    `UID:${crypto.randomUUID()}@line`,
    `DTSTAMP:${new Date().toISOString().replace(/[-:]|\.\d+/g, "")}`,
    `DTSTART;VALUE=DATE:${date.replaceAll("-", "")}`,
    `SUMMARY:${text.replace(/[\\;,]/g, "\\$&")}`,
    "END:VEVENT",
    "END:VCALENDAR",
  ].join("\r\n");
  const a = document.createElement("a");
  a.href = `data:text/calendar;charset=utf-8,${encodeURIComponent(ics)}`;
  a.download = "line-reminder.ics";
  a.click();
}

type Props = {
  events: ServerEvent[];
  business: string;
  /** The call was a sample log, not a real call: the screen says so. */
  sample?: boolean;
  /** Where follow-ups go, when known. */
  contact?: Mission["contact"];
  tools?: Tools;
  /** The tools stand-in for development (FollowUp). */
  demo?: () => Promise<Tools>;
  /** The saved bill this call renegotiated: the new price and promo end can go back to it. */
  bill?: Bill;
  onSaveBill?: (bill: Bill) => void;
  onDone: () => void;
};

/** After the call: the summary the brain wrote (OpenUI Lang) and every fact confirmed on the call. */
export function Summary({ events, business, sample, contact, tools = httpTools, demo, bill, onSaveBill = () => {}, onDone }: Props) {
  const [note, setNote] = useState<string>();
  const [followUp, setFollowUp] = useState<FollowUpKind>();
  const summary = events.findLast(ofType("summary"));
  const outcome = summary && propsOf(summary.openui, "Summary", SummaryProps);
  // The few facts the brain kept for the outcome; every fact from the call when it kept none.
  const facts = outcome?.facts?.length ? outcome.facts : factsOf(events);

  const onTap = (tap: Tap) => {
    if (tap.action === "remind" && typeof tap.value === "string") {
      downloadReminder(tap.value, `Call ${business} back`);
      setNote("Reminder downloaded: open it to add it to your calendar.");
    }
    if (tap.action === "follow_up" && (tap.value === "email" || tap.value === "letter")) setFollowUp(tap.value);
  };

  return (
    <main className="screen">
      <header className="screen-head">
        <p className="eyebrow">
          {sample ? "Sample call summary" : "Summary"} · {business}
        </p>
        <h1>
          Call done. <em>Here is what you got.</em>
        </h1>
      </header>
      {sample && <SampleNote />}
      <div className="signal" aria-hidden />
      <div className="screen-body">
        <section className="summary-main" aria-label="Outcome">
          {summary && <Card cardId="summary" openui={summary.openui} onTap={onTap} />}
          {note && (
            <p className="card-note" role="status">
              {note}
            </p>
          )}
          {bill && (
            <SaveToBill bill={bill} summary={outcome} sample={sample} onSaved={onSaveBill} />
          )}
          {followUp && (
            <FollowUp
              key={followUp}
              kind={followUp}
              business={business}
              contact={contact}
              facts={facts}
              sample={sample}
              tools={tools}
              demo={demo}
              onClose={() => setFollowUp(undefined)}
            />
          )}
        </section>
        <aside className="call-side">
          {facts.length > 0 && <Facts title="Confirmed on the call" facts={facts} />}
          <button className="btn" onClick={onDone}>
            <ArrowLeft aria-hidden size={15} /> New mission
          </button>
        </aside>
      </div>
    </main>
  );
}
