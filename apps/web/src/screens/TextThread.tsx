import type { SmsMessage } from "@line/tools-api";
import { ArrowLeft, FlaskConical, MessageSquareText, Send, TriangleAlert } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { Card } from "../cards/Card";
import type { Tap } from "@line/contract";
import { ReceiptLine } from "../cards/Receipt";
import { messageOf, orDemo, sameRequestOnRetry, type Tools } from "../tools/client";
import { customer, type CallPlan, type Mission } from "./Mission";

/** What a business text offers, as far as the rules below can read it. */
export type TextOffer = { price: number; term?: string; contract?: boolean; afterPromo?: number };

const usd = String.raw`\$(\d+(?:\.\d\d)?)`;
const monthly = new RegExp(`${usd}\\s*(?:/\\s*mo(?:nth)?\\b|a month|per month)`, "i");
const thenPrice = new RegExp(`(?:then|after that|after the promo|goes (?:back |up )?to)\\D{0,12}${usd}`, "i");
const months = /\b\d+[ -]months?\b/i;
/** SPEC §6: secrets are spoken once, never stored, and a text stays in the message log. */
export const asksForSecret = (text: string) =>
  /\b(PIN|passcode|password|security code|last (?:4|four) digits|card number|SSN)\b/i.test(text);

/**
 * There is no brain for texts yet, so a few fixed rules read them: a monthly price makes an Offer card,
 * anything else stays a plain message the user answers with quick replies or their own words.
 * ponytail: the first monthly price is taken as the offer ("your $89/mo plan can drop to $65/mo" reads $89);
 * the card sits under the text it was read from. Replace with a brain-written card once the brain takes texts.
 */
export function readOffer(text: string): TextOffer | undefined {
  const price = text.match(monthly);
  if (!price) return undefined;
  const after = text.match(thenPrice);
  const noContract = /\bno contract\b|\bwithout (?:a )?contract\b/i.test(text);
  return {
    price: Number(price[1]),
    term: text.match(months)?.[0],
    contract: noContract ? false : /\bcontract\b/i.test(text) ? true : undefined,
    afterPromo: after && after.index! > price.index! ? Number(after[1]) : undefined,
  };
}

// Positional arguments of the Offer card (cards/contract.ts); null for what the text did not say.
const lit = (v: unknown) => (v === undefined ? "null" : JSON.stringify(v));
export const offerCard = (o: TextOffer, counters: number[], leverage?: string) =>
  `root = Offer("Offer by text", ${o.price}, ${lit(o.term)}, ${lit(o.contract)}, ${lit(o.afterPromo)}, ${lit(counters)}, ${lit(leverage)})`;

const money = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

/** The text a tap on an Offer card drafts. It goes into the composer; only Send sends it. */
export function replyFor(tap: Tap, offer: TextOffer, leverage?: string): string | undefined {
  if (tap.action === "accept")
    return `Yes, please go ahead with ${money(offer.price)}/mo${offer.term ? ` for ${offer.term}` : ""}. Please text me the confirmation number.`;
  if (tap.action === "counter") return `Could you do ${money(Number(tap.value))}/mo?`;
  if (tap.action === "leverage" && leverage) return `${leverage} Can you match that?`;
  if (tap.action === "ask_after_promo") return "What will the monthly price be after the promo ends?";
}

const lower = (s: string) => s.charAt(0).toLowerCase() + s.slice(1);
/** The first text: the AI disclosure (SPEC §6) and the goal. The target price stays with the user. */
const opener = (m: Mission) =>
  `Hi, this is an AI assistant texting on behalf of ${customer.name}. ${customer.name.split(" ")[0]} would like to ${lower(m.goal)}.`;

