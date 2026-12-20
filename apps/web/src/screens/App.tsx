import { useEffect, useRef, useState } from "react";
import { connectCall, ofType, replayCall, sampleLogs, type Call, type SampleName } from "../call/client";
import type { ClientEvent, ServerEvent, Start } from "@line/contract";
import { httpTools } from "../tools/client";
import { loadBills, missionFor, type Bill } from "./billStore";
import { Bills } from "./Bills";
import { LiveCall, NotCalled } from "./LiveCall";
import { customer, Mission, missions, permission, sampleAccount, type CallPlan } from "./Mission";
import { Practice, personaFor, readShared, RESULT_HASH, SharedResult, type PracticeResult } from "./Practice";
import { Scout } from "./Scout";
import { Summary } from "./Summary";
import { TextThread } from "./TextThread";
import { Tour } from "./Tour";
import "./screens.css";

// URL knobs: ?sample=stock-check picks the mission and its replay, ?speed=20 plays the replay (and the demo
// scout calls) faster, ?live calls through the call service (/ws/call/:id) instead of replaying.
const params = new URLSearchParams(location.search);
const name = params.get("sample") ?? "";
const sample: SampleName = Object.hasOwn(sampleLogs, name) ? (name as SampleName) : "internet-bill";
const speed = Number(params.get("speed")) || 1;
// The public site (VITE_PUBLIC=1): live calls ring the visitor's own phone, practice runs on the real brain.
const publicSite = import.meta.env.VITE_PUBLIC === "1";
const live = params.has("live") || publicSite;
// Made-up tools data (scout calls, texts, letter and email previews) for when no tools service answers:
// in development, in the demo build (VITE_DEMO=1), a static page with no services behind it, and on the
// public site, which never uses the tools service. Loaded on first use, and left out of every other build.
const loadDemo =
  import.meta.env.DEV || import.meta.env.VITE_DEMO === "1" || publicSite
    ? () => import("../tools/demo").then((m) => m.demoTools(sample, speed))
    : undefined;

type View =
  | { at: "mission" }
  | { at: "bills" }
  | { at: "practice" }
  | { at: "shared"; result?: PracticeResult }
  | { at: "scout"; plan: CallPlan }
  | { at: "text"; plan: CallPlan; phone: string }
  | { at: "call"; plan: CallPlan; business: string; phone?: string; contact?: Mission["contact"] };

// Links into the app: #bills opens the Bills board, #practice a practice, #practice-result?… a shared result.
const fromHash = (hash: string): View => {
  if (hash === "#bills" || hash === "#practice") return { at: hash.slice(1) as "bills" | "practice" };
  if (hash.startsWith(RESULT_HASH)) return { at: "shared", result: readShared(hash) };
  return { at: "mission" };
};

/** The mark: you and the business, and the line between. */
export const Mark = () => (
  <svg width="28" height="14" viewBox="0 0 28 14" fill="none" aria-hidden>
    <circle cx="5" cy="7" r="4" stroke="currentColor" />
    <circle cx="5" cy="7" r="1.5" fill="currentColor" />
    <path d="M9 7h10" stroke="currentColor" />
    <circle cx="23" cy="7" r="4" stroke="currentColor" />
  </svg>
);

export function App() {
  return (
    <>
      <header className="topbar">
        <p className="brand">
          <Mark /> Line
        </p>
        <p className="label">Phone calls you steer</p>
      </header>
      <Screen />
      <footer className="site-foot">
        <p className="label">
          Made by{" "}
          <a href="https://nightloom-dev.com" target="_blank" rel="noopener">
            Nightloom Development
          </a>{" "}
          (unwinned)
        </p>
        <a className="label" href="https://github.com/nightloom-dev/line" target="_blank" rel="noopener">
          Code on GitHub
        </a>
      </footer>
    </>
  );
}

/**
 * Mission → Live call → Summary, Mission → Scout → Live call → Summary, or Mission → Text;
 * Bills → Renegotiate → the same Mission, built for that bill; Mission → Practice → result → share link.
 */
