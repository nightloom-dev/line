// Process 1: the live call. The web steers over /ws/call/:id; Twilio fetches /twiml/:id, reports to
// /status/:id and talks over /relay/:id (ConversationRelay: Twilio does speech, we do text).
// With LINE_PHONE=browser there is no Twilio: the other side answers at /phone, a page on this machine
// that speaks the same relay messages (the browser does the speech). With LINE_PHONE=signalwire SignalWire
// takes Twilio's place and streams audio to /relay/:id; signalwire.ts speaks the relay messages for it. With
// LINE_PHONE=retell Retell dials and does the speech, and opens its LLM socket at /retell/llm/:retellCallId.
// With PUBLIC_ORIGIN set, the public site at that origin may start calls too, within the limits in public.ts.
// Start with `npm start` in this folder; the npm script loads the repo root .env.
import * as realBrain from "@line/brain";
import { readFileSync } from "node:fs";
import { Readable } from "node:stream";
import { createServer, type IncomingMessage, type Server, type ServerResponse } from "node:http";
import type { Start } from "@line/contract";
import { WebSocketServer } from "ws";
import { publicLimits } from "./public.ts";
import { retellRelay } from "./retell.ts";
import { createSession, type Brain, type BrowserLine, type Session } from "./session.ts";
import { streamRelay } from "./signalwire.ts";
import { hangupTwiml, twilioEnv, validSignature } from "./twilio.ts";
import { speech } from "./voice.ts";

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
  const publicOrigin = env.PUBLIC_ORIGIN?.replace(/\/+$/, "");
  const limits = publicOrigin ? publicLimits(env) : undefined;

  // The browser line: calls ring on every open /phone page, which then opens the relay itself.
  const phones = new Set<ServerResponse>();
  const ringing = new Map<string, string>(); // call id -> greeting, for a page opened while it rings
  const toPhones = (event: object) => phones.forEach((res) => res.write(`data: ${JSON.stringify(event)}\n\n`));
  // `voice`: this service can say Line's lines (/phone/voice); without it the page uses the browser's voice.
  const ringEvent = (id: string, greeting: string) => ({ type: "ring", id, greeting, voice: Boolean(env.ELEVENLABS_API_KEY) });
  const browserLine: BrowserLine | undefined =
    env.LINE_PHONE === "browser"
      ? {
          ring(id, greeting) {
            ringing.set(id, greeting);
            toPhones(ringEvent(id, greeting));
            console.log("call: ringing the browser line, answer at /phone on this service");
          },
          over(id) {
            if (ringing.delete(id)) toPhones({ type: "over", id });
          },
        }
      : undefined;

  const server = createServer(async (req, res) => {
    if (browserLine && req.method === "GET" && local(req)) {
      if (path(req) === "/phone") return void res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(phonePage());
      if (path(req) === "/phone/calls") {
        res.writeHead(200, { "Content-Type": "text/event-stream", "Cache-Control": "no-store" }).flushHeaders();
        ringing.forEach((greeting, id) => res.write(`data: ${JSON.stringify(ringEvent(id, greeting))}\n\n`));
        phones.add(res);
        return void req.on("close", () => phones.delete(res));
      }
      // Line n of a call, as audio. Only a call's own lines are voiced, by call id, short ones and twice at
      // most: the route does not voice text of a page's choosing.
      const [, id = "", n = ""] = new RegExp(`^/phone/voice/(${uuid})/(\\d{1,4})$`, "i").exec(path(req)) ?? [];
      const text = env.ELEVENLABS_API_KEY ? sessions.get(id)?.spokenLine(Number(n)) : undefined;
      if (text) {
        return void speech(env, text)
          .then((audio) => {
            res.writeHead(200, { "Content-Type": "audio/mpeg", "Cache-Control": "no-store" });
            Readable.fromWeb(audio as import("node:stream/web").ReadableStream).on("error", () => res.destroy()).pipe(res);
          })
          .catch((error) => {
            console.error("call: no voice for a line:", error instanceof Error ? error.message : error);
            closed(res, 502);
          });
      }
    }
    const [, route, id = ""] = new RegExp(`^/(twiml|status)/(${uuid})$`, "i").exec(path(req)) ?? [];
    if (req.method !== "POST" || !route) return closed(res, 404);
    const twilio = twilioEnv(env);
    if ("missing" in twilio) return closed(res, 503);
    const params = new URLSearchParams(await readBody(req).catch(() => ""));
    // Twilio signs the exact URL it was given, which is PUBLIC_URL + the path we sent it; so does SignalWire.
    const sent = header(req, "x-signalwire-signature") ?? header(req, "x-twilio-signature");
    const signed = validSignature(twilio.signingKey, twilio.publicUrl + req.url, params, sent);
    if (!signed) {
      // Names only, never values: enough to tell a wrong token from a request that came unsigned.
      const seen = Object.keys(req.headers).filter((h) => /twilio|signalwire|content-type|user-agent/.test(h));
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
    const [, kind, id = ""] = new RegExp(`^/(ws/call|relay|retell/llm)/(${uuid}|call_\\w{1,64})$`, "i").exec(path(req)) ?? [];
    const session =
      kind === "retell/llm" ? [...sessions.values()].find((s) => s.retellCallId() === id) : /^call_/.test(id) ? undefined : sessions.get(id);
    // Public mode: the public site may start calls too (never on the browser line, which rings this machine).
    const fromSite = Boolean(publicOrigin && !browserLine && req.headers.origin === publicOrigin);
    // One web socket per call id; the relay only for a call we placed, whose TwiML Twilio has fetched (Retell:
    // that it placed under this id), and that has no relay yet. On the browser line the relay comes from the
    // /phone page on this machine.
    // ponytail: the relay handshake is not signature-checked; the call id is a random UUID only Twilio and
    // the browser know (Retell's only Retell and us). Check X-Twilio-Signature on the upgrade if that ever
    // stops being enough.
    const ok =
      kind === "ws/call"
        ? !session && (local(req) || fromSite)
        : (kind === "relay" || kind === "retell/llm") && session?.awaitsRelay() && (!browserLine || local(req));
    if (kind && kind !== "ws/call") console.log(`call: relay ${ok ? "connected" : "refused"}`);
    if (!ok) return void socket.end("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
    wss.handleUpgrade(req, socket, head, (ws) => {
      if (kind === "retell/llm") return session!.attachRelay(retellRelay(ws));
      if (kind === "relay") {
        if (ringing.delete(id)) toPhones({ type: "over", id }); // answered: any other phone page stops ringing
        return session!.attachRelay(env.LINE_PHONE === "signalwire" ? streamRelay(ws, env) : ws);
      }
      // Limits count by visitor: Cloudflare's client address, else the first X-Forwarded-For hop (the proxy's).
      const ip = header(req, "cf-connecting-ip") ?? header(req, "x-forwarded-for")?.split(",")[0]?.trim() ?? req.socket.remoteAddress ?? "";
      const admit = limits && ((start: Start) => limits(ip, start, sessions.size));
      sessions.set(id, createSession(id, ws, { brain, env, holdMs, browserLine, admit, onEnd: () => sessions.delete(id) }));
    });
  });
  return server;
}

/** Call ids are random UUIDs (the web makes them with crypto.randomUUID): not guessable. */
const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const loopHost = /^(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const loopOrigin = /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:\d+)?$/i;
const path = (req: IncomingMessage) => URL.parse(req.url ?? "/", "http://call")?.pathname ?? "";
/**
 * Calls are started, and the browser line answered, only from this machine (the web comes through the Vite
 * proxy): never through the public tunnel, where anyone with PUBLIC_URL could dial any number on our
 * account, and never from another site's page: a browser names one with Origin, or, on the requests it sends
 * without Origin (a frame, an <audio>, a no-cors fetch), with Sec-Fetch-Site.
 */
const local = (req: IncomingMessage) =>
  loopHost.test(req.headers.host ?? "") &&
  !("cf-connecting-ip" in req.headers) &&
  (!req.headers.origin || loopOrigin.test(req.headers.origin)) &&
  req.headers["sec-fetch-site"] !== "cross-site";
const phonePage = () => readFileSync(new URL("./phone.html", import.meta.url));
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
  // CALL_HOST=0.0.0.0 only inside a container behind a reverse proxy; the default keeps the service on loopback.
  const host = process.env.CALL_HOST || "127.0.0.1";
  createCallServer().listen(port, host, () => console.log(`call: http://${host}:${port} (ws /ws/call/:id)`));
}
