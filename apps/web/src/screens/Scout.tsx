import type { Business, Receipt, ScoutCall } from "@line/tools-api";
import { ArrowLeft, FlaskConical, Phone, PhoneOff, Radar, Search, Star } from "lucide-react";
import { useEffect, useRef, useState, type FormEvent } from "react";
import { ReceiptLine } from "../cards/Receipt";
import { ToolsError, Unreachable, type Tools } from "../tools/client";
import type { Mission } from "./Mission";

/** At most this many calls at once (Monid AgentLine `place-calls`, SPEC §1.2). */
export const MAX_CALLS = 5;

/** A business scout may call: a lookup listed it with a place id and a US number. */
type Callable = Business & { placeId: string; phone: string };
const callable = (b: Business): b is Callable => Boolean(b.placeId && b.phone);

type Tile = { business: Callable; call: ScoutCall };
const running = (c: ScoutCall) => c.status === "dialing" || c.status === "live";
/** The tile's line: pulsing while it runs, solid for an answered call, dashed for any other ending. */
const look = (c: ScoutCall) =>
  running(c) ? c.status : c.status === "done" && (!c.outcome || c.outcome === "completed") ? "done" : "ended";

const sentence = (s: string) => s.charAt(0).toUpperCase() + s.slice(1).replace(/[-_]/g, " ");

/** Monid shows only the run status, so a tile says no more than dialing, live, done or failed. */
export function statusLabel({ status, outcome }: ScoutCall): string {
  if (status === "dialing") return "Dialing";
  if (status === "live") return "Live";
  if (status === "done") return outcome && outcome !== "completed" ? sentence(outcome) : "Done";
  return outcome === "stopped" ? "Stopped" : "Failed";
}

const money = /\$\s?(\d[\d,]*(?:\.\d+)?)/;
const condition =
  /\b(today|tomorrow|week|month|year|includ\w*|plus|tax\w*|fee\w*|fitt\w*|install\w*|warranty|contract|promo\w*|until|deposit|stock|order|hold)\b/i;

const sentences = (text: string) => text.split(/(?<=[.!?])\s+/).filter(Boolean);

/**
 * One comparison row from a transcript, in the business's own words: the first dollar amount they said is
 * the price, their sentences with a price or a condition are the terms, what else they said after picking
 * up (or the call outcome) the notes.
 * ponytail: a regex over the transcript; a model extraction (the brain) replaces it once one is exposed.
 */
export function compare(call: ScoutCall): { price?: number; terms: string; notes: string } {
  const turns = call.transcript.filter((t) => t.speaker !== "line");
  const theirs = turns.flatMap((t) => sentences(t.text));
  const amount = theirs.join(" ").match(money)?.[1];
  const terms = theirs.filter((s) => money.test(s) || condition.test(s));
  const rest = turns
    .slice(1) // the first turn is how they answer the phone
    .flatMap((t) => sentences(t.text))
    .filter((s) => !terms.includes(s))
    .join(" ");
  const ended = call.status === "failed" || (call.outcome && call.outcome !== "completed");
  return {
    price: amount ? Number(amount.replaceAll(",", "")) : undefined,
    terms: terms.join(" "),
    notes: ended ? (call.error?.message ?? statusLabel(call)) : rest,
  };
}

const receiptProps = (r: Receipt | undefined) =>
  r
    ? { source: r.source, cost: r.costUsd, detail: r.estimated ? "listed price, still running" : undefined }
    : { source: "No call placed", cost: 0 };

const message = (error: unknown) =>
  error instanceof ToolsError || error instanceof Unreachable ? error.message : "Something went wrong, try again";

type Props = {
  goal: string;
  scout: NonNullable<Mission["scout"]>;
  tools: Tools;
  /** Loads the stand-in for `tools` when it is not reachable (development only); the screen then says it is demo data. */
  demo?: () => Promise<Tools>;
  /** How often running calls are polled. */
  pollMs?: number;
  /** Tap on a row: a steered call to that business. */
  onCall: (business: Business) => void;
  onBack: () => void;
};

