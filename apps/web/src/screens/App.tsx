import { useEffect, useRef, useState } from "react";
import { connectCall, replayCall, sampleLogs, type Call, type SampleName } from "../call/client";
import type { ClientEvent, ServerEvent } from "../cards/contract";
import { LiveCall } from "./LiveCall";
import { Mission, missions, type CallPlan } from "./Mission";
import { Summary } from "./Summary";
import "./screens.css";

// URL knobs: ?sample=stock-check picks the mission and its replay, ?speed=20 plays the replay faster,
// ?live calls through the call service (/ws/call/:id) instead of replaying.
const params = new URLSearchParams(location.search);
const name = params.get("sample") ?? "";
const sample: SampleName = Object.hasOwn(sampleLogs, name) ? (name as SampleName) : "internet-bill";
const speed = Number(params.get("speed")) || 1;
const live = params.has("live");

/** Mission → Live call → Summary. */
export function App() {
  const [plan, setPlan] = useState<CallPlan | null>(null);
  const mission = missions[sample];
  return plan ? (
    <CallFlow business={mission.business} plan={plan} onDone={() => setPlan(null)} />
  ) : (
    <Mission mission={mission} onCall={setPlan} />
  );
}

function CallFlow({ business, plan, onDone }: { business: string; plan: CallPlan; onDone: () => void }) {
  const [events, setEvents] = useState<ServerEvent[]>([]);
  const call = useRef<Call | null>(null);
  useEffect(() => {
    setEvents([]);
    const onEvent = (event: ServerEvent) => setEvents((all) => [...all, event]);
    // ponytail: the plan (target, red lines) is not sent: SPEC §4 has no event for it yet.
    const c = (call.current = live
      ? connectCall(crypto.randomUUID(), onEvent)
      : replayCall(sampleLogs[sample], onEvent, speed));
    return () => c.close();
  }, []);
  const send = (event: ClientEvent) => call.current?.send(event);

  return events.some((e) => e.type === "summary") ? (
    <Summary events={events} business={business} onDone={onDone} />
  ) : (
    <LiveCall events={events} send={send} business={business} target={plan.target} onExit={onDone} />
  );
}
