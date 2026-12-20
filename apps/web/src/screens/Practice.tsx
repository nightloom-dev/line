import { ArrowLeft, Dumbbell, RotateCcw, Share2, Trophy } from "lucide-react";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { z } from "zod";
import { connectCall, ofType, practiceLog, replayCall, type Call } from "../call/client";
import { Card, propsOf } from "../cards/Card";
import { SummaryProps, type ClientEvent, type Persona, type ServerEvent } from "@line/contract";
import { usd } from "../cards/Offer";
import { Savings, savingOf } from "../cards/Summary";
import { LiveCall, NotCalled, PracticeNote } from "./LiveCall";

/** How a practice went: monthly price at the start and at the end, saved a year, taps it took. */
export type PracticeResult = { start: number; final: number; perYear: number; moves: number };

const resultOf = (start: number, final: number, moves: number): PracticeResult => ({
  start,
  final,
  perYear: savingOf(start, final).year,
  moves,
});

/** The result once the practice has its summary: the prices the summary names, and the user's taps. */
export function practiceResult(events: ServerEvent[], moves: number): PracticeResult | undefined {
  const summary = events.findLast(ofType("summary"));
  const p = summary && propsOf(summary.openui, "Summary", SummaryProps);
  return p?.before != null && p.after != null ? resultOf(p.before, p.after, moves) : undefined;
}

/** A shared result opens at `/#practice-result?from=89&to=55&moves=3`. */
export const RESULT_HASH = "#practice-result";

/** The share link: the result's three figures and nothing else (no name, no number, no transcript). */
export const shareLink = (r: PracticeResult, origin = location.origin + import.meta.env.BASE_URL.replace(/\/$/, "")) =>
  `${origin}/${RESULT_HASH}?${new URLSearchParams({ from: String(r.start), to: String(r.final), moves: String(r.moves) })}`;

const price = z.string().regex(/^\d{1,5}(\.\d{1,2})?$/).transform(Number);
const Shared = z
  .object({ from: price, to: price, moves: z.string().regex(/^\d{1,3}$/).transform(Number) })
  .refine((r) => r.from > 0 && r.to <= r.from);

/** The result a link's hash carries; undefined when it carries none or was edited into nonsense. */
export function readShared(hash: string): PracticeResult | undefined {
  if (!hash.startsWith(`${RESULT_HASH}?`)) return undefined;
  const r = Shared.safeParse(Object.fromEntries(new URLSearchParams(hash.slice(RESULT_HASH.length + 1))));
  return r.success ? resultOf(r.data.from, r.data.to, r.data.moves) : undefined;
}

const movesText = (n: number) => `${n} ${n === 1 ? "move" : "moves"}`;

function ResultCard({ result: r, children }: { result: PracticeResult; children: ReactNode }) {
  return (
    <article className="card" aria-label="Practice result">
      <header className="card-head">
        <Trophy aria-hidden size={16} /> Practice result
      </header>
      <Savings before={r.start} after={r.final} />
      <dl className="summary-facts">
        <div>
          <dt>Start</dt>
          <dd>{usd(r.start)}/mo</dd>
        </div>
        <div>
          <dt>Final</dt>
          <dd>{usd(r.final)}/mo</dd>
        </div>
        <div>
          <dt>Saved a year</dt>
          <dd>{usd(r.perYear)}</dd>
        </div>
        <div>
          <dt>Moves</dt>
          <dd>{r.moves}</dd>
        </div>
      </dl>
      <div className="card-actions">{children}</div>
    </article>
  );
}

/**
 * The operator for a mission's plan: it starts at the plan's price and will not go below a floor the
 * screen never shows (62% of the price).
 */
export const personaFor = (business: string, plan: { name: string; price: number }): Persona => ({
  company: business,
  product: plan.name,
  price: plan.price,
  floor: Math.round(plan.price * 0.62),
  style: "friendly but firm",
});

type Props = {
  speed?: number;
  /** With a persona, practice against the AI operator on the call service; without one, the recording. */
  persona?: Persona;
  /** The mission's target price: the operator's offers get counter buttons from it. */
  target?: number;
  /** The mission's red lines, as labels: the practice refuses to cross them like a real call. */
  redLines?: string[];
  onExit: () => void;
};