const clock = (iso?: string) => (iso ? new Date(iso).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" }) : "");
const pretty = (phone: string) => phone.replace(/^\+1(\d{3})(\d{3})(\d{4})$/, "($1) $2-$3");

type Props = {
  mission: Mission;
  plan: CallPlan;
  /** The business's number (E.164). */
  phone: string;
  tools: Tools;
  /** Loads the stand-in for `tools` when it is not reachable (development only); the screen then says so. */
  demo?: () => Promise<Tools>;
  /** How often the thread asks for new texts (listing is free). */
  pollMs?: number;
  onExit: () => void;
};

/** Text mode: an SMS thread with the business; its offers become the call's cards, and only Send sends. */
export function TextThread({ mission: m, plan, phone, tools, demo, pollMs = 4000, onExit }: Props) {
  const [api, setApi] = useState(tools);
  const [ready, setReady] = useState(false); // the thread has been read once: sending can start
  const [messages, setMessages] = useState<SmsMessage[]>([]);
  const [draft, setDraft] = useState(() => opener(m));
  const [sending, setSending] = useState(false);
  const [error, setError] = useState<string>();
  const [spent, setSpent] = useState<{ source: string; cost: number; count: number }>();
  const unlisted = useRef(new Map<string, SmsMessage>()); // texts sent here that the list does not show yet
  // Kept while a send got no answer: repeating the same text with the same id sends it once.
  const pending = useRef<{ text: string; requestId: string }>(undefined);

  const leverage = m.leverage.find((l) => l.kind === "competitor")?.text;
  const counters = (o: TextOffer) => (plan.target !== undefined && plan.target < o.price ? [plan.target] : []);
  const quickReplies = [
    ...(plan.target !== undefined ? [`Could you do $${plan.target}/mo?`] : []),
    "Yes, please.",
    "No, thanks.",
    "Can you confirm that in writing?",
  ];

  // Poll the thread; each answer schedules the next round. Until the first answer, a missing tools service
  // means the development stand-in (a labelled demo thread); after that, an outage is only an error.
  const answered = useRef(false);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    const poll = async () => {
      try {
        const fallback = answered.current ? undefined : demo;
        const { messages: listed } = await orDemo(api, fallback, setApi, (t) => t.pollSms(phone));
        if (stopped) return;
        answered.current = true;
        for (const msg of listed) unlisted.current.delete(msg.id);
        setReady(true);
        setMessages([...listed, ...unlisted.current.values()]);
        setError(undefined);
      } catch (e) {
        if (stopped) return;
        setError(messageOf(e));
      }
      timer = setTimeout(poll, pollMs);
    };
    void poll();
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [api, demo, phone, pollMs]);

  const send = async () => {
    const text = draft.trim();
    if (!text || sending || !ready) return;
    const requestId = pending.current?.text === text ? pending.current.requestId : crypto.randomUUID();
    pending.current = { text, requestId };
    setSending(true);
    setError(undefined);
    try {
      const sent = await api.sendSms({ requestId, to: phone, text });
      pending.current = undefined;
      const message = { ...sent.message, at: sent.message.at ?? new Date().toISOString() };
      if (message.id) unlisted.current.set(message.id, message);
      setMessages((all) => [...all, message]);
      if (!api.demo)
        setSpent((s) => ({ source: sent.receipt.source, cost: (s?.cost ?? 0) + sent.receipt.costUsd, count: (s?.count ?? 0) + 1 }));
      setDraft("");
    } catch (e) {
      if (!sameRequestOnRetry(e)) pending.current = undefined; // answered: the next send is a new text
      setError(messageOf(e));
    } finally {
      setSending(false);
    }
  };

  // Only the business's newest text, still unanswered, takes taps.
  const open = messages.at(-1)?.direction === "in" ? messages.length - 1 : -1;

  return (
    <main className="screen call">
      <header className="screen-head">
        <p className="eyebrow">
          Text · {pretty(phone)}
          {api.demo && " · demo data"}
        </p>
        <h1>
          {m.business}, <em>by text.</em>
        </h1>
      </header>
      {api.demo && (
        <p className="demo-note" role="note">
          <FlaskConical aria-hidden size={16} />
          Demo data: the tools service is not running, so no text is sent and the business's answers are made up.
        </p>
      )}
      <div className="signal" aria-hidden />
      <div className="screen-body">
        <ol className="line call-line" aria-label="Texts">
          {messages.map((msg, i) => {
            const incoming = msg.direction === "in";
            const offer = incoming ? readOffer(msg.text) : undefined;
            return (
              <li
                key={i}
                className={offer ? "call-card" : "said"}
                data-speaker={incoming ? "agent" : "line"}
                data-move={offer ? (i === open ? "open" : "past") : undefined}
              >
                <div className="item-meta">
                  <time>{clock(msg.at)}</time>
                  <span>{incoming ? m.business : "Line"}</span>
                  {msg.status && <span>{msg.status}</span>}
                </div>
                <p className="sms-text">{msg.text}</p>
                {offer && (
                  <>
                    <fieldset disabled={i !== open}>
                      <Card
                        cardId={msg.id || String(i)}
                        openui={offerCard(offer, counters(offer), leverage)}
                        onTap={(tap) => setDraft((d) => replyFor(tap, offer, leverage) ?? d)}
                      />
                    </fieldset>
                    <p className="call-note">Card read from the text above; a tap drafts your answer.</p>
                  </>
                )}
                {incoming && asksForSecret(msg.text) && (
                  <p className="call-note">
                    <TriangleAlert aria-hidden size={14} /> Do not text a PIN or card digits: texts stay in the message
                    log. Call and say it yourself.
                  </p>
                )}
              </li>
            );
          })}
        </ol>
        <aside className="call-side">
          <form
            className="card composer"
            onSubmit={(e) => {
              e.preventDefault();
              void send();
            }}
          >
            <header className="card-head">
              <MessageSquareText aria-hidden size={16} /> Your text
            </header>
            <div className="chips" aria-label="Quick replies">
              {quickReplies.map((q) => (
                <button key={q} type="button" className="chip" onClick={() => setDraft(q)}>
                  {q}
                </button>
              ))}
            </div>
            <textarea
              className="field"
              aria-label="Text to send"
              rows={5}
              maxLength={1600}
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
            />
            <p className="card-note">
              {ready ? "Nothing goes out until you tap Send." : "Reading the thread…"}
            </p>
            <div className="card-actions">
              <button type="submit" className="btn primary" disabled={!draft.trim() || sending || !ready}>
                <Send aria-hidden size={15} /> Send
              </button>
            </div>
          </form>
          {spent && (
            <ReceiptLine source={spent.source} cost={spent.cost} detail={`${spent.count} text${spent.count > 1 ? "s" : ""} sent`} />
          )}
          {error && (
            <p className="card-note" role="alert">
              {error}
            </p>
          )}
          <button className="btn" onClick={onExit}>
            <ArrowLeft aria-hidden size={15} /> Back to mission
          </button>
        </aside>
      </div>
    </main>
  );
}
