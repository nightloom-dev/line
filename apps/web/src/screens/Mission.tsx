import type { Address } from "@line/tools-api";
import { Dumbbell, MessageSquareText, MessagesSquare, Phone, Radar, ReceiptText, Scale, Store } from "lucide-react";
import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from "react";
import type { z } from "zod";
import type { SampleName } from "../call/client";
import type { ReceiptProps } from "@line/contract";
import { usd } from "../cards/Offer";
import { ReceiptLine } from "../cards/Receipt";
import { byPromoEnd, daysLeft, promoStatus, type Bill } from "./billStore";

type Receipt = z.infer<typeof ReceiptProps>;

/** What the tools API (`POST /api/tools/mission`) will return; static samples until it lands. */
export type Mission = {
  goal: string;
  business: string;
  plan?: { name: string; price: number; note: string; receipt: Receipt };
  /** `step`: what Line does with the fact on the call, a step of the plan; without it the plan quotes `text`. */
  leverage: { kind: "competitor" | "reports" | "rule" | "listing"; text: string; quote?: string; step?: string; receipt: Receipt }[];
  /** Target monthly price: the slider runs from `min` to the current plan price. */
  target?: { value: number; min: number };
  /**
   * For the plan: a prohibition `refuses` something ("a new contract"); a permission ("may-…") `says` a
   * sentence when on and when off.
   */
  redLines: { id: string; label: string; on: boolean; refuses?: string; says?: { on: string; off: string } }[];
  /** What Scout first looks up and asks; without it there is no scout for this mission. */
  scout?: { query: string; near: string; question: string; onBehalfOf: string };
  /** How to reach the business outside a call: Text mode and follow-ups. */
  contact?: { phone?: string; email?: string; address?: Address };
};

/** What the user set before the call. */
/** `phone`: on the public site, the visitor's own number (E.164), which the live call rings. */
export type CallPlan = { target?: number; redLines: string[]; phone?: string };

/** A US or Canada number as typed ("(415) 555-2671", "+1 415…") → +1 and ten digits, or undefined. */
export const usPhone = (typed: string) => {
  const digits = typed.replace(/\D/g, "").replace(/^1(?=\d{10}$)/, "");
  return /^[2-9]\d{2}[2-9]\d{6}$/.test(digits) ? `+1${digits}` : undefined;
};

/** A call made before this one, and what it saved per month. */
export type EarlierCall = { date: string; business: string; result: string; minutes: number; saved: number };

/** The user's bills and earlier calls; `sample` when they are the made-up ones below. */
export type Account = { bills: Bill[]; calls: EarlierCall[]; sample?: boolean };

