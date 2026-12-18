import { defineComponent } from "@openuidev/react-lang";
import { BadgeDollarSign } from "lucide-react";
import { OfferProps } from "./contract";
import { useTap } from "./tap";

const usd = (n: number) => `$${Number.isInteger(n) ? n : n.toFixed(2)}`;

export const Offer = defineComponent({
  name: "Offer",
  description: "An offer the agent made: price, term, contract, price after the promo. The user accepts, counters, mentions leverage or asks what happens after the promo.",
  props: OfferProps,
  component: ({ props: p }) => {
    const { tap, disabled } = useTap();
    return (
      <article className="card" data-kind="offer">
        <header className="card-head">
          <BadgeDollarSign aria-hidden size={16} /> Offer
        </header>
        <p className="card-title">{p.title}</p>
        <p className="offer-price">
          {usd(p.price)}
          <span>/mo</span>
        </p>
        <ul className="offer-terms">
          {p.term && <li>{p.term}</li>}
          {p.contract !== undefined && (
            <li data-tone={p.contract ? "warn" : "ok"}>{p.contract ? "Contract" : "No contract"}</li>
          )}
          <li data-tone={p.afterPromo === undefined ? "warn" : undefined}>
            {p.afterPromo === undefined ? "After promo: unknown" : `Then ${usd(p.afterPromo)}/mo`}
          </li>
        </ul>
        {p.leverage && <blockquote className="offer-leverage">{p.leverage}</blockquote>}
        <div className="card-actions">
          <button className="btn primary" disabled={disabled} onClick={() => tap("accept")}>
            Accept {usd(p.price)}
          </button>
          {p.counters?.map((amount) => (
            <button key={amount} className="btn" disabled={disabled} onClick={() => tap("counter", amount)}>
              Counter {usd(amount)}
            </button>
          ))}
          {p.leverage && (
            <button className="btn ghost" disabled={disabled} onClick={() => tap("leverage")}>
              Mention leverage
            </button>
          )}
          <button className="btn ghost" disabled={disabled} onClick={() => tap("ask_after_promo")}>
            Ask about after-promo price
          </button>
        </div>
      </article>
    );
  },
});
