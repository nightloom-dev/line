import { defineComponent } from "@openuidev/react-lang";
import { ReceiptText } from "lucide-react";
import type { z } from "zod";
import { ReceiptProps } from "@line/contract";

// Lookups often cost fractions of a cent: keep enough digits to show them.
const cost = (usd: number) => (usd === 0 ? "free" : `$${usd >= 0.01 ? usd.toFixed(2) : usd.toPrecision(1)}`);

/** The receipt itself; the mission screen uses it outside OpenUI too. */
export function ReceiptLine(p: z.infer<typeof ReceiptProps>) {
  return (
    <aside className="receipt">
      <ReceiptText aria-hidden size={14} />
      <span className="receipt-what">
        <span className="receipt-source">{p.source}</span>
        {p.detail && <span className="receipt-detail">{p.detail}</span>}
      </span>
      <span className="receipt-cost">{cost(p.cost)}</span>
    </aside>
  );
}

export const Receipt = defineComponent({
  name: "Receipt",
  description: "Source and cost of an external lookup. Shown next to any data Line found.",
  props: ReceiptProps,
  component: ({ props }) => <ReceiptLine {...props} />,
});