/** A permission the user may turn on ("may-…"), as opposed to a prohibition. */
export const permission = (r: { id: string }) => r.id.startsWith("may-");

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
        step: "Names Cascade Fiber: 500 Mbps for $45/mo at your address, no contract.",
        receipt: { source: "Monid web search", cost: 0.004, detail: "Plans at the address" },
      },
      {
        kind: "reports",
        text: "4 customers in the last 3 months got $50–55/mo from the loyalty team after asking to cancel.",
        step: "Asks for the loyalty team: 4 customers got $50–55/mo there in the last 3 months.",
        receipt: { source: "Monid Reddit search", cost: 0.003, detail: "r/Brightwave, 90 days" },
      },
      {
        kind: "rule",
        text: "FCC broadband consumer labels",
        quote: "Providers must show the monthly price and the price after any introductory period.",
        step: "Asks the price after the promo. FCC broadband labels require providers to state it.",
        receipt: { source: "Vaquill statutes", cost: 0.01, detail: "Federal, internet service" },
      },
    ],
    target: { value: 55, min: 35 },
    redLines: [
      { id: "no-contract", label: "No new contract", on: true, refuses: "a new contract" },
      { id: "keep-speed", label: "Keep 500 Mbps or faster", on: true, refuses: "a speed under 500 Mbps" },
      { id: "no-bundle", label: "No TV or phone bundle", on: true, refuses: "a TV or phone bundle" },
      {
        id: "may-cancel",
        label: "Line may say I will cancel",
        on: false,
        says: { on: "May say you'll cancel if the offer stays above target.", off: "Won't say you'll cancel." },
      },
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
        step: "Asks for the cassette the store site lists as in stock, and to hold it until 7 pm.",
        receipt: { source: "Monid business lookup", cost: 0.002, detail: "Store site and hours" },
      },
    ],
    redLines: [
      { id: "no-payment", label: "No payment over the phone", on: true, refuses: "a payment over the phone" },
      { id: "hold-only", label: "Hold only, no order", on: true, refuses: "an order instead of a hold" },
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

/** The sample user's bills and earlier calls: the Mission shows them until this browser saves bills of its own. */
export const sampleAccount: Account = {
  sample: true,
  bills: [
    { id: "sample-internet", name: "Internet 500", provider: "Brightwave Internet", price: 89, promoEnds: "2026-10-31" },
    { id: "sample-mobile", name: "Unlimited, 2 lines", provider: "Kestrel Mobile", price: 96, promoEnds: "2027-01-09" },
    { id: "sample-gym", name: "Membership", provider: "Ironside Fitness", price: 34, promoEnds: "2027-09-14" },
    { id: "sample-stream", name: "Premium", provider: "Halcyon Stream", price: 18.99, promoEnds: "2027-10-20" },
  ],
  calls: [
    { date: "2026-12-09", business: "Kestrel Mobile", result: "No deal: $84/mo needed a 24-month contract, a red line", minutes: 17, saved: 0 },
    { date: "2026-11-12", business: "Ironside Fitness", result: "Membership lowered from $49 to $34/mo, no new contract", minutes: 9, saved: 15 },
    { date: "2026-10-20", business: "Halcyon Stream", result: "Rise to $24.99 waived for 12 months, stays $18.99", minutes: 6, saved: 6 },
  ],
};

export type Step = { label: string; text: string; you?: boolean };

/** Where on the call each kind of fact is used; the plan lists them in this order. */
const usedAt = { reports: "Phone menu", competitor: "Leverage", listing: "Leverage", rule: "Every offer" } as const;
const callOrder = Object.keys(usedAt);
const either = new Intl.ListFormat("en", { type: "disjunction" });

/** How Line will run the call: built from what Line knows, the target and the red lines that are on. */
export function planSteps(m: Mission, target: number | undefined, on: ReadonlySet<string>): Step[] {
  const refused = m.redLines.filter((r) => on.has(r.id) && !permission(r)).map((r) => r.refuses ?? r.label.toLowerCase());
  const refusal = refused.length > 0 && either.format(refused);
  const limits = [
    target !== undefined && `Holds out for $${target}/mo.`,
    refusal && `${refusal[0]!.toUpperCase()}${refusal.slice(1)} is refused before it is said.`,
    ...m.redLines.filter(permission).map((r) => (on.has(r.id) ? (r.says?.on ?? `${r.label}.`) : r.says?.off)),
  ].filter((s): s is string => !!s);
  const facts = m.leverage.toSorted((a, b) => callOrder.indexOf(a.kind) - callOrder.indexOf(b.kind));
  return [
    { label: "Opening", text: `Says it is an AI assistant calling for ${customer.name}, and that the call may be recorded.` },
    ...facts.map((f) => ({ label: usedAt[f.kind], text: f.step ?? f.text })),
    ...(limits.length > 0 ? [{ label: "Your limits", text: limits.join(" ") }] : []),
    { label: "Your move", text: "Each offer comes to you as a card. Nothing is agreed until you tap.", you: true },
  ];
}

/** "Oct 31", with the year when the date is half a year or more away. */
const shortDay = (iso: string, today = new Date()) =>
  new Date(`${iso}T12:00`).toLocaleDateString("en-US", {
    month: "short",
    day: "numeric",
    year: Math.abs(daysLeft(iso, today)) > 183 ? "numeric" : undefined,
  });

/** A bill's promo, as the bills list says it; `soon` when it has ended or ends within 30 days. */
export function promoLine(b: Bill, today = new Date()) {
  if (!b.promoEnds) return { text: "No promo end date", soon: false };
  const n = daysLeft(b.promoEnds, today);
  const d = shortDay(b.promoEnds, today);
  const text = n < 0 ? `Promo ended ${d}` : n <= 30 ? `Promo ${promoStatus(b.promoEnds, today)}, ${d}` : `Promo ends ${d}`;
  return { text, soon: n <= 30 };
}

/** The number runs to `to` (ease-out, 240 ms) instead of jumping; with reduced motion it jumps. */
function useRunning(to: number | undefined) {
  const [shown, setShown] = useState(to);
  const at = useRef(to);
  useEffect(() => {
    if (to === undefined || at.current === undefined || window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) {
      setShown((at.current = to));
      return;
    }
    const from = at.current;
    if (from === to) return;
    let t0: number | undefined; // the first frame's time: the frames' clock, not performance.now()
    let frame = requestAnimationFrame(function step(now) {
      t0 ??= now;
      const k = Math.min(1, (now - t0) / 240);
      setShown((at.current = Math.round(from + (to - from) * (1 - (1 - k) ** 3))));
      if (k < 1) frame = requestAnimationFrame(step);
    });
    return () => cancelAnimationFrame(frame);
  }, [to]);
  return shown;
}

const icons = { competitor: Store, reports: MessagesSquare, rule: Scale, listing: Store };

type Props = {
  mission: Mission;
  /** The user's bills and earlier calls; a part without data is left out. */
  account?: Account;
  onCall: (plan: CallPlan) => void;
  /** The public site: a live call rings the visitor's phone, so the Mission asks for it. */
  askPhone?: boolean;
  /** Text and Scout arrive with their own tasks; without a handler the button is off. */
  onText?: (plan: CallPlan) => void;
  onScout?: (plan: CallPlan) => void;
  /** A rehearsal against an AI operator; only for a mission with a plan to bargain over. */
  onPractice?: () => void;
  onBills?: () => void;
  /** Opens the Mission for another of the user's bills; without it the bills are a plain list. */
  onBill?: (bill: Bill) => void;
  /** More of the page, under the earlier calls. */
  children?: ReactNode;
};

/** Before the call: the goal, what Line knows and how it will use it, the limits the user sets, their bills and calls. */
export function Mission({ mission: m, account, onCall, askPhone, onText, onScout, onPractice, onBills, onBill, children }: Props) {
  const [target, setTarget] = useState(m.target?.value);
  const [redLines, setRedLines] = useState(() => new Set(m.redLines.filter((r) => r.on).map((r) => r.id)));
  const shown = useRunning(target);
  const [typed, setTyped] = useState("");
  const phone = usPhone(typed);
  const plan: CallPlan = { target, redLines: [...redLines], phone };
  const toggle = (id: string) =>
    setRedLines((all) => {
      const next = new Set(all);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  const lookups = m.leverage.reduce((sum, l) => sum + l.receipt.cost, 0);
  const bills = byPromoEnd(account?.bills ?? []);
  const current = bills.find((b) => b.provider === m.business && b.name === m.plan?.name);
  const calls = account?.calls ?? [];
  const saved = calls.reduce((sum, c) => sum + c.saved, 0);

  return (
    <main className="screen mission">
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
      <div className="signal" aria-hidden />
      <div className="screen-body mission-body">
        <div className="mission-col">
          {m.plan && (
            <article className="card plan" aria-labelledby="plan-head">
              <h2 className="card-head" id="plan-head">
                Current plan
              </h2>
              <p className="card-title">{m.plan.name}</p>
              <p className="offer-price">
                ${m.plan.price}
                <span>/mo</span>
              </p>
              <p className="card-note">{m.plan.note}</p>
              <ReceiptLine {...m.plan.receipt} />
            </article>
          )}

          {m.leverage.length > 0 && (
            <section className="mission-knows" aria-labelledby="knows-head">
              <div className="sec-head">
                <h2 className="section-title" id="knows-head">
                  What Line knows
                </h2>
                <span className="sec-aside">
                  {m.leverage.length} lookup{m.leverage.length === 1 ? "" : "s"} · ${+lookups.toFixed(3)}
                </span>
              </div>
              <ul className="leverage">
                {m.leverage.map((item) => {
                  const Icon = icons[item.kind];
                  return (
                    <li key={item.text}>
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
          )}

          <section className="mission-run" aria-labelledby="run-head">
            <div className="sec-head">
              <h2 className="section-title" id="run-head">
                How Line will run the call
              </h2>
              <span className="sec-aside">From your limits and what Line knows</span>
            </div>
            <ol className="line run-steps">
              {planSteps(m, target, redLines).map((step, i) => (
                <li key={step.label + i} data-you={step.you ? "" : undefined}>
                  <p className="item-meta">
                    <b>{i + 1}</b> {step.label}
                  </p>
                  <p>{step.text}</p>
                </li>
              ))}
            </ol>
          </section>
        </div>

        <div className="mission-col">
          <section className="card controls" aria-label="Your limits">
            {m.plan && m.target && target !== undefined && shown !== undefined && (
              <label className="target">
                <span className="card-head">Target price</span>
                <span className="target-value">
                  ${shown}
                  <span>/mo · saves ${m.plan.price - shown}/mo</span>
                </span>
                <input
                  type="range"
                  min={m.target.min}
                  max={m.plan.price}
                  step={1}
                  value={target}
                  aria-valuetext={`$${target} a month`}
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
            <div className="mission-actions">
              {askPhone && (
                <label className="form-field">
                  <span className="card-head">Your phone (US or Canada)</span>
                  <input
                    className="field"
                    type="tel"
                    autoComplete="tel"
                    placeholder="+1 415 555 2671"
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                  />
                  <span className="card-note">Line calls this number. You answer as the business and steer Line from this screen.</span>
                </label>
              )}
              <button className="btn primary" disabled={askPhone && !phone} onClick={() => onCall(plan)}>
                <Phone aria-hidden size={16} /> Call {m.business}
              </button>
              <div className="mission-more">
                <button className="btn" disabled={!onText} onClick={() => onText?.(plan)}>
                  <MessageSquareText aria-hidden size={14} /> Text
                </button>
                <button className="btn" disabled={!onScout} onClick={() => onScout?.(plan)}>
                  <Radar aria-hidden size={14} /> Scout
                </button>
                <button className="btn" disabled={!onPractice} onClick={onPractice}>
                  <Dumbbell aria-hidden size={14} /> Practice
                </button>
              </div>
              <p className="card-note">Text instead, scout up to 5 businesses first, or practice on an AI operator.</p>
            </div>
          </section>

          {bills.length > 0 && (
            <section className="mission-bills" aria-labelledby="bills-head">
              <div className="sec-head">
                <h2 className="section-title" id="bills-head">
                  Your bills
                </h2>
                <span className="sec-aside">{usd(Math.round(bills.reduce((sum, b) => sum + b.price, 0) * 100) / 100)}/mo</span>
              </div>
              <ul className="bill-list">
                {bills.map((b) => {
                  const promo = promoLine(b);
                  return (
                    <li key={b.id} data-now={b === current ? "" : undefined} data-soon={promo.soon ? "" : undefined}>
                      <p className="bill-name">
                        <span className="label">{b.provider}</span>
                        {onBill && b !== current ? (
                          <button className="link" onClick={() => onBill(b)}>
                            {b.name}
                          </button>
                        ) : (
                          b.name
                        )}
                      </p>
                      <p className="bill-price">
                        {usd(b.price)}
                        <span>/mo</span>
                      </p>
                      <p className="bill-meta">
                        {promo.text}
                        {b === current && ". This mission"}
                      </p>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>

        {calls.length > 0 && (
          <section className="mission-calls" aria-labelledby="calls-head">
            <div className="sec-head">
              <h2 className="section-title" id="calls-head">
                Earlier calls
              </h2>
              <span className="sec-aside">Since {shortDay(calls.reduce((a, c) => (c.date < a ? c.date : a), calls[0]!.date))}</span>
            </div>
            <table className="calls-table">
              <thead>
                <tr>
                  <th scope="col">Date</th>
                  <th scope="col">Business</th>
                  <th scope="col">Result</th>
                  <th scope="col" className="num calls-min">
                    Min
                  </th>
                  <th scope="col" className="num">
                    Saved
                  </th>
                </tr>
              </thead>
              <tbody>
                {calls.map((c) => (
                  <tr key={c.date + c.business}>
                    <td className="calls-date">
                      <time dateTime={c.date}>{shortDay(c.date)}</time>
                    </td>
                    <td className="calls-who">{c.business}</td>
                    <td>{c.result}</td>
                    <td className="num calls-min">{c.minutes}</td>
                    <td className="num calls-saved">{c.saved ? `${usd(c.saved)}/mo` : "$0"}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                <tr>
                  <td colSpan={3}>
                    {calls.length} call{calls.length === 1 ? "" : "s"}, {calls.reduce((sum, c) => sum + c.minutes, 0)} minutes
                  </td>
                  <td className="calls-min" />
                  <td className="num">
                    <span className="calls-total">
                      {usd(saved)}
                      <span>/mo</span>
                    </span>
                  </td>
                </tr>
              </tfoot>
            </table>
            <p className="card-note">{usd(Math.round(saved * 1200) / 100)} a year so far, before this call.</p>
          </section>
        )}
      </div>
      {children}
      {account?.sample && (
        <p className="mission-foot">Sample data: {m.business} and the other businesses are made up; bills and earlier calls are examples.</p>
      )}
    </main>
  );
}
