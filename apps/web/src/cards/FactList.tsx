import { defineComponent } from "@openuidev/react-lang";
import { Check, ClipboardList } from "lucide-react";
import type { z } from "zod";
import { FactListProps } from "@line/contract";

/** The fact list itself; the live-call and summary screens use it outside OpenUI too. */
export function Facts({ facts, title }: z.infer<typeof FactListProps>) {
  return (
    <article className="card" data-kind="facts">
      <header className="card-head">
        <ClipboardList aria-hidden size={16} /> {title ?? "Confirmed"}
      </header>
      <ul className="facts">
        {facts.map((fact, i) => (
          <li key={i} style={{ animationDelay: `${i * 60}ms` }}>
            <Check aria-hidden size={14} />
            {fact}
          </li>
        ))}
      </ul>
    </article>
  );
}

export const FactList = defineComponent({
  name: "FactList",
  description: "Facts the agent confirmed during the call: names, amounts, dates, reference numbers.",
  props: FactListProps,
  component: ({ props }) => <Facts {...props} />,
});
