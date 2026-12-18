// Process 1: the live call. The web steers over /ws/call/:id; Twilio fetches /twiml/:id, reports to
// /status/:id and talks over /relay/:id (ConversationRelay: Twilio does speech, we do text).
// Start with `npm start` in this folder; the npm script loads the repo root .env.
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import { WebSocketServer } from "ws";
import * as stubBrain from "./brain.ts";
import { createSession, type Brain, type Session } from "./session.ts";
import { hangupTwiml, twilioEnv, validSignature } from "./twilio.ts";

const maxBodyBytes = 64_000;
const closed = (res: ServerResponse, status: number) => res.writeHead(status).end();

export type CallServerOptions = {
  /** The brain; until services/brain lands, a stub with the same functions. */
  brain?: Brain;
  env?: NodeJS.ProcessEnv;
  /** How long a card waits for a tap before Line says a hold phrase (SPEC §5). */
  holdMs?: number;
};

export function createCallServer({ brain = stubBrain, env = process.env, holdMs = 3000 }: CallServerOptions = {}): Server {
  const sessions = new Map<string, Session>();
  const wss = new WebSocketServer({ noServer: true, maxPayload: maxBodyBytes });

  const server = createServer(async (req, res) => {
    const [, route, id = ""] = /^\/(twiml|status)\/([\w-]{1,64})$/.exec(path(req)) ?? [];
    if (req.method !== "POST" || !route) return closed(res, 404);
    const twilio = twilioEnv(env);
    if ("missing" in twilio) return closed(res, 503);
    const params = new URLSearchParams(await readBody(req).catch(() => ""));
    // Twilio signs the exact URL it was given, which is PUBLIC_URL + the path we sent it.
    const signed = validSignature(twilio.authToken, twilio.publicUrl + req.url, params, header(req, "x-twilio-signature"));
    if (!signed) return closed(res, 403);
    const session = sessions.get(id);
    if (route === "status") {
      session?.status(params.get("CallStatus") ?? "");
      return closed(res, 204);
    }
    // A call that ended before it was answered hangs up instead of hearing an application error.
    res.writeHead(200, { "Content-Type": "text/xml" }).end(session?.twiml(twilio) ?? hangupTwiml);
  });

  server.on("upgrade", (req, socket, head) => {
    const [, kind, id = ""] = /^\/(ws\/call|relay)\/([\w-]{1,64})$/.exec(path(req)) ?? [];
    const session = sessions.get(id);
    // Calls are started only from the web on this machine (Vite proxy), never through the public tunnel:
    // anyone with PUBLIC_URL could otherwise dial any number on our account.
    const viaTunnel = req.headers.host === publicHost(env) || "cf-connecting-ip" in req.headers;
    // One web socket per call id; the relay only for a call we placed and that has no relay yet.
    // ponytail: the relay handshake is not signature-checked; the call id is a random UUID only Twilio and
    // the browser know. Check X-Twilio-Signature on the upgrade if ids ever become guessable.
    const ok = kind === "ws/call" ? !session && !viaTunnel : kind === "relay" && session?.awaitsRelay();
    if (!ok) return void socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (kind === "relay") return session!.attachRelay(ws);
      sessions.set(id, createSession(id, ws, { brain, env, holdMs, onEnd: () => sessions.delete(id) }));
    });
  });
  return server;
}

const publicHost = (env: NodeJS.ProcessEnv) => URL.parse(env.PUBLIC_URL ?? "")?.host;
const path = (req: IncomingMessage) => new URL(req.url ?? "/", "http://call").pathname;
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
  const port = Number(process.env.CALL_PORT ?? 5303);
  createCallServer().listen(port, "127.0.0.1", () => console.log(`call: http://127.0.0.1:${port} (ws /ws/call/:id)`));
}
