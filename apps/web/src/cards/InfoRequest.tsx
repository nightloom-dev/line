import { defineComponent } from "@openuidev/react-lang";
import { LockKeyhole } from "lucide-react";
import { useId, useState } from "react";
import { InfoRequestProps } from "@line/contract";
import { useTap } from "./tap";

export const InfoRequest = defineComponent({
  name: "InfoRequest",
  description: "The agent asks for a secret such as a PIN or the last digits of a card. The user types it into a masked field, or says it in the call themselves. Line passes it once and never stores it.",
  props: InfoRequestProps,
  component: ({ props: p }) => {
    const { tap, disabled, picked } = useTap();
    // Local state only, not OpenUI form state: the value must not outlive the tap.
    const [value, setValue] = useState("");
    const id = useId();
    const ready = p.digits ? value.length === p.digits : value.length > 0;
    const send = () => {
      tap("send", value);
      setValue("");
    };
    return (
      <article className="card" data-kind="info">
        <header className="card-head">
          <LockKeyhole aria-hidden size={16} /> Info request
        </header>
        <form
          className="info-form"
          onSubmit={(e) => {
            e.preventDefault();
            if (ready && !disabled) send();
          }}
        >
          <label htmlFor={id} className="card-title">
            {p.label}
          </label>
          {p.hint && <p className="card-note">{p.hint}</p>}
          <input
            id={id}
            className="info-input"
            type="password"
            autoComplete="off"
            spellCheck={false}
            inputMode={p.digits ? "numeric" : "text"}
            maxLength={p.digits}
            value={value}
            onChange={(e) => setValue(p.digits ? e.target.value.replace(/\D/g, "") : e.target.value)}
          />
          <p className="card-note">Sent once into the call, never saved.</p>
          <div className="card-actions">
            <button type="submit" className="btn primary" disabled={disabled || !ready} data-picked={picked("send")}>
              Send
            </button>
            <button type="button" className="btn ghost" disabled={disabled} data-picked={picked("say_myself")} onClick={() => tap("say_myself")}>
              I'll say it myself
            </button>
          </div>
        </form>
      </article>
    );
  },
});