/** Practice: the live-call screen against an AI operator with a hidden floor, then a result to share. */
export function Practice({ speed = 1, persona, target, redLines, onExit }: Props) {
  const [round, setRound] = useState(0); // Practice again starts the next round
  const [events, setEvents] = useState<ServerEvent[]>([]);
  const [moves, setMoves] = useState(0);
  const call = useRef<Call | null>(null);
  useEffect(() => {
    setEvents([]);
    setMoves(0);
    const onEvent = (e: ServerEvent) => setEvents((all) => [...all, e]);
    // With ?live the brain plays the operator over /ws/call/:id. ponytail: otherwise the recorded practice
    // plays (always the $89 internet bill, the same path whatever the user taps), as it does in the e2e.
    const c = (call.current = persona
      ? connectCall(crypto.randomUUID(), { type: "start", practice: persona, target, redLines }, onEvent)
      : replayCall(practiceLog, onEvent, speed));
    return () => c.close();
  }, [round, speed, target, redLines?.join("|"), persona && JSON.stringify(persona)]); // the parent builds a new persona object each render
  const send = (event: ClientEvent) => {
    if (event.type === "tap") setMoves((n) => n + 1);
    call.current?.send(event);
  };

  const result = practiceResult(events, moves);
  const summary = events.findLast(ofType("summary"));
  const again = () => setRound((n) => n + 1);
  const error = events.find(ofType("error"));
  if (error) return <NotCalled business="Practice operator" message={error.message} onExit={onExit} />;
  if (result) return <Done result={result} recorded={!persona} onAgain={again} onExit={onExit} />;
  // A summary without both prices (the operator never named a final one): show it as it is.
  if (summary)
    return (
      <main className="screen">
        <header className="screen-head">
          <p className="eyebrow">Practice result</p>
          <h1>No final price this time.</h1>
        </header>
        <div className="screen-body">
          <section className="summary-main" aria-label="Outcome">
            <Card cardId="summary" openui={summary.openui} onTap={() => {}} />
            <div className="card-actions">
              <button className="btn primary" onClick={again}>
                <RotateCcw aria-hidden size={15} /> Practice again
              </button>
              <button className="btn" onClick={onExit}>
                <ArrowLeft aria-hidden size={15} /> Back to mission
              </button>
            </div>
          </section>
        </div>
      </main>
    );
  return <LiveCall key={round} events={events} send={send} business="Practice operator" practice sample={!persona} onExit={onExit} />;
}

function Done({ result, recorded, onAgain, onExit }: { result: PracticeResult; recorded: boolean; onAgain: () => void; onExit: () => void }) {
  const [link, setLink] = useState<string>();
  const [note, setNote] = useState<string>();
  const share = () => {
    const url = shareLink(result);
    setLink(url);
    // Both start inside the tap: a share sheet, and on some browsers the clipboard, needs one.
    navigator.clipboard?.writeText(url).then(
      () => setNote("Link copied."),
      () => setNote("Copy the link above."),
    );
    const text = `I talked an AI operator from ${usd(result.start)}/mo down to ${usd(result.final)}/mo in ${movesText(result.moves)}.`;
    navigator.share?.({ title: "Line practice", text, url }).catch(() => {}); // closing the sheet rejects
  };

  return (
    <main className="screen">
      <header className="screen-head">
        <p className="eyebrow">Practice result</p>
        <h1>
          {usd(result.start)} down to {usd(result.final)}. <em>In {movesText(result.moves)}.</em>
        </h1>
      </header>
      <PracticeNote recorded={recorded} />
      <div className="signal" aria-hidden />
      <div className="screen-body">
        <section className="summary-main" aria-label="Outcome">
          <ResultCard result={result}>
            <button className="btn primary" onClick={share}>
              <Share2 aria-hidden size={15} /> Share
            </button>
            <button className="btn" onClick={onAgain}>
              <RotateCcw aria-hidden size={15} /> Practice again
            </button>
          </ResultCard>
          {link && (
            <label className="form-field">
              Share link
              <input className="field" readOnly value={link} onFocus={(e) => e.target.select()} />
            </label>
          )}
          {note && (
            <p className="card-note" role="status">
              {note}
            </p>
          )}
        </section>
        <aside className="call-side">
          <p className="card-note">The link holds only these figures: no name, no phone number, nothing said on the call.</p>
          <button className="btn" onClick={onExit}>
            <ArrowLeft aria-hidden size={15} /> Back to mission
          </button>
        </aside>
      </div>
    </main>
  );
}

/** A result someone shared, read-only; `result` is undefined when the link was broken or edited. */
export function SharedResult({ result, onTry }: { result?: PracticeResult; onTry: () => void }) {
  const tryIt = (
    <button className="btn primary" onClick={onTry}>
      <Dumbbell aria-hidden size={15} /> Try it yourself
    </button>
  );
  return (
    <main className="screen">
      <header className="screen-head">
        <p className="eyebrow">Practice result · shared</p>
        <h1>
          {result ? `Someone got ${usd(result.start)} down to ${usd(result.final)}.` : "This practice link is broken."}{" "}
          <em>Your turn.</em>
        </h1>
      </header>
      <PracticeNote />
      <div className="signal" aria-hidden />
      <section className="summary-main" aria-label="Outcome">
        {result ? (
          <ResultCard result={result}>{tryIt}</ResultCard>
        ) : (
          <div className="card">
            <p className="card-note">The link does not hold a result Line can read. You can still practice.</p>
            <div className="card-actions">{tryIt}</div>
          </div>
        )}
      </section>
    </main>
  );
}
