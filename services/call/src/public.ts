// Public mode (PUBLIC_ORIGIN set): strangers start calls from the public site, so every start is checked here
// first. Live calls cost money and ring real phones: a few at once, a daily cap, a cap per visitor, and only
// numbers in the US and Canada that are not the fictional 555-01xx ones.
import type { Start } from "@line/contract";

const hour = 3_600_000;
const limit = (value: string | undefined, fallback: number) => (value && Number.isFinite(Number(value)) ? Number(value) : fallback);

/** The phone numbers a stranger may have Line dial: +1, ten digits, not 555-0100 to 555-0199. */
export function dialable(phone: string): string | undefined {
  const m = /^\+1([2-9]\d{2})([2-9]\d{2})(\d{4})$/.exec(phone);
  if (!m) return "Live calls go to US and Canada numbers only: +1 and ten digits.";
  if (m[2] === "555" && m[3]!.startsWith("01")) return "That is a fictional number. Enter your own phone.";
}

/**
 * The check for one server: `admit(ip, start, open)` is why this start is refused, or undefined. `open` counts
 * the sessions on the server, this one included.
 * ponytail: counters in memory, reset by a restart; a shared store if this ever runs on more than one process.
 */
export function publicLimits(env: NodeJS.ProcessEnv, now = Date.now) {
  const max = {
    sessions: limit(env.MAX_SESSIONS, 3),
    liveDay: limit(env.LIVE_CALLS_PER_DAY, 20),
    liveHour: limit(env.LIVE_CALLS_PER_IP_HOUR, 3),
    practiceHour: limit(env.PRACTICE_PER_IP_HOUR, 10),
  };
  let day = "";
  let liveToday = 0;
  const recent = new Map<string, { live: number[]; practice: number[] }>(); // per IP, start times in the last hour

  return (ip: string, start: Start, open: number): string | undefined => {
    const t = now();
    for (const [key, seen] of recent) {
      seen.live = seen.live.filter((at) => t - at < hour);
      seen.practice = seen.practice.filter((at) => t - at < hour);
      if (!seen.live.length && !seen.practice.length) recent.delete(key);
    }
    const today = new Date(t).toISOString().slice(0, 10);
    if (today !== day) [day, liveToday] = [today, 0];
    const seen = recent.get(ip) ?? { live: [], practice: [] };

    if (open > max.sessions) return "Line is busy right now. Try again in a minute, or try Practice.";
    if ("practice" in start) {
      if (seen.practice.length >= max.practiceHour) return "That is the most practice calls for one visitor in an hour. Try again later.";
      seen.practice.push(t);
    } else {
      const wrong = dialable(start.mission.phone);
      if (wrong) return wrong;
      if (liveToday >= max.liveDay) return "Today's live call limit is reached. Try Practice: the same call against an AI operator.";
      if (seen.live.length >= max.liveHour) return "That is the most live calls for one visitor in an hour. Try Practice meanwhile.";
      liveToday++;
      seen.live.push(t);
    }
    recent.set(ip, seen);
  };
}
