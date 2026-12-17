// Client for the tools API (packages/tools-api) at /api/tools. Responses are checked against the same schemas.
import {
  ErrorBody,
  LookupResponse,
  ScoutResponse,
  ScoutStopResponse,
  type ApiError,
  type LookupRequest,
  type ScoutRequest,
} from "@line/tools-api";

/** The tools service answered with an error. */
export class ToolsError extends Error {
  constructor(readonly error: ApiError) {
    super(error.message);
  }
}

/** Nothing answered for the tools service, or something else did (a dev proxy's empty 502). */
export class Unreachable extends Error {}

/** The tools API as the screens use it; `demo` is the stand-in with made-up data (./demo.ts). */
export type Tools = {
  /** True when nothing is real: made-up businesses, no call placed. */
  demo: boolean;
  lookup(request: LookupRequest): Promise<LookupResponse>;
  startScout(request: ScoutRequest): Promise<ScoutResponse>;
  pollScout(callIds: string[]): Promise<ScoutResponse>;
  stopScout(callId: string): Promise<ScoutStopResponse>;
};

async function call<T>(schema: { parse(data: unknown): T }, path: string, body?: unknown): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`/api/tools${path}`, body === undefined ? {} : { method: "POST", body: JSON.stringify(body) });
  } catch {
    throw new Unreachable("The tools service is not reachable");
  }
  // The service always answers JSON, errors included; anything else came from something in between.
  const json = res.headers.get("content-type")?.includes("application/json") ? await res.json().catch(() => undefined) : undefined;
  if (json === undefined) throw new Unreachable(`The tools service is not reachable (HTTP ${res.status})`);
  if (!res.ok) {
    const error = ErrorBody.safeParse(json);
    throw new ToolsError(error.success ? error.data.error : { code: "internal", message: `The tools service answered ${res.status}` });
  }
  return schema.parse(json);
}

export const httpTools: Tools = {
  demo: false,
  lookup: (request) => call(LookupResponse, "/lookup", request),
  startScout: (request) => call(ScoutResponse, "/scout", request),
  pollScout: (callIds) => call(ScoutResponse, `/scout?calls=${callIds.map(encodeURIComponent).join(",")}`),
  stopScout: (callId) => call(ScoutStopResponse, "/scout/stop", { callId }),
};
