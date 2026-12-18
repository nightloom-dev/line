// Process 1: the live call. The web steers over /ws/call/:id; Twilio fetches /twiml/:id, reports to
// /status/:id and talks over /relay/:id (ConversationRelay: Twilio does speech, we do text).
// Start with `npm start` in this folder; the npm script loads the repo root .env.
import * as realBrain from "@line/brain";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { WebSocketServer } from "ws";
import { createSession, type Brain, type Session } from "./session.ts";
import { hangupTwiml, twilioEnv, validSignature } from "./twilio.ts";

const maxBodyBytes = 64_000;
const closed = (res: ServerResponse, status: number) => res.writeHead(status).end();

export type CallServerOptions = {
  /** services/brain by default; tests inject a scripted one. */
  brain?: Brain;
  env?: NodeJS.ProcessEnv;
  /** How long a card waits for a tap before Line says a hold phrase (SPEC §5). */
  holdMs?: number;
};

export function createCallServer({ brain = realBrain, env = process.env, holdMs = 3000 }: CallServerOptions = {}): Server {
  const sessions = new Map<string, Session>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: maxBodyBytes });

  const server = createServer(async (req, res) => {
    const [, route, id = ""] = new RegExp(`^/(twiml|status)/(${uuid})$`, "i").exec(path(req)) ?? [];
    if (req.method !== "POST" || !route) return closed(res, 404);
    const twilio = twilioEnv(env);
    if ("missing" in twilio) return closed(res, 503);
    const params = new URLSearchParams(await readBody(req).catch(() => ""));
    // Twilio signs the exact URL it was given, which is PUBLIC_URL + the path we sent it.
    const signed = validSignature(twilio.authToken, twilio.publicUrl + req.url, params, header(req, "x-twilio-signature"));
    if (!signed) {
      // Names only, never values: enough to tell a wrong token from a request that came unsigned.
      const seen = Object.keys(req.headers).filter((h) => /twilio|content-type|user-agent/.test(h));
      // Anyone can send this request: only plain field names reach the log, and only a few of them.
      const fields = [...params.keys()].filter((k) => /^\w{1,32}$/.test(k)).slice(0, 24);
      console.error(`call: refused a request to /${route} (signature); fields: ${fields.join(",") || "none"}; headers: ${seen.join(",")}`);
      return closed(res, 403);
    }
    const session = sessions.get(id);
    if (route === "status") {
      session?.status(params.get("CallStatus") ?? "");
      return closed(res, 204);
    }
    // A call that ended before it was answered hangs up instead of hearing an application error.
    console.log(`call: TwiML served${session ? "" : " (no such call: hang up)"}`);
    res.writeHead(200, { "Content-Type": "text/xml" }).end(session?.twiml(twilio) ?? hangupTwiml);
  });

  server.on("upgrade", (req, socket, head) => {
    socket.on("error", () => socket.destroy()); // a client that resets mid-handshake must not crash the process
    const [, kind, id = ""] = new RegExp(`^/(ws/call|relay)/(${uuid})$`, "i").exec(path(req)) ?? [];
    const session = sessions.get(id);
    // Calls are started only from the web on this machine (Vite proxy): never through the public tunnel,
    // where anyone with PUBLIC_URL could dial any number on our account, and never from another page.
    const local =
      loopHost.test(req.headers.host ?? "") &&
      !("cf-connecting-ip" in req.headers) &&
      (!req.headers.origin || loopOrigin.test(req.headers.origin));
    // One web socket per call id; the relay only for a call we placed, whose TwiML Twilio has fetched,
    // and that has no relay yet.
    // ponytail: the relay handshake is not signature-checked; the call id is a random UUID only Twilio and
    // the browser know. Check X-Twilio-Signature on the upgrade if that ever stops being enough.
    const ok = kind === "ws/call" ? !session && local : kind === "relay" && session?.awaitsRelay();
    if (kind === "relay") console.log(`call: relay ${ok ? "connected" : "refused"}`);
    if (!ok) return void socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (kind === "relay") return session!.attachRelay(ws);
      sessions.set(id, createSession(id, ws, { brain, env, holdMs, onEnd: () => sessions.delete(id) }));
    });
  });
  return server;
}

/** Call ids are random UUIDs (the web makes them with crypto.randomUUID): not guessable. */
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const loopHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const loopOrigin = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const path = (req: IncomingMessage) => URL.parse(req.url ?? "/", "http://call")?.pathname ?? "";
const header = (req: IncomingMessage, name: string) => [req.headers[name]].flat()[0];

async function readBody(req: IncomingMessage): Promise<string> {
  let raw = "";
  for await (const chunk of req) {
    raw += chunk;
    if (raw.length > maxBodyBytes) throw new Error("body too large");
  }
  return raw;
}

if (import.meta.main) {
  const port = Number(process.env.CALL_PORT || 5303);
  createCallServer().listen(port, "127.0.0.1", () => console.log(`call: http://127.0.0.1:${port} (ws /ws/call/:id)`));
}