/** Scout: the same question to up to five businesses at once, then a table of the answers. */
export function Scout({ goal, scout, tools, demo, pollMs = 2000, onCall, onBack }: Props) {
  const [api, setApi] = useState(tools);
  const [query, setQuery] = useState(scout.query);
  const [near, setNear] = useState(scout.near);
  const [question, setQuestion] = useState(scout.question);
  const [onBehalfOf, setOnBehalfOf] = useState(scout.onBehalfOf);
  const [found, setFound] = useState<{ businesses: Business[]; receipt: Receipt }>();
  const [picked, setPicked] = useState<string[]>([]); // place ids, in the order tapped
  const [tiles, setTiles] = useState<Tile[]>();
  const [stopping, setStopping] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [pollError, setPollError] = useState<string>();
  const [round, setRound] = useState(0);
  // Kept while an attempt got no answer: repeating it with the same id gets the calls it may have placed.
  const requestId = useRef(crypto.randomUUID());

  const find = async (e: FormEvent) => {
    e.preventDefault();
    setBusy(true);
    setError(undefined);
    try {
      const request = { query, near };
      setFound(await api.lookup(request).catch(async (err) => {
        if (!(err instanceof Unreachable) || !demo || api.demo) throw err;
        const standIn = await demo();
        setApi(standIn);
        return standIn.lookup(request);
      }));
      setPicked([]);
    } catch (err) {
      setError(message(err));
    } finally {
      setBusy(false);
    }
  };

  const toggle = (placeId: string) =>
    setPicked((all) => (all.includes(placeId) ? all.filter((id) => id !== placeId) : [...all, placeId]));

  const start = async () => {
    const targets = picked.map((id) => found!.businesses.find((b) => b.placeId === id)).filter((b) => b !== undefined).filter(callable);
    setBusy(true);
    setError(undefined);
    try {
      const { calls } = await api.startScout({
        requestId: requestId.current,
        question,
        onBehalfOf,
        targets: targets.map((b) => ({ placeId: b.placeId })),
      });
      setTiles(targets.map((business, i) => ({ business, call: calls[i] ?? { status: "failed", transcript: [] } })));
    } catch (err) {
      setError(message(err));
      if (!(err instanceof Unreachable)) requestId.current = crypto.randomUUID(); // answered: the next try is a new request
    } finally {
      setBusy(false);
    }
  };

  // Poll the running calls; each answer schedules the next round until none is running.
  const runningIds = tiles?.flatMap((t) => (t.call.callId && running(t.call) ? [t.call.callId] : [])).join(",") ?? "";
  useEffect(() => {
    if (!runningIds) return;
    let cancelled = false;
    const timer = setTimeout(async () => {
      try {
        const { calls } = await api.pollScout(runningIds.split(","));
        if (cancelled) return;
        const byId = new Map(calls.map((c) => [c.callId, c]));
        setTiles((all) => all?.map((t) => ({ ...t, call: (t.call.callId && byId.get(t.call.callId)) || t.call })));
        setPollError(undefined);
      } catch (err) {
        if (!cancelled) setPollError(message(err));
      }
      if (!cancelled) setRound((r) => r + 1);
    }, pollMs);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [runningIds, round, api, pollMs]);

  const hangUp = async (callId: string) => {
    setStopping((all) => [...all, callId]);
    try {
      await api.stopScout(callId);
    } catch (err) {
      setError(message(err));
      setStopping((all) => all.filter((id) => id !== callId));
    }
  };

  const rows = (tiles ?? [])
    .filter((t) => !running(t.call))
    .map((t) => ({ ...t, ...compare(t.call) }))
    .sort((a, b) => (a.price ?? Infinity) - (b.price ?? Infinity));
  const lowest = rows[0]?.price;

  return (
    <main className="screen scout">
      <header className="screen-head">
        <p className="eyebrow">Scout{api.demo && " · demo data"}</p>
        <h1>
          Ask up to five at once, <em>then call the best.</em>
        </h1>
        <p>{goal}. Line asks each place the same question, agrees to nothing, and keeps each call under 3 minutes.</p>
      </header>
      {api.demo && (
        <p className="demo-note" role="note">
          <FlaskConical aria-hidden size={16} />
          Demo data: the tools service is not running, so these places, calls and prices are made up. No call is placed.
        </p>
      )}
      <div className="signal" aria-hidden />

      {!tiles ? (
        <div className="screen-body">
          <section className="scout-pick" aria-label="Pick places">
            <form className="scout-search" onSubmit={find}>
              <label>
                <span className="card-head">What</span>
                <input className="field" value={query} onChange={(e) => setQuery(e.target.value)} required />
              </label>
              <label>
                <span className="card-head">Near</span>
                <input className="field" value={near} onChange={(e) => setNear(e.target.value)} />
              </label>
              <button className="btn" disabled={busy || !query.trim()}>
                <Search aria-hidden size={15} /> Find places
              </button>
            </form>
            {found && (
              <>
                <h2 className="section-title">
                  Pick up to {MAX_CALLS} · {picked.length} picked
                </h2>
                <ul className="scout-places">
                  {found.businesses.map((b) => {
                    const on = callable(b) && picked.includes(b.placeId);
                    const full = picked.length >= MAX_CALLS && !on;
                    return (
                      <li key={b.placeId ?? b.name}>
                        <label className="card scout-place" data-on={on || undefined}>
                          <input
                            type="checkbox"
                            checked={on}
                            disabled={!callable(b) || full}
                            onChange={() => callable(b) && toggle(b.placeId)}
                          />
                          <span className="scout-place-name">{b.name}</span>
                          <span className="scout-place-meta">
                            {b.rating !== undefined && (
                              <>
                                <Star aria-hidden size={12} /> {b.rating} ·{" "}
                              </>
                            )}
                            {callable(b) ? b.phone : "No US number listed"}
                            {b.address && ` · ${b.address}`}
                          </span>
                        </label>
                      </li>
                    );
                  })}
                </ul>
                <ReceiptLine {...receiptProps(found.receipt)} detail={`${found.businesses.length} places`} />
              </>
            )}
          </section>

          <aside className="card controls" aria-label="The question">
            <label className="scout-field">
              <span className="card-head">Question for each place</span>
              <textarea className="field" rows={4} value={question} onChange={(e) => setQuestion(e.target.value)} />
            </label>
            <label className="scout-field">
              <span className="card-head">Calling on behalf of</span>
              <input className="field" value={onBehalfOf} onChange={(e) => setOnBehalfOf(e.target.value)} />
            </label>
            <p className="card-note">
              Each call opens with “an AI assistant calling on behalf of {onBehalfOf || "you"}”. AgentLine: $0.10 per
              minute, under 3 minutes a call.
            </p>
            <div className="card-actions stack">
              <button
                className="btn primary"
                disabled={busy || picked.length === 0 || !question.trim() || !onBehalfOf.trim()}
                onClick={start}
              >
                <Radar aria-hidden size={15} /> {picked.length > 1 ? `Call ${picked.length} places` : "Call 1 place"}
              </button>
              <button className="btn ghost" onClick={onBack}>
                <ArrowLeft aria-hidden size={15} /> Back to mission
              </button>
            </div>
            {error && (
              <p className="card-note scout-error" role="alert">
                {error}
              </p>
            )}
          </aside>
        </div>
      ) : (
        <>
          <ul className="scout-tiles" aria-label="Calls">
            {tiles.map(({ business, call }) => (
              <li key={business.placeId} className="card scout-tile" data-look={look(call)}>
                <p className="card-title">{business.name}</p>
                <div className="signal" aria-hidden />
                <p className="scout-status">
                  <span className="call-state" data-state={running(call) ? call.status : "ended"}>
                    {statusLabel(call)}
                  </span>
                  {call.callId && running(call) && (
                    <button
                      className="btn ghost"
                      disabled={stopping.includes(call.callId)}
                      onClick={() => hangUp(call.callId!)}
                      aria-label={`Hang up ${business.name}`}
                    >
                      <PhoneOff aria-hidden size={14} /> {stopping.includes(call.callId) ? "Hanging up…" : "Hang up"}
                    </button>
                  )}
                </p>
                {call.error && <p className="card-note">{call.error.message}</p>}
              </li>
            ))}
          </ul>
          {(error || pollError) && (
            <p className="card-note scout-error" role="alert">
              {error ?? `Could not check the calls: ${pollError}`}
            </p>
          )}

          {rows.length > 0 && (
            <section className="scout-compare" aria-label="Compare">
              <h2 className="section-title">Compare · tap a row to call that place</h2>
              <div className="scout-table-wrap">
                <table className="scout-table">
                  <thead>
                    <tr>
                      <th scope="col">Place</th>
                      <th scope="col">Price</th>
                      <th scope="col">Terms</th>
                      <th scope="col">Notes</th>
                      <th scope="col">Receipt</th>
                      <th scope="col" aria-label="Call" />
                    </tr>
                  </thead>
                  <tbody>
                    {rows.map((r) => (
                      <tr key={r.business.placeId} onClick={() => onCall(r.business)} data-best={(r.price !== undefined && r.price === lowest) || undefined}>
                        <th scope="row">{r.business.name}</th>
                        <td className="scout-price">{r.price !== undefined ? `$${r.price}` : "—"}</td>
                        <td className="scout-terms">{r.terms || "—"}</td>
                        <td>{r.notes || "—"}</td>
                        <td>
                          <ReceiptLine {...receiptProps(r.call.receipt)} />
                        </td>
                        <td>
                          <button className="btn" aria-label={`Call ${r.business.name}`}>
                            <Phone aria-hidden size={14} /> Call
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </section>
          )}
          <button className="btn ghost scout-back" onClick={onBack}>
            <ArrowLeft aria-hidden size={15} /> Back to mission
          </button>
        </>
      )}
    </main>
  );
}
