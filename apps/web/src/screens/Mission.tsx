import type { Address } from "@line/tools-api";
import { Dumbbell, MessageSquareText, MessagesSquare, Phone, Radar, ReceiptText, Scale, Store } from "lucide-react";
import { useState, type CSSProperties } from "react";
import type { z } from "zod";
import type { SampleName } from "../call/client";
import type { ReceiptProps } from "@line/contract";
import { ReceiptLine } from "../cards/Receipt";
import { CallStage } from "./CallStage";

type Receipt = z.infer<typeof ReceiptProps>;

/** What the tools API (`POST /api/tools/mission`) will return; static samples until it lands. */
export type Mission = {
  goal: string;
  business: string;
  plan?: { name: string; price: number; note: string; receipt: Receipt };
  leverage: { kind: "competitor" | "reports" | "rule" | "listing"; text: string; quote?: string; receipt: Receipt }[];
  /** Target monthly price: the slider runs from `min` to the current plan price. */
  target?: { value: number; min: number };
  redLines: { id: string; label: string; on: boolean }[];
  /** What Scout first looks up and asks; without it there is no scout for this mission. */
  scout?: { query: string; near: string; question: string; onBehalfOf: string };
  /** How to reach the business outside a call: Text mode and follow-ups. */
  contact?: { phone?: string; email?: string; address?: Address };
};

/** What the user set before the call. */
export type CallPlan = { target?: number; redLines: string[] };

// Sample data: business names are made up, figures are illustrative, rule text is paraphrased.
// Phone numbers are in the fictional 555-01xx range, email domains are .example.

/** Who Line acts for, until there is a profile: the opening text and follow-ups name them. */
export const customer = {
  name: "Alex Rivera",
  address: { name: "Alex Rivera", line1: "1458 Alder St", city: "Portland", state: "OR", zip: "97214" } satisfies Address,
};

export const missions: Record<SampleName, Mission> = {
  "internet-bill": {
    goal: "Lower the internet bill",
    business: "Brightwave Internet",
    plan: {
      name: "Internet 500",
      price: 89,
      note: "Promo ended Oct 31",
      receipt: { source: "Your last bill", cost: 0, detail: "Uploaded Dec 2" },
    },
    leverage: [
      {
        kind: "competitor",
        text: "Cascade Fiber sells 500 Mbps for $45/mo at this address, no contract.",
        receipt: { source: "Monid web search", cost: 0.004, detail: "Plans at the address" },
      },
      {
        kind: "reports",
        text: "4 customers in the last 3 months got $50–55/mo from the loyalty team after asking to cancel.",
        receipt: { source: "Monid Reddit search", cost: 0.003, detail: "r/Brightwave, 90 days" },
      },
      {
        kind: "rule",
        text: "FCC broadband consumer labels",
        quote: "Providers must show the monthly price and the price after any introductory period.",
        receipt: { source: "Vaquill statutes", cost: 0.01, detail: "Federal, internet service" },
      },
    ],
    target: { value: 55, min: 35 },
    redLines: [
      { id: "no-contract", label: "No new contract", on: true },
      { id: "keep-speed", label: "Keep 500 Mbps or faster", on: true },
      { id: "no-bundle", label: "No TV or phone bundle", on: true },
      { id: "may-cancel", label: "Line may say I will cancel", on: false },
    ],
    scout: {
      query: "internet provider",
      near: "100 Congress Ave, Austin, TX",
      question: "What is your monthly price for 500 Mbps internet at 100 Congress Ave, and does it need a contract?",
      onBehalfOf: "Alex Rivera",
    },
    contact: {
      phone: "+12125550147",
      email: "retention@brightwave.example",
      address: { name: "Brightwave Internet", line1: "PO Box 4410", city: "Denver", state: "CO", zip: "80217" },
    },
  },
  "stock-check": {
    goal: "Find a Shimano 105 cassette, 11-34",
    business: "Riverside Cycles",
    leverage: [
      {
        kind: "listing",
        text: "The store site lists the 105 cassette as in stock; open until 7 pm today.",
        receipt: { source: "Monid business lookup", cost: 0.002, detail: "Store site and hours" },
      },
    ],
    redLines: [
      { id: "no-payment", label: "No payment over the phone", on: true },
      { id: "hold-only", label: "Hold only, no order", on: true },
    ],
    scout: {
      query: "bike shop",
      near: "Austin, TX",
      question: "Do you have a Shimano 105 cassette, 11-34, in stock, and what is the price?",
      onBehalfOf: "Alex Rivera",
    },
    contact: { phone: "+15035550163" },
  },
};

