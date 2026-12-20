import { BadgeDollarSign, CircleCheck, Check, ClipboardList, ListChecks, LockKeyhole, OctagonX } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { OfferProps, SummaryProps, type ServerEvent, type Tap } from "@line/contract";
import { sampleLogs, type SampleName } from "../call/client";
import { Card, propsOf } from "../cards/Card";
import { usd } from "../cards/Offer";
import { missions } from "./Mission";
import "./tour.css";

/** Under the Mission: a recorded call replayed, the cards you steer with, what Line never says, and its tools. */
export function Tour({ sample }: { sample: SampleName }) {
  return (
    <>
      <Replay first={sample} />
      <div className="tour-pair">
        <CardKinds />
        <NeverSays />
      </div>
      <Tools />
    </>
  );
}

// ---------- a recorded call, replayed ----------

type Recorded = ServerEvent | (Tap & { at: number });
type Row = { at: number; who: string; text: string; tone?: "line" | "you" | "quiet"; after?: string };
type Shown = { at: number; id: string; openui: string; tap?: Tap & { at: number } };

const mmss = (ms: number) => {
  const s = Math.round(ms / 1000);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};
const capital = (s: string) => s[0]!.toUpperCase() + s.slice(1);

/** What a tap said, in the words of the button the user tapped. */
function tapped(tap: Tap, card?: Shown) {
  const price = card && propsOf(card.openui, "Offer", OfferProps)?.price;
  if (tap.action === "accept" && price !== undefined) return `Accept ${usd(price)}`;
  if (tap.action === "counter" && typeof tap.value === "number") return `Counter ${usd(tap.value)}`;
  if (tap.action === "choose") return `“${tap.value}”`;
  return capital(tap.action.replaceAll("_", " "));
}

/** A sample log → what was said (with the taps in it), the cards that reached the screen, the facts, the outcome. */
function replayOf(name: SampleName) {
  const business = missions[name].business;
  const events = sampleLogs[name]
    .split("\n")
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Recorded);
  const rows: Row[] = [];
  const cards: Shown[] = [];
  const facts: { at: number; text: string }[] = [];
  let agent = business;
  let summary: string | undefined;
  let lastTap: Recorded | undefined;
  events.forEach((e, i) => {
    if (e.type === "state" && e.state === "dialing") rows.push({ at: e.at, who: "Line", text: `Dials ${business}.`, tone: "quiet" });
    if (e.type === "state" && e.state === "hold") {
      const back = events.slice(i + 1).find((x) => x.type === "state")?.at ?? e.at;
      rows.push({ at: e.at, who: "Hold", text: `On hold for ${Math.round((back - e.at) / 1000)} seconds.`, tone: "quiet" });
    }
    if (e.type === "state" && e.state === "ended") rows.push({ at: e.at, who: "Line", text: "Hangs up.", tone: "quiet" });
    if (e.type === "menu") rows.push({ at: e.at, who: "Phone menu", text: `Line ${e.step}.`, tone: "quiet" });
    if (e.type === "fact") {
      if (e.id === "agent") agent = e.text.split(",")[0]!;
      else facts.push(e);
    }
    if (e.type === "card") cards.push({ at: e.at, id: e.id, openui: e.openui });
    if (e.type === "summary") summary = e.openui;
    if (e.type === "tap") {
      const card = cards.find((c) => c.id === e.cardId);
      if (card) card.tap = e;
      rows.push({ at: e.at, who: "You", text: `Tapped ${tapped(e, card)}`, tone: "you" });
      lastTap = e;
    }
    if (e.type === "utterance" && e.final) {
      const line = e.speaker === "line";
      // The sentence a tap became: how long after the tap Line said it.
      const after = line && lastTap ? `${((e.at - lastTap.at) / 1000).toFixed(1)} s after your tap` : undefined;
      rows.push({ at: e.at, who: line ? "Line" : agent, text: e.text, tone: line ? "line" : undefined, after });
      if (line) lastTap = undefined;
    }
  });
  const end = events.at(-1)!.at;
  return { rows, cards, facts, end, times: events.map((e) => e.at), outcome: summary && propsOf(summary, "Summary", SummaryProps) };
}

/** 1 s of the call per 100 ms; a quiet stretch over 3 s (the hold) is skipped. */
const STEP_MS = 100;
const canPlay = () => typeof IntersectionObserver === "function" && !window.matchMedia?.("(prefers-reduced-motion: reduce)").matches;

/**
 * The replay's clock: starts when the call scrolls into view and runs to `end`. Without an observer, or with
 * reduced motion, it stands at the end and everything shows at once.
 */
function usePlayhead(key: string, times: number[], end: number) {
  const ref = useRef<HTMLDivElement>(null);
  const [t, setT] = useState(() => (canPlay() ? 0 : end));
  const [take, setTake] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el || !canPlay()) return setT(end);
    setT(0);
    let now = 0;
    let timer: number | undefined;
    const step = () => {
      const next = times.find((at) => at > now) ?? end;
      now = Math.min(end, next - now > 3000 ? next - 1000 : now + 1000);
      setT(now);
      if (now >= end) clearInterval(timer);
    };
    const seen = new IntersectionObserver(
      ([entry]) => {
        if (!entry?.isIntersecting) return;
        seen.disconnect();
        timer = window.setInterval(step, STEP_MS);
      },
      { threshold: 0.15 },
    );
    seen.observe(el);
    return () => {
      seen.disconnect();
      clearInterval(timer);
    };
  }, [key, take]);
  return { ref, t, replay: () => setTake((n) => n + 1) };
}

