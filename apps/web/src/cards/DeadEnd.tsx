import { defineComponent } from "@openuidev/react-lang";
import { OctagonX } from "lucide-react";
import { DeadEndProps } from "@line/contract";
import { useTap } from "./tap";

export const DeadEnd = defineComponent({
  name: "DeadEnd",
  description: "The agent refuses or cannot help. The user asks for retention, asks for a supervisor, or ends the call and sends a letter.",
  props: DeadEndProps,
  component: ({ props: p }) => {
    const { tap, disabled, picked } = useTap();
    return (
      <article className="card" data-kind="deadend">
        <header className="card-head">
          <OctagonX aria-hidden size={16} /> Dead end
        </header>
        <blockquote className="card-title">{p.reason}</blockquote>
        <div className="card-actions stack">
          <button className="btn primary" disabled={disabled} data-picked={picked("retention")} onClick={() => tap("retention")}>
            Ask for retention
          </button>
          <button className="btn" disabled={disabled} data-picked={picked("supervisor")} onClick={() => tap("supervisor")}>
            Ask for a supervisor
          </button>
          <button className="btn ghost" disabled={disabled} data-picked={picked("end_with_letter")} onClick={() => tap("end_with_letter")}>
            End and send a letter
          </button>
        </div>
      </article>
    );
  },
});