function Screen() {
  const [view, setView] = useState<View>(() => fromHash(location.hash));
  const [bill, setBill] = useState<Bill>(); // the bill being renegotiated, if any
  const mission = bill ? missionFor(bill) : missions[sample];
  const toMission = () => setView({ at: "mission" });
  const phone = mission.contact?.phone;
  useEffect(() => {
    const follow = () => setView(fromHash(location.hash));
    addEventListener("hashchange", follow);
    return () => removeEventListener("hashchange", follow);
  }, []);

  if (view.at === "practice")
    return (
      <Practice
        speed={speed}
        persona={live && mission.plan ? personaFor(mission.business, mission.plan) : undefined}
        // ponytail: the mission's default target and red lines, not what the user set on the Mission screen
        // (that state lives in Mission).
        target={mission.target?.value}
        redLines={mission.redLines.filter((r) => r.on && !permission(r)).map((r) => r.label)}
        onExit={toMission}
      />
    );
  if (view.at === "shared") return <SharedResult result={view.result} onTry={() => setView({ at: "practice" })} />;
  if (view.at === "bills")
    return (
      <Bills
        onRenegotiate={(b) => {
          setBill(b);
          toMission();
        }}
        onBack={() => {
          setBill(undefined);
          toMission();
        }}
      />
    );
  if (view.at === "call")
    return (
      <CallFlow
        {...view}
        mission={mission}
        bill={bill}
        onSaveBill={setBill}
        onDone={toMission}
        onPractice={mission.plan && (() => setView({ at: "practice" }))}
      />
    );
  if (view.at === "text")
    return <TextThread mission={mission} plan={view.plan} phone={view.phone} tools={httpTools} demo={loadDemo} onExit={toMission} />;
  if (view.at === "scout" && mission.scout)
    return (
      <Scout
        goal={mission.goal}
        scout={mission.scout}
        tools={httpTools}
        demo={loadDemo}
        pollMs={1500 / speed}
        // On the public site the visitor's phone rings, whichever business they picked: they play it.
        onCall={(business) => setView({ at: "call", plan: view.plan, business: business.name, phone: publicSite ? view.plan.phone : business.phone })}
        onBack={toMission}
      />
    );
  // The Mission shows the bills saved in this browser; until there are any, the sample user's bills and calls.
  const saved = loadBills();
  return (
    <Mission
      key={bill?.id}
      mission={mission}
      account={saved.length > 0 ? { bills: saved, calls: [] } : sampleAccount}
      onBill={saved.length > 0 ? setBill : undefined}
      onBills={() => setView({ at: "bills" })}
      onPractice={mission.plan && (() => setView({ at: "practice" }))}
      askPhone={publicSite}
      onCall={(plan) => setView({ at: "call", plan, business: mission.business, phone: publicSite ? plan.phone : phone, contact: mission.contact })}
      onScout={mission.scout && ((plan) => setView({ at: "scout", plan }))}
      onText={phone ? (plan) => setView({ at: "text", plan, phone }) : undefined}
    >
      <Tour sample={sample} />
    </Mission>
  );
}

type CallFlowProps = {
  mission: Mission;
  business: string;
  /** The number a live call dials: the mission's, or the business picked in Scout. */
  phone?: string;
  contact?: Mission["contact"];
  plan: CallPlan;
  /** The saved bill this call renegotiates: the Summary can write the result back to it. */
  bill?: Bill;
  onSaveBill: (bill: Bill) => void;
  onDone: () => void;
  onPractice?: () => void;
};

/**
 * What a live call starts with: the mission as the brain reads it, the plan the user set, the number.
 * The brain's red lines are prohibitions only; a permission the user turned on ("may-…") goes in as a fact.
 */
const startEvent = (mission: Mission, business: string, phone: string, plan: CallPlan): Start => {
  const on = mission.redLines.filter((r) => plan.redLines.includes(r.id));
  return {
    type: "start",
    mission: {
      goal: mission.goal,
      business,
      customer: customer.name,
      target: plan.target,
      redLines: on.filter((r) => !permission(r)).map((r) => r.label),
      facts: [
        ...(mission.plan ? [`${mission.plan.name} at $${mission.plan.price}/mo, ${mission.plan.note}`] : []),
        ...mission.leverage.map((l) => l.text),
        ...on.filter(permission).map((r) => r.label),
      ],
      phone,
    },
  };
};

function CallFlow({ mission, business, phone, contact, plan, bill, onSaveBill, onDone, onPractice }: CallFlowProps) {
  const [events, setEvents] = useState<ServerEvent[]>([]);
  const call = useRef<Call | null>(null);
  // ponytail: a live call needs a number; without one (a Scout row with none listed) it replays instead.
  const replay = !(live && phone);
  useEffect(() => {
    setEvents([]);
    const onEvent = (event: ServerEvent) => setEvents((all) => [...all, event]);
    // A replay plays the mission's sample log whatever business was picked.
    const c = (call.current =
      phone && !replay
        ? connectCall(crypto.randomUUID(), startEvent(mission, business, phone, plan), onEvent)
        : replayCall(sampleLogs[sample], onEvent, speed));
    return () => c.close();
  }, []);
  const send = (event: ClientEvent) => call.current?.send(event);
  const error = events.find(ofType("error"));

  if (error) return <NotCalled business={business} message={error.message} onPractice={onPractice} onExit={onDone} />;
  return events.some((e) => e.type === "summary") ? (
    <Summary
      events={events}
      business={business}
      sample={replay}
      contact={contact}
      demo={loadDemo}
      bill={bill}
      onSaveBill={onSaveBill}
      onDone={onDone}
    />
  ) : (
    <LiveCall events={events} send={send} business={business} target={plan.target} sample={replay} onExit={onDone} />
  );
}
