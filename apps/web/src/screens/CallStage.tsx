/**
 * The call as a drawing: you on the left, the business on the right, and the line between you as a field
 * of streamlines. The lines that leave one party all end at the other (a source and a sink in an even
 * flow); the field's other lines pass around them. A pulse runs along the joining lines from whoever is
 * speaking. Nothing here is random: the same lines are drawn on every call, only their state changes.
 */

type Pt = [number, number];
type Field = { width: number; joins: string[]; around: string[] };

/** The stage's height in the drawing's units, and the half-height of the oval the joining lines fill. */
const H = 240;
const OVAL = 92;

/** Streamlines for a stage `width` × `H` with the parties at 20% and 80% of the width. */
function field(width: number): Field {
  const h = H;
  const s: Pt = [width * 0.2, h / 2]; // you: the source
  const k: Pt = [width * 0.8, h / 2]; // the business: the sink
  const half = (k[0] - s[0]) / 2;
  const u = 1; // the even flow
  // Source and sink strength for an oval OVAL tall on each side of the axis (a Rankine oval: on its
  // crest u·OVAL = m·(π − 2·atan(OVAL / half))).
  const m = (u * OVAL) / (Math.PI - 2 * Math.atan(OVAL / half));
  const v = ([x, y]: Pt): Pt => {
    const ax = x - s[0], ay = y - s[1], bx = x - k[0], by = y - k[1];
    const a2 = ax * ax + ay * ay || 1e-6, b2 = bx * bx + by * by || 1e-6;
    return [u + m * (ax / a2 - bx / b2), m * (ay / a2 - by / b2)];
  };
  // One streamline from `p`, in steps of `step` px of arc, until `done`; a point kept every `keep` steps.
  const trace = (p: Pt, done: (p: Pt) => boolean, step = 3, keep = 4, max = 2400): string => {
    const pts: Pt[] = [p];
    for (let i = 1; i < max && !done(p); i++) {
      const dir = (q: Pt): Pt => {
        const [vx, vy] = v(q);
        const n = Math.hypot(vx, vy) || 1;
        return [vx / n, vy / n];
      };
      const d1 = dir(p);
      const d2 = dir([p[0] + (d1[0] * step) / 2, p[1] + (d1[1] * step) / 2]);
      p = [p[0] + d2[0] * step, p[1] + d2[1] * step];
      if (i % keep === 0) pts.push(p);
    }
    pts.push(p);
    return "M" + pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L");
  };
  const reach = 14; // lines start and end this far from a party, under its mark
  const near = ([x, y]: Pt) => Math.hypot(x - k[0], y - k[1]) < reach;
  const joins = Array.from({ length: 22 }, (_, i) => {
    const a = -Math.PI + ((i + 0.5) / 22) * 2 * Math.PI;
    return trace([s[0] + reach * Math.cos(a), s[1] + reach * Math.sin(a)], near);
  });
  // The even flow, entering on the left above and below the oval; the middle one would stall at the oval's nose.
  const around: string[] = [];
  for (let y = -60; y <= h + 60; y += 9) {
    if (Math.abs(y - h / 2) < 4) continue;
    around.push(trace([-20, y], ([x, yy]) => x > width + 20 || yy < -100 || yy > h + 100, 4, 4));
  }
  return { width, joins, around };
}

const wide = field(1200);
const narrow = field(560);

/** Who the line is busy with: a call state, or who is speaking once a person is on; "ready" before the call. */
export type StageState = "ready" | "dialing" | "menu" | "hold" | "agent" | "line" | "you" | "ended";

function Lines({ f, className }: { f: Field; className: string }) {
  return (
    <svg className={`stage-field ${className}`} viewBox={`0 0 ${f.width} ${H}`} preserveAspectRatio="none" aria-hidden>
      <g className="around">
        {f.around.map((d, i) => (
          <path key={i} d={d} />
        ))}
      </g>
      <g className="joins">
        {f.joins.map((d, i) => (
          <path key={i} d={d} />
        ))}
      </g>
      <g className="pulses">
        {f.joins.map((d, i) => (
          // Staggered so the pulses never line up; the order is fixed, not random.
          <path key={i} d={d} pathLength={100} style={{ animationDelay: `${-((i * 7) % 22) * 0.11}s` }} />
        ))}
      </g>
    </svg>
  );
}

type Props = {
  state: StageState;
  /** The business, and the person there once known ("Maria"). */
  business: string;
  agent?: string;
  /** The words on the line right now, and who says them. */
  caption?: { who: string; text: string; live: boolean };
  /** A short line over the caption when nobody is speaking: "On hold 0:45". */
  idle?: string;
};

const youSays: Partial<Record<StageState, string>> = { line: "Speaking", you: "Your move", dialing: "Calling" };
const theySay: Partial<Record<StageState, string>> = { agent: "Speaking", menu: "Phone menu", hold: "On hold" };

/** The two parties and the line between them; decorative, the transcript below is the record. */
export function CallStage({ state, business, agent, caption, idle }: Props) {
  return (
    <section className="stage" data-state={state} aria-hidden>
      <div className="stage-caption">
        <p className="label">{caption ? `${caption.who}${caption.live ? " · speaking" : ""}` : idle}</p>
        {caption && <p className="stage-words">{caption.text}{caption.live && "…"}</p>}
      </div>
      <div className="stage-band">
        <Lines f={wide} className="wide" />
        <Lines f={narrow} className="narrow" />
        <span className="node you" />
        <span className="node them" />
      </div>
      <div className="stage-parties">
        <p className="party you">
          <b>Line</b>
          <span>For you</span>
          <em>{youSays[state] ?? " "}</em>
        </p>
        <p className="party them">
          <b>{agent ?? business}</b>
          <span>{agent ? business : "The business"}</span>
          <em>{theySay[state] ?? " "}</em>
        </p>
      </div>
    </section>
  );
}
