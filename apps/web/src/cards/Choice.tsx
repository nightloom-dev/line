import { defineComponent } from "@openuidev/react-lang";
import { ListChecks } from "lucide-react";
import { ChoiceProps } from "@line/contract";
import { useTap } from "./tap";

export const Choice = defineComponent({
  name: "Choice",
  description: "The agent offers options, such as appointment slots. The user taps one.",
  props: ChoiceProps,
  component: ({ props: p }) => {
    const { tap, disabled, picked } = useTap();
    return (
      <article className="card" data-kind="choice">
        <header className="card-head">
          <ListChecks aria-hidden size={16} /> Choice
        </header>
        <p className="card-title">{p.question}</p>
        <div className="chips">
          {p.options.map((option) => (
            <button key={option} className="chip" disabled={disabled} data-picked={picked("choose", option)} onClick={() => tap("choose", option)}>
              {option}
            </button>
          ))}
        </div>
      </article>
    );
  },
});
