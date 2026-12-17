import { defineComponent } from "@openuidev/react-lang";
import { BellRing, CircleCheck, FileText, Mail } from "lucide-react";
import { SummaryProps } from "./contract";
import { useTap } from "./tap";

export const day = (iso: string) =>
  new Date(`${iso}T12:00`).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

export const Summary = defineComponent({
  name: "Summary",
  description: "The result of the call: outcome, agent, confirmation number, monthly price before and after. The user asks for a follow-up email or letter, or a reminder to check back.",
  props: SummaryProps,
  component: ({ props: p }) => {
    const { tap, disabled } = useTap();
    // `!= null`: the model may write null for an optional argument it skips.
    const saved = p.before != null && p.after != null && p.before > p.after ? p.before - p.after : 0;
    return (
      <article className="card" data-kind="summary">
        <header className="card-head">
          <CircleCheck aria-hidden size={16} /> Outcome
        </header>
        <p className="card-title">{p.outcome}</p>
        {saved > 0 && (
          <div className="savings">
            <p className="savings-figure">
              ${saved}
              <span>/mo saved · ${saved * 12} a year</span>
            </p>
            <div className="savings-bar" role="img" aria-label={`Was $${p.before}/mo, now $${p.after}/mo`}>
              <span style={{ width: `${(p.after! / p.before!) * 100}%` }} />
            </div>
            <p className="savings-legend">
              <span>Now ${p.after}/mo</span>
              <span>Was ${p.before}/mo</span>
            </p>
          </div>
        )}
        <dl className="summary-facts">
          {p.confirmation != null && (
            <div>
              <dt>Confirmation</dt>
              <dd className="mono">{p.confirmation}</dd>
            </div>
          )}
          {p.agent != null && (
            <div>
              <dt>Agent</dt>
              <dd>{p.agent}</dd>
            </div>
          )}
        </dl>
        <div className="card-actions">
          <button className="btn" disabled={disabled} onClick={() => tap("follow_up", "email")}>
            <Mail aria-hidden size={15} /> Email the confirmation
          </button>
          <button className="btn" disabled={disabled} onClick={() => tap("follow_up", "letter")}>
            <FileText aria-hidden size={15} /> Send a letter
          </button>
          {p.remindOn != null && (
            <button className="btn ghost" disabled={disabled} onClick={() => tap("remind", p.remindOn!)}>
              <BellRing aria-hidden size={15} /> Remind me on {day(p.remindOn)}
            </button>
          )}
        </div>
      </article>
    );
  },
});