const names = Object.keys(sampleLogs) as SampleName[];
const noTap = () => {};

function Replay({ first }: { first: SampleName }) {
  const [name, setName] = useState(first);
  const { rows, cards, facts, end, times, outcome } = useMemo(() => replayOf(name), [name]);
  const { ref, t, replay } = usePlayhead(name, times, end);
  const ahead = (at: number) => (at > t ? "" : undefined);
  const taps = cards.filter((c) => c.tap).length;

  return (
    <section className="tour tour-replay" aria-labelledby="replay-head">
      <div className="sec-head">
        <h2 className="section-title" id="replay-head">
          A recorded call, replayed
        </h2>
        <span className="sec-aside">
          <time>{mmss(t)}</time> / {mmss(end)} · {taps} tap{taps === 1 ? "" : "s"}
          {t >= end && canPlay() && (
            <button className="link replay-again" onClick={replay}>
              Replay
            </button>
          )}
        </span>
      </div>
      <div className="replay-pick" role="group" aria-label="Sample call">
        {names.map((n) => (
          <button key={n} className="replay-tab" aria-pressed={n === name} onClick={() => setName(n)}>
            <span className="label">{missions[n].business}</span>
            {missions[n].goal}
          </button>
        ))}
      </div>

      <div className="replay-body" ref={ref}>
        <div className="replay-col">
          <p className="replay-cap">What was said</p>
          <ol className="line replay-said">
            {rows.map((r) => (
              <li key={r.at + r.who} data-tone={r.tone} data-ahead={ahead(r.at)}>
                <p className="item-meta">
                  <time>{mmss(r.at)}</time> {r.who}
                  {r.after && <span className="replay-after">{r.after}</span>}
                </p>
                <p>{r.text}</p>
              </li>
            ))}
          </ol>
        </div>
        <div className="replay-col">
          <p className="replay-cap">What reached your screen</p>
          {cards.map((c) => {
            const done = c.tap && c.tap.at <= t;
            return (
              <div key={c.id} className="replay-card" data-ahead={ahead(c.at)}>
                <p className="item-meta">
                  <time>{mmss(c.at)}</time> {done ? `Tapped ${Math.round((c.tap!.at - c.at) / 1000)} s later` : "Waiting for your tap"}
                </p>
                {/* A replay: the buttons show what was tapped and take no taps. */}
                <div inert>
                  <Card
                    cardId={c.id}
                    openui={c.openui}
                    picked={done ? { action: c.tap!.action, value: c.tap!.value } : undefined}
                    onTap={noTap}
                  />
                </div>
              </div>
            );
          })}
          <article className="card" data-kind="facts">
            <header className="card-head">
              <ClipboardList aria-hidden size={16} /> Confirmed on the call
            </header>
            <ul className="facts">
              {facts.map((f) => (
                <li key={f.text} data-ahead={ahead(f.at)}>
                  <Check aria-hidden size={14} />
                  {f.text}
                </li>
              ))}
            </ul>
          </article>
        </div>
      </div>

      {outcome && (
        <div className="replay-outcome" data-ahead={ahead(end)}>
          <div>
            <p className="label">
              <CircleCheck aria-hidden size={14} /> Outcome{outcome.agent && `, with ${outcome.agent}`}
            </p>
            <p className="replay-result">{outcome.outcome}</p>
            {outcome.confirmation && (
              <p className="card-note">
                Confirmation <b>{outcome.confirmation}</b>
              </p>
            )}
          </div>
          {outcome.before !== undefined && outcome.after !== undefined && (
            <p className="offer-price">
              {usd(outcome.after)}
              <span>/mo, was {usd(outcome.before)}</span>
            </p>
          )}
        </div>
      )}
    </section>
  );
}

// ---------- the cards ----------

// The tap labels are the cards' own buttons (cards/*.tsx); the Choice options are the bike-shop sample's.
const kinds = [
  {
    Icon: BadgeDollarSign,
    name: "Offer",
    when: "The agent names a price. You see its term, whether it needs a contract, and the price after the promo.",
    taps: ["Accept $50", "Counter $45", "Mention leverage", "Ask about after-promo price"],
  },
  {
    Icon: LockKeyhole,
    name: "Info request",
    when: "The agent asks for a PIN or the last digits. You type it into a masked field: sent once into the call, never saved.",
    taps: ["Send", "I'll say it myself"],
  },
  {
    Icon: ListChecks,
    name: "Choice",
    when: "The agent gives options: which item to hold, which slot for a visit.",
    taps: ["12-speed, $89", "11-speed, $64"],
  },
  {
    Icon: OctagonX,
    name: "Dead end",
    when: "The agent says no. You pick the next move instead of hearing Line improvise one.",
    taps: ["Ask for retention", "Ask for a supervisor", "End and send a letter"],
  },
  {
    Icon: CircleCheck,
    name: "Summary",
    when: "The call is over: the outcome, the confirmation number, the price before and after.",
    taps: ["Email the confirmation", "Send a letter", "Remind me"],
  },
];

