import { z } from "zod";
import { ServerEvent, type ClientEvent, type Start } from "@line/contract";
import internetBill from "./samples/internet-bill.jsonl?raw";
import practiceInternetBill from "./samples/practice-internet-bill.jsonl?raw";
import stockCheck from "./samples/stock-check.jsonl?raw";

/**
 * Sample call logs: server events plus the taps the user made, each with `at`, one JSON object per line.
 * Temporary: written here until packages/contract ships the official sample logs (N1).
 */
export const sampleLogs = { "internet-bill": internetBill, "stock-check": stockCheck };
export type SampleName = keyof typeof sampleLogs;
/** A recorded practice: an AI operator with a hidden floor ($55) on an $89 internet bill, three taps to it. */
export const practiceLog = practiceInternetBill;

/** A live call or a replay; the screens cannot tell them apart. */
export type Call = { send: (event: ClientEvent) => void; close: () => void };
type OnEvent = (event: ServerEvent) => void;

export type EventOf<T extends ServerEvent["type"]> = Extract<ServerEvent, { type: T }>;
/** Type guard for `events.filter(ofType("fact"))` and the like. */
export const ofType =
  <T extends ServerEvent["type"]>(type: T) =>
  (event: ServerEvent): event is EventOf<T> =>
    event.type === type;

/** One JSON line from the call → a valid event, or null with a console warning. */
export function parseEvent(line: string): ServerEvent | null {
  let json: unknown;
  try {
    json = JSON.parse(line);
  } catch {
    console.warn("call: dropped a line that is not JSON", line);
    return null;
  }
  const result = ServerEvent.safeParse(json);
  if (result.success) return result.data;
  console.warn("call: dropped an invalid event", json, result.error.issues);
  return null;
}

/** Live call over `/ws/call/:id`: sends `start` once the socket opens, then JSON lines in, contract events out. */
export function connectCall(id: string, start: Start, onEvent: OnEvent): Call {
  const ws = new WebSocket(new URL(`/ws/call/${encodeURIComponent(id)}`, location.href.replace(/^http/, "ws")));
  let heard = false;
  ws.onopen = () => ws.send(JSON.stringify(start));
  // Refused or unreachable before a word came back: the screen says so instead of dialing forever.
  ws.onclose = () => heard || onEvent({ type: "error", message: "Line could not reach the call service. Try again, or try Practice.", at: Date.now() });
  ws.onmessage = ({ data }) => {
    heard = true;
    for (const line of String(data).split("\n")) {
      const event = line.trim() && parseEvent(line);
      if (event) onEvent(event);
    }
  };
  // ponytail: no reconnect or offline queue; add them once the call service is live and drops show up.
  return {
    send: (event) =>
      ws.readyState === WebSocket.OPEN
        ? ws.send(JSON.stringify(event))
        : console.warn("call: socket not open, dropped", event.type),
    // Closed on purpose (the screen left, or React's development double run of an effect): not an error.
    close: () => {
      ws.onclose = null;
      ws.close();
    },
  };
}

// In a log, a recorded tap marks where the user tapped; the replay waits there for a tap on the same card.
const RecordedTap = z.object({ type: z.literal("tap"), cardId: z.string(), at: z.number() });
type Step = ServerEvent | z.infer<typeof RecordedTap>;

/**
 * Plays a sample log with its original timing (`speed` > 1 plays faster). At each recorded tap it waits
 * until the user taps that card, then goes on with the events that followed the tap in the log.
 */
export function replayCall(log: string, onEvent: OnEvent, speed = 1): Call {
  const steps = log
    .split("\n")
    .filter((line) => line.trim())
    .flatMap((line): Step[] => {
      const tap = RecordedTap.safeParse(JSON.parse(line));
      const event = tap.success ? tap.data : parseEvent(line);
      return event ? [event] : [];
    });
  let i = 0;
  let clock = steps[0]?.at ?? 0; // `at` of the step played last
  let waitingFor: string | undefined; // card id of the recorded tap we wait at
  let timer: ReturnType<typeof setTimeout> | undefined;

  const play = () => {
    const step = steps[i];
    if (!step) return;
    if (step.type === "tap") {
      waitingFor = step.cardId;
      return;
    }
    timer = setTimeout(
      () => {
        clock = step.at;
        i++;
        onEvent(step);
        play();
      },
      (step.at - clock) / speed,
    );
  };
  const stop = () => {
    clearTimeout(timer);
    i = steps.length;
    waitingFor = undefined;
  };
  play();

  return {
    send(event) {
      if (event.type === "hangup") {
        stop();
        onEvent({ type: "state", state: "ended", at: clock });
      }
      if (event.type !== "tap" || event.cardId !== waitingFor) return;
      waitingFor = undefined;
      clock = steps[i]!.at;
      i++;
      play();
    },
    close: stop,
  };
}
