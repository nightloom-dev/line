import { ArrowLeft, Check, Dumbbell, FlaskConical, Hourglass, Mic, PhoneOff, ShieldAlert, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import { ofType, type EventOf } from "../call/client";
import { Card } from "../cards/Card";
import type { Picked } from "../cards/tap";
import type { ClientEvent, ServerEvent, Tap } from "@line/contract";
import { Facts } from "../cards/FactList";
import { CallStage, type StageState } from "./CallStage";

/** SPEC §5: if the user has not tapped within 3 s, Line says a hold phrase. */
export const HOLD_PHRASE_MS = 3000;

/** The fact with id "agent" names the agent ("Maria, loyalty team"); the status bar shows it, not the list. */
const isAgent = (e: ServerEvent): e is EventOf<"fact"> => e.type === "fact" && e.id === "agent";

/** Confirmed facts, oldest first; a fact sent again with the same id replaces the earlier text. */
export const factsOf = (events: ServerEvent[]) => [
  ...new Map(events.filter(ofType("fact")).filter((f) => f.id !== "agent").map((f) => [f.id, f.text])).values(),
];

const mmss = (ms: number) => {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

// What the user tapped, in words. Only these words are kept: a secret sent through InfoRequest never is.
const said = (t: Picked) =>
  t.action === "send" ? "sent the value" : [t.action.replaceAll("_", " "), t.value].filter((v) => v !== undefined).join(" ");

/** A tap as the screen keeps it: the action and value, never a secret sent through InfoRequest. */
const keep = (t: Tap): Picked => (t.action === "send" ? { action: t.action } : { action: t.action, value: t.value });

// Brings a new card into view; module-level so React attaches it once per card.
const reveal = (el: HTMLElement | null) => el?.scrollIntoView?.({ block: "nearest", behavior: "smooth" });

/** On the call screens whenever a sample log plays instead of a real call. */
export const SampleNote = () => (
  <p className="demo-note" role="note">
    <FlaskConical aria-hidden size={16} />
    Sample call · nothing is dialed. A recorded example plays; no one at the business is on the line.
  </p>
);

/** On every practice screen: a rehearsal against an AI operator, never a real call. */
export const PracticeNote = ({ recorded }: { recorded?: boolean }) => (
  <p className="demo-note" role="note">
    <Dumbbell aria-hidden size={16} />
    Practice · AI operator, no phone. A rehearsal: nothing is dialed, and the operator keeps its lowest price
    hidden.{recorded && " A recorded operator plays."}
  </p>
);

const states = { dialing: "Ringing", menu: "Phone menu", hold: "On hold", human: "Live", ended: "Ended" };
const headlines = { dialing: "ringing…", menu: "in the phone menu.", hold: "on hold.", ended: "call ended." };

type Props = {
  events: ServerEvent[];
  send: (event: ClientEvent) => void;
  business: string;
  target?: number;
  /** A sample log plays, not a real call: the screen says so. */
  sample?: boolean;
  /** A practice against an AI operator: the screen says so, instead of sample or live. */
  practice?: boolean;
  onExit: () => void;
};

/** The call as a line: what was said, and the cards hanging off it. The newest card is the one to tap. */
/** A call that never started (the public site's limits, a number Line will not dial, no call service). */
export const NotCalled = ({ business, message, onPractice, onExit }: { business: string; message: string; onPractice?: () => void; onExit: () => void }) => (
  <main className="screen call">
    <header className="screen-head">
      <p className="eyebrow">Not called</p>
      <h1>
        {business}, <em>not called.</em>
      </h1>
    </header>
    <p className="demo-note" role="alert">
      <PhoneOff aria-hidden size={16} />
      {message}
    </p>
    <div className="card-actions">
      {onPractice && (
        <button className="btn primary" onClick={onPractice}>
          <Dumbbell aria-hidden size={15} /> Practice
        </button>
      )}
      <button className="btn" onClick={onExit}>
        <ArrowLeft aria-hidden size={15} /> Back to mission
      </button>
    </div>
  </main>
);

export function LiveCall({ events, send, business, target, sample, practice, onExit }: Props) {
  const [tapped, setTapped] = useState<Record<string, Picked>>({}); // card id → what the user tapped, until refused
  const [asked, setAsked] = useState<Record<string, Picked>>({}); // card id → the last tap, kept after a refusal
  const [joined, setJoined] = useState(false);
  const [hinted, setHinted] = useState<string>();
  const [heldMs, setHeldMs] = useState(0);

  const status = events.findLast(ofType("state"))?.state ?? "dialing";
  const agent = events.findLast(isAgent)?.text;
  const facts = factsOf(events);
  const last = events.findLast(ofType("card"));
  const withdrawn = events.some((e) => e.type === "withdrawn" && e.cardId === last?.id);
  const current = status !== "ended" && last && !tapped[last.id] && !withdrawn ? last : undefined;
  const caption = events.findLast(ofType("utterance"));
  const start = events[0]?.at ?? 0;

  // No tap on the current card for 3 s: show that Line is holding with a phrase.
  const currentId = current?.id;
  useEffect(() => {
    if (!currentId) return;
    const timer = setTimeout(() => setHinted(currentId), HOLD_PHRASE_MS);
    return () => clearTimeout(timer);
  }, [currentId]);

  // Hold timer on the wall clock, from the moment the hold began.
  useEffect(() => {
    if (status !== "hold") return;
    const since = Date.now();
    setHeldMs(0);
    const timer = setInterval(() => setHeldMs(Date.now() - since), 1000);
    return () => clearInterval(timer);
  }, [status]);

  // A tap Line refused to say (a red line) or could not prepare: the card opens again, with the reason.
  const refusals = events.filter(ofType("refused"));
  const refusedWhy = Object.fromEntries(refusals.map((r) => [r.cardId, r.reason]));
  const lastRefused = refusals.at(-1)?.cardId;
  useEffect(() => {
    if (lastRefused) setTapped(({ [lastRefused]: _, ...rest }) => rest);
  }, [refusals.length, lastRefused]);

  const onTap = (tap: Tap) => {
    if (tap.cardId !== currentId) return;
    setTapped((all) => ({ ...all, [tap.cardId]: keep(tap) }));
    setAsked((all) => ({ ...all, [tap.cardId]: keep(tap) }));
    send(tap);
  };

  // Menu path: the keys pressed and each hold, with its length.
  const path = events.flatMap((e, i) => {
    if (e.type === "menu") return [e.step];
    if (e.type !== "state" || e.state !== "hold") return [];
    const end = events.slice(i + 1).find(ofType("state"));
    return [`Hold ${mmss(end ? end.at - e.at : heldMs)}`];
  });

  // The line: final utterances and cards, each with who was on the other end at that moment.
  let who = business;
  const line = events.flatMap((e, i) => {
    if (isAgent(e)) who = e.text.split(",")[0]!;
    return (e.type === "utterance" && e.final) || e.type === "card" ? [{ e, i, who }] : [];
  });

  // The stage: who the line is busy with right now, and the words on it.
  const stage: StageState = status === "human" ? (current ? "you" : caption?.speaker === "line" ? "line" : "agent") : status;
  const words = status === "human" || status === "menu" ? caption : undefined;
  const idle = {
    dialing: `Ringing ${business}…`,
    menu: "Phone menu",
    hold: `On hold ${mmss(heldMs)}`,
    human: "",
    ended: "Call ended",
  }[status];

  return (
    <main className="screen call">
      <header className="screen-head">
        <p className="eyebrow">
          {practice ? "Practice · AI operator, no phone" : sample ? "Sample call" : "Live call"}
          {target !== undefined && ` · target $${target}/mo`}
        </p>
        <h1>
          {/* Until the agent's name is known, "with <the business>" would only repeat the business. */}
          {business}, <em>{status === "human" ? (agent ? `with ${who}.` : "on the line.") : headlines[status]}</em>
        </h1>
      </header>
      {practice ? <PracticeNote recorded={sample} /> : sample && <SampleNote />}

      <section className="call-bar" aria-label="Call status">
        <span className="call-state" data-state={status}>
          {states[status]}
        </span>
        {practice ? (
          <span className="sample-chip" title="Practice · AI operator, no phone">
            <Dumbbell aria-hidden size={13} /> Practice
          </span>
        ) : (
          sample && (
            <span className="sample-chip" title="Sample call: nothing is dialed">
              <FlaskConical aria-hidden size={13} /> Sample
            </span>
          )
        )}
        {status === "human" && (
          <span className="call-speaker" data-who={stage}>
            {stage === "you" ? "Your move" : `${stage === "line" ? "Line" : who} speaking`}
          </span>
        )}
        <ol className="call-path" aria-label="Menu path">
          {path.map((step, i) => (
            <li key={i}>
              {step.startsWith("Hold") && <Hourglass aria-hidden size={13} />}
              {step}
            </li>
          ))}
        </ol>
        {agent && (
          <span className="call-agent">
            <UserRound aria-hidden size={14} /> {agent}
          </span>
        )}
        <div className="call-actions">
          {status === "ended" ? (
            <button className="btn" onClick={onExit}>
              <ArrowLeft aria-hidden size={15} /> Back to mission
            </button>
          ) : (
            <>
              <button
                className="btn"
                disabled={joined}
                onClick={() => {
                  setJoined(true);
                  send({ type: "join" });
                }}
              >
                <Mic aria-hidden size={15} /> <span className="btn-text">{joined ? "Joining is not built yet" : "Join the call"}</span>
              </button>
              <button className="btn danger" onClick={() => send({ type: "hangup" })}>
                <PhoneOff aria-hidden size={15} /> Hang up
              </button>
            </>
          )}
        </div>
      </section>

      <CallStage
        state={stage}
        business={business}
        agent={agent && who}
        caption={
          words && {
            who: stage === "you" ? "Your move · Line is holding" : words.speaker === "line" ? "Line" : status === "menu" ? "Phone menu" : who,
            text: words.text,
            live: !words.final,
          }
        }
        idle={idle}
      />

      <div className="screen-body">
        <ol className="line call-line" aria-label="Call">
          {line.map(({ e, i, who }) => (
            <li
              key={i}
              className={e.type === "card" ? "call-card" : "said"}
              data-speaker={e.type === "utterance" ? e.speaker : undefined}
              data-move={e.type === "card" ? (e === current ? (refusedWhy[e.id] ? "refused" : "open") : tapped[e.id] ? "sent" : "past") : undefined}
              ref={e === current ? reveal : undefined}
            >
              <div className="item-meta">
                <time>{mmss(e.at - start)}</time>
                <span>{e.type === "utterance" && e.speaker === "line" ? "Line" : who}</span>
              </div>
              {e.type === "utterance" ? (
                <p>{e.text}</p>
              ) : (
                <>
                  {e === current && refusedWhy[e.id] && (
                    <p className="call-note refused" role="alert">
                      <ShieldAlert aria-hidden size={18} /> Line won't say that. {refusedWhy[e.id]}
                    </p>
                  )}
                  {e === current && !refusedWhy[e.id] && (
                    <p className="call-note your-move">
                      <span className="label">Your move</span>
                      {hinted === e.id ? (
                        <span className="hold-hint" role="status">
                          <Hourglass aria-hidden size={16} /> Take your time: Line said a hold phrase to keep the agent
                          waiting.
                        </span>
                      ) : (
                        "Line is holding the line. Nothing is agreed until you tap."
                      )}
                    </p>
                  )}
                  <fieldset disabled={e !== current}>
                    <Card
                      cardId={e.id}
                      openui={e.openui}
                      picked={tapped[e.id] ?? (e === current && refusedWhy[e.id] ? { ...asked[e.id]!, refused: true } : undefined)}
                      onTap={onTap}
                    />
                  </fieldset>
                  {tapped[e.id] && (
                    <p className="call-note tapped">
                      <Check aria-hidden size={18} /> You tapped: {said(tapped[e.id]!)}
                    </p>
                  )}
                </>
              )}
            </li>
          ))}
          {caption && !caption.final && (
            <li className="said live">
              <div className="item-meta">
                <time>{mmss(caption.at - start)}</time>
                <span>{caption.speaker === "line" ? "Line" : who}</span>
              </div>
              <p>{caption.text}…</p>
            </li>
          )}
        </ol>
        <aside className="call-side">
          {facts.length > 0 ? (
            <Facts title="Confirmed" facts={facts} />
          ) : (
            <p className="card-note">Facts show up here as the agent confirms them.</p>
          )}
        </aside>
      </div>
    </main>
  );
}
