import { ArrowLeft } from "lucide-react";
import { useState } from "react";
import { ofType } from "../call/client";
import { Card } from "../cards/Card";
import type { ServerEvent, Tap } from "../cards/contract";
import { Facts } from "../cards/FactList";
import { factsOf, SampleNote } from "./LiveCall";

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
  onDone: () => void;
};

/** After the call: the summary the brain wrote (OpenUI Lang) and every fact confirmed on the call. */
export function Summary({ events, business, sample, onDone }: Props) {
  const [note, setNote] = useState<string>();
  const summary = events.findLast(ofType("summary"));
  const facts = factsOf(events);

  const onTap = (tap: Tap) => {
    if (tap.action === "remind" && typeof tap.value === "string") {
      downloadReminder(tap.value, `Call ${business} back`);
      setNote("Reminder downloaded: open it to add it to your calendar.");
    }
    // ponytail: follow-up needs the tools API (letters and email, U6); until then the tap only says so.
    if (tap.action === "follow_up") setNote("Follow-up email and letters are not connected yet.");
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
