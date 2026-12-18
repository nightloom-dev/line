import { useEffect, useState } from "react";
import { Card } from "./Card";
import type { Tap } from "@line/contract";

/** One sample card event per card, as the brain would send it. Tests and e2e use these too. */
export const samples = [
  {
    id: "receipt-1",
    at: "00:00",
    openui: `root = Receipt("Monid web search", 0.004, "Internet prices at the address")`,
  },
  {
    id: "info-1",
    at: "01:37",
    openui: `root = InfoRequest("Account PIN", "The agent needs it to verify the account holder.", 4)`,
  },
  {
    id: "offer-1",
    at: "04:12",
    openui: `root = Offer("Performance Pro 300 Mbps", 55, "12 months", false, 85, [45, 50], "A competitor sells 300 Mbps for $50/mo at this address")`,
  },
  {
    id: "deadend-1",
    at: "05:20",
    openui: `root = DeadEnd("This is the lowest price I can offer on this plan.")`,
  },
  {
    id: "choice-1",
    at: "06:05",
    openui: `root = Choice("Pick a technician visit", ["Thu 9–11 am", "Thu 1–3 pm", "Fri 8–10 am"])`,
  },
  {
    id: "facts-1",
    at: "06:40",
    openui: `root = FactList(["Agent: Maria, loyalty team", "Current plan: $89/mo, promo ended Oct 31", "New price starts on the next bill"], "Confirmed so far")`,
  },
  {
    id: "summary",
    at: "08:10",
    openui: `root = Summary("Internet 500 lowered to $50/mo for 12 months, no contract", "Maria, loyalty team", "BW-48213-K", 89, 50, "2027-12-14")`,
  },
];

type Sample = (typeof samples)[number];

// A secret typed into InfoRequest ("send") must not be kept or shown, even here.
const redact = (tap: Tap): Tap => (tap.action === "send" ? { ...tap, value: "[hidden]" } : tap);

/** Dev page: every card rendered from its sample OpenUI Lang, and the taps it emits. */
export function Gallery() {
  const [taps, setTaps] = useState<Tap[]>([]);
  const onTap = (tap: Tap) => setTaps((all) => [redact(tap), ...all]);
  return (
    <main className="screen">
      <header className="screen-head">
        <h1>
          Cards for the call, <em>drawn from OpenUI Lang.</em>
        </h1>
        <p>
          Each card below is rendered from the sample string the brain would send. Tap a button to see the event that
          goes back into the call.
        </p>
      </header>
      <div className="signal" aria-hidden />
      <div className="screen-body">
        <ol className="line">
          {samples.map((sample) => (
            <Item key={sample.id} sample={sample} onTap={onTap} />
          ))}
        </ol>
        <section className="taps" aria-labelledby="taps-title">
          <h2 id="taps-title">
            Taps sent <span>{taps.length}</span>
          </h2>
          {taps.length === 0 && <p className="taps-empty">Tap a button on any card.</p>}
          <ol aria-label="Taps">
            {taps.map((tap, i) => (
              <li key={taps.length - i}>
                <code>{JSON.stringify(tap)}</code>
              </li>
            ))}
          </ol>
        </section>
      </div>
    </main>
  );
}

function Item({ sample, onTap }: { sample: Sample; onTap: (tap: Tap) => void }) {
  // Characters shown so far; below the full length the card replays as a stream.
  const [shown, setShown] = useState(sample.openui.length);
  const streaming = shown < sample.openui.length;
  useEffect(() => {
    if (!streaming) return;
    const timer = setTimeout(() => setShown((n) => n + 4), 24);
    return () => clearTimeout(timer);
  }, [shown, streaming]);

  return (
    <li>
      <div className="item-meta">
        <time>{sample.at}</time>
        <span>{sample.id}</span>
        <button className="link" disabled={streaming} onClick={() => setShown(0)}>
          Replay as stream
        </button>
      </div>
      <Card cardId={sample.id} openui={sample.openui.slice(0, shown)} streaming={streaming} onTap={onTap} />
      <details>
        <summary>OpenUI Lang</summary>
        <pre>{sample.openui}</pre>
      </details>
    </li>
  );
}