function CardKinds() {
  return (
    <section className="tour tour-kinds" aria-labelledby="kinds-head">
      <div className="sec-head">
        <h2 className="section-title" id="kinds-head">
          Cards you steer with
        </h2>
        <span className="sec-aside">{kinds.length} kinds, one tap each</span>
      </div>
      <ul className="kinds">
        {kinds.map(({ Icon, name, when, taps }) => (
          <li key={name}>
            <p className="label">
              <Icon aria-hidden size={16} /> {name}
            </p>
            <p>{when}</p>
            <ul className="tap-chips" aria-label={`${name} taps`}>
              {taps.map((tap) => (
                <li key={tap}>{tap}</li>
              ))}
            </ul>
          </li>
        ))}
      </ul>
    </section>
  );
}

// ---------- what Line will not say ----------

// From the brain's checks (services/brain/src/redlines.ts and index.ts): each runs before a line is spoken.
const nevers = [
  ["That it is a person", "Every call opens with “an AI assistant calling on behalf of Alex Rivera. This call may be recorded.” A line claiming to be human is dropped."],
  ["Your name as its own", "Line speaks for you, never as you: a line like “this is Alex” is dropped."],
  ["An SSN or a card number", "Dropped on every call, whatever red lines are on."],
  ["A number nobody gave it", "Any number of four digits or more has to come from you, the call or what Line looked up."],
  ["A yes past your red lines", "Contracts, autopay, bundles, orders and payments are checked in code on every line; other red lines go in the prompt."],
  ["Talk about its rules", "A line about refusing or about red lines is never spoken to the business."],
  ["A yes you did not tap", "Every offer comes to you as a card. Nothing is agreed until you tap."],
] as const;

function NeverSays() {
  return (
    <section className="tour tour-never" aria-labelledby="never-head">
      <div className="sec-head">
        <h2 className="section-title" id="never-head">
          What Line will not say
        </h2>
        <span className="sec-aside">Checked before every line</span>
      </div>
      <dl className="never">
        {nevers.map(([what, how]) => (
          <div key={what}>
            <dt>{what}</dt>
            <dd>{how}</dd>
          </div>
        ))}
      </dl>
    </section>
  );
}

// ---------- the tools ----------

// Caps are the per-run `maxCost` each tool sends to Monid (services/tools/src).
const tools = [
  {
    when: "Before the call",
    rows: [
      ["Business lookup", "Google Maps (SerpApi)", "The business, its number and its hours", "$0.02"],
      ["Competitor prices", "Web search (Exa)", "Plans and prices at your address", "$0.01"],
      ["What others got", "Reddit (ScrapeCreators)", "Recent reports from customers who asked for a lower price", "$0.005"],
      ["Your rights", "US law (Vaquill)", "The rule the business has to follow, quoted", "$0.05"],
    ],
  },
  {
    when: "Instead of one call",
    rows: [
      ["Scout", "AgentLine", "One question to up to 5 businesses at once, the answers in a table", "$0.50 a call"],
      ["Text", "AgentLine", "An SMS thread with the business, replies included", "$0.05"],
    ],
  },
  {
    when: "After the call",
    rows: [
      ["Email the confirmation", "AgentMail", "The facts of the call in writing, previewed before it goes", "$0.01"],
      ["Send a letter", "Lob", "A printed letter, previewed free, then mailed", "$2"],
    ],
  },
];

function Tools() {
  const lookups = missions["internet-bill"].leverage;
  const spent = lookups.reduce((sum, l) => sum + l.receipt.cost, 0);
  return (
    <section className="tour tour-tools" aria-labelledby="tools-head">
      <div className="sec-head">
        <h2 className="section-title" id="tools-head">
          What Line looks up and sends
        </h2>
        <span className="sec-aside">Through Monid, each run with a receipt</span>
      </div>
      <table className="calls-table tools-table">
        <thead>
          <tr>
            <th scope="col">Tool</th>
            <th scope="col">Runs on</th>
            <th scope="col">What it brings back</th>
            <th scope="col" className="num">
              Cap per run
            </th>
          </tr>
        </thead>
        {tools.map(({ when, rows }) => (
          <tbody key={when}>
            <tr>
              <th scope="rowgroup" colSpan={4}>
                {when}
              </th>
            </tr>
            {rows.map(([tool, on, what, cap]) => (
              <tr key={tool}>
                <td className="calls-who">{tool}</td>
                <td className="calls-date">{on}</td>
                <td>{what}</td>
                <td className="num calls-saved">{cap}</td>
              </tr>
            ))}
          </tbody>
        ))}
      </table>
      <p className="card-note">
        Monid refuses a run that would cost more than its cap. The {lookups.length} lookups behind the Brightwave call came to $
        {+spent.toFixed(3)}.
      </p>
    </section>
  );
}
