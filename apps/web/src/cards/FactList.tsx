import { defineComponent } from "@openuidev/react-lang";
import { Check, ClipboardList } from "lucide-react";
import { FactListProps } from "./contract";

export const FactList = defineComponent({
  name: "FactList",
  description: "Facts the agent confirmed during the call: names, amounts, dates, reference numbers.",
  props: FactListProps,
  component: ({ props: p }) => (
    <article className="card" data-kind="facts">
      <header className="card-head">
        <ClipboardList aria-hidden size={16} /> {p.title ?? "Confirmed"}
      </header>
      <ul className="facts">
        {p.facts.map((fact, i) => (
          <li key={i} style={{ animationDelay: `${i * 60}ms` }}>
            <Check aria-hidden size={14} />
            {fact}
          </li>
        ))}
      </ul>
    </article>
  ),
});