const icons = { competitor: Store, reports: MessagesSquare, rule: Scale, listing: Store };

type Props = {
  mission: Mission;
  onCall: (plan: CallPlan) => void;
  /** Text and Scout arrive with their own tasks; without a handler the button is off. */
  onText?: (plan: CallPlan) => void;
  onScout?: (plan: CallPlan) => void;
  /** A rehearsal against an AI operator; only for a mission with a plan to bargain over. */
  onPractice?: () => void;
  onBills?: () => void;
};

/** Before the call: the goal, what Line knows, and the limits the user sets. */
export function Mission({ mission: m, onCall, onText, onScout, onPractice, onBills }: Props) {
  const [target, setTarget] = useState(m.target?.value);
  const [redLines, setRedLines] = useState(() => new Set(m.redLines.filter((r) => r.on).map((r) => r.id)));
  const plan: CallPlan = { target, redLines: [...redLines] };
  const toggle = (id: string) =>
    setRedLines((all) => {
      const next = new Set(all);
      if (!next.delete(id)) next.add(id);
      return next;
    });

  return (
    <main className="screen">
      <header className="screen-head">
        <div className="head-row">
          <p className="eyebrow">Mission</p>
          {onBills && (
            <button className="link" onClick={onBills}>
              <ReceiptText aria-hidden size={14} /> Bills
            </button>
          )}
        </div>
        <h1>
          {m.goal} <em>at {m.business}.</em>
        </h1>
      </header>
      <CallStage state="ready" business={m.business} idle={`Line calls ${m.business} for you`} />
      <div className="signal" aria-hidden />
      <div className="screen-body">
        <section className="mission-facts" aria-label="What Line knows">
          {m.plan && (
            <article className="card plan">
              <header className="card-head">Current plan</header>
              <p className="card-title">{m.plan.name}</p>
              <p className="offer-price">
                ${m.plan.price}
                <span>/mo</span>
              </p>
              <p className="card-note">{m.plan.note}</p>
              <ReceiptLine {...m.plan.receipt} />
            </article>
          )}
          {m.leverage.length > 0 && <h2 className="section-title">What Line knows</h2>}
          <ul className="leverage">
            {m.leverage.map((item) => {
              const Icon = icons[item.kind];
              return (
                <li key={item.text} className="card">
                  <p className="leverage-text">
                    <Icon aria-hidden size={16} />
                    {item.text}
                  </p>
                  {item.quote && <blockquote className="offer-leverage">{item.quote}</blockquote>}
                  <ReceiptLine {...item.receipt} />
                </li>
              );
            })}
          </ul>
        </section>

        <aside className="card controls" aria-label="Your limits">
          {m.plan && m.target && target !== undefined && (
            <label className="target">
              <span className="card-head">Target price</span>
              <span className="target-value">
                ${target}
                <span>/mo · saves ${m.plan.price - target}/mo</span>
              </span>
              <input
                type="range"
                min={m.target.min}
                max={m.plan.price}
                step={1}
                value={target}
                onChange={(e) => setTarget(Number(e.target.value))}
                style={{ "--pct": `${((target - m.target.min) / (m.plan.price - m.target.min)) * 100}%` } as CSSProperties}
              />
              <span className="target-scale" aria-hidden>
                <span>${m.target.min}</span>
                <span>${m.plan.price} now</span>
              </span>
            </label>
          )}
          <fieldset className="red-lines">
            <legend className="card-head">Red lines</legend>
            {m.redLines.map((r) => (
              <label key={r.id} className="switch">
                <input type="checkbox" role="switch" checked={redLines.has(r.id)} onChange={() => toggle(r.id)} />
                {r.label}
              </label>
            ))}
            <p className="card-note">Line never agrees past these, and nothing is agreed until you tap.</p>
          </fieldset>
          <div className="card-actions stack">
            <button className="btn primary" onClick={() => onCall(plan)}>
              <Phone aria-hidden size={15} /> Call
            </button>
            <button className="btn" disabled={!onText} onClick={() => onText?.(plan)}>
              <MessageSquareText aria-hidden size={15} /> Text instead
            </button>
            <button className="btn" disabled={!onScout} onClick={() => onScout?.(plan)}>
              <Radar aria-hidden size={15} /> Scout first
            </button>
            <button className="btn" disabled={!onPractice} onClick={onPractice}>
              <Dumbbell aria-hidden size={15} /> Practice first
            </button>
          </div>
        </aside>
      </div>
    </main>
  );
}
