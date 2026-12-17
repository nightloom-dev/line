import { ArrowLeft, Pencil, Phone, Plus, ReceiptText, Save, Trash2 } from "lucide-react";
import { useState, type FormEvent } from "react";
import type { z } from "zod";
import type { SummaryProps } from "../cards/contract";
import { usd } from "../cards/Offer";
import { day } from "../cards/Summary";
import { Bill, byPromoEnd, daysLeft, loadBills, promoStatus, saveBills } from "./billStore";

const labels: Record<string, string> = { name: "Name", provider: "Provider", price: "Monthly price", promoEnds: "Promo ends", phone: "Phone" };
const problems = (e: z.ZodError) => e.issues.map((i) => `${labels[String(i.path[0])] ?? "Bill"}: ${i.message}`).join("; ");
const cannotSave = "This browser did not let Line save bills (private mode or storage off).";

// "(212) 555-0147" → "+12125550147"; anything else goes to the schema as typed, and it says what is wrong.
const e164 = (phone: string) => {
  const digits = phone.replace(/\D/g, "");
  return digits.length === 10 ? `+1${digits}` : digits.length === 11 && digits[0] === "1" ? `+${digits}` : phone.trim();
};

type Draft = { name: string; provider: string; price: string; promoEnds: string; phone: string };
const empty: Draft = { name: "", provider: "", price: "", promoEnds: "", phone: "" };

type Props = { onRenegotiate: (bill: Bill) => void; onBack: () => void };

/** Bills board: bills and subscriptions by promo end, soonest first; Renegotiate opens the Mission. */
export function Bills({ onRenegotiate, onBack }: Props) {
  const [bills, setBills] = useState(loadBills);
  const [draft, setDraft] = useState(empty);
  const [editing, setEditing] = useState<string>(); // id of the bill in the form
  const [error, setError] = useState<string>();
  const field = (key: keyof Draft) => ({
    value: draft[key],
    onChange: (e: { target: { value: string } }) => setDraft((d) => ({ ...d, [key]: e.target.value })),
  });

  const store = (next: Bill[]) => {
    try {
      saveBills(next);
    } catch {
      setError(cannotSave);
      return false;
    }
    setBills(next);
    setError(undefined);
    return true;
  };
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const parsed = Bill.safeParse({
      id: editing ?? crypto.randomUUID(),
      name: draft.name,
      provider: draft.provider,
      price: draft.price === "" ? NaN : Number(draft.price),
      promoEnds: draft.promoEnds || undefined,
      phone: draft.phone.trim() ? e164(draft.phone) : undefined,
    });
    if (!parsed.success) return setError(problems(parsed.error));
    const next = editing ? bills.map((b) => (b.id === editing ? parsed.data : b)) : [...bills, parsed.data];
    if (store(next)) {
      setDraft(empty);
      setEditing(undefined);
    }
  };
  const edit = (b: Bill) => {
    setEditing(b.id);
    setError(undefined);
    setDraft({ name: b.name, provider: b.provider, price: String(b.price), promoEnds: b.promoEnds ?? "", phone: b.phone ?? "" });
  };
  const remove = (b: Bill) => {
    if (!confirm(`Remove ${b.name} (${b.provider}) from your bills?`)) return;
    if (store(bills.filter((x) => x.id !== b.id)) && editing === b.id) {
      setEditing(undefined);
      setDraft(empty);
    }
  };

  return (
    <main className="screen">
      <header className="screen-head">
        <div className="head-row">
          <p className="eyebrow">Bills</p>
          <button className="link" onClick={onBack}>
            <ArrowLeft aria-hidden size={14} /> Mission
          </button>
        </div>
        <h1>
          Your bills, <em>soonest promo end first.</em>
        </h1>
      </header>
      <div className="signal" aria-hidden />
      <div className="screen-body">
        <section aria-label="Your bills">
          {bills.length === 0 ? (
            <p className="card-note">No bills yet. Add one: Line sorts them by when the promo price ends, and one tap renegotiates.</p>
          ) : (
            <ol className="line bills" aria-label="Bills">
              {byPromoEnd(bills).map((b) => {
                // Ended, or ends within 30 days: the one to renegotiate now.
                const soon = b.promoEnds !== undefined && daysLeft(b.promoEnds) <= 30;
                return (
                  <li key={b.id} data-soon={soon ? "" : undefined}>
                    <div className="item-meta">
                      {b.promoEnds ? (
                        <>
                          <time dateTime={b.promoEnds}>{day(b.promoEnds)}</time>
                          <span>promo {promoStatus(b.promoEnds)}</span>
                        </>
                      ) : (
                        <span>no promo end date</span>
                      )}
                    </div>
                    <article className="card bill" aria-label={`${b.name}, ${b.provider}`}>
                      <header className="card-head">
                        <ReceiptText aria-hidden size={16} /> {b.provider}
                      </header>
                      <div className="bill-row">
                        <p className="card-title">{b.name}</p>
                        <p className="bill-price">
                          {usd(b.price)}
                          <span>/mo</span>
                        </p>
                      </div>
                      <div className="card-actions">
                        <button className={soon ? "btn primary" : "btn"} onClick={() => onRenegotiate(b)}>
                          <Phone aria-hidden size={15} /> Renegotiate
                        </button>
                        <button className="btn ghost" onClick={() => edit(b)}>
                          <Pencil aria-hidden size={15} /> Edit
                        </button>
                        <button className="btn ghost" onClick={() => remove(b)}>
                          <Trash2 aria-hidden size={15} /> Remove
                        </button>
                      </div>
                    </article>
                  </li>
                );
              })}
            </ol>
          )}
        </section>

        <aside className="card controls" aria-label={editing ? "Edit bill" : "Add a bill"}>
          <form className="follow-form" onSubmit={submit}>
            <header className="card-head">
              {editing ? <Pencil aria-hidden size={16} /> : <Plus aria-hidden size={16} />} {editing ? "Edit bill" : "Add a bill"}
            </header>
            <label className="form-field">
              Name
              <input className="field" required placeholder="Internet 500" {...field("name")} />
            </label>
            <label className="form-field">
              Provider
              <input className="field" required placeholder="Brightwave Internet" {...field("provider")} />
            </label>
            <div className="bill-fields">
              <label className="form-field">
                Monthly price, $
                <input className="field" required type="number" min="0" step="0.01" inputMode="decimal" {...field("price")} />
              </label>
              <label className="form-field">
                Promo ends
                <input className="field" type="date" {...field("promoEnds")} />
              </label>
            </div>
            <label className="form-field">
              Phone (optional)
              <input className="field" type="tel" placeholder="(212) 555-0147" {...field("phone")} />
            </label>
            {error && (
              <p className="card-note scout-error" role="alert">
                {error}
              </p>
            )}
            <div className="card-actions">
              <button className="btn primary" type="submit">
                {editing ? "Save bill" : "Add bill"}
              </button>
              {editing && (
                <button
                  className="btn ghost"
                  type="button"
                  onClick={() => {
                    setEditing(undefined);
                    setDraft(empty);
                    setError(undefined);
                  }}
                >
                  Cancel
                </button>
              )}
            </div>
          </form>
          <p className="card-note">Saved only in this browser: no account, nothing leaves this device.</p>
        </aside>
      </div>
    </main>
  );
}

const addDays = (date: string, days: number) => {
  const d = new Date(`${date}T12:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
};

type SaveProps = {
  bill: Bill;
  /** What the call's summary card said. */
  summary?: z.infer<typeof SummaryProps>;
  /** The figures come from a sample log: the form says so. */
  sample?: boolean;
  onSaved: (bill: Bill) => void;
};

/** On the Summary of a call for a saved bill: the new price and promo end go back to that bill. */
export function SaveToBill({ bill, summary, sample, onSaved }: SaveProps) {
  // ponytail: the summary has no promo end; its reminder is "two weeks before a promo ends" (SummaryProps),
  // so the end is guessed from it and left for the user to check. A `promoEnds` prop would make it exact.
  const guess = summary?.remindOn && addDays(summary.remindOn, 14);
  const [price, setPrice] = useState(String(summary?.after ?? bill.price));
  const [promoEnds, setPromoEnds] = useState(guess ?? bill.promoEnds ?? "");
  const [note, setNote] = useState<string>();

  const save = (e: FormEvent) => {
    e.preventDefault();
    const parsed = Bill.safeParse({ ...bill, price: price === "" ? NaN : Number(price), promoEnds: promoEnds || undefined });
    if (!parsed.success) return setNote(problems(parsed.error));
    try {
      saveBills(loadBills().map((b) => (b.id === bill.id ? parsed.data : b)));
    } catch {
      return setNote(cannotSave);
    }
    setNote(`Saved: ${bill.name} is now ${usd(parsed.data.price)}/mo on your bills.`);
    onSaved(parsed.data);
  };

  return (
    <form className="card follow-form" aria-label="Save to your bill" onSubmit={save}>
      <header className="card-head">
        <ReceiptText aria-hidden size={16} /> Save to your bill · {bill.name}
      </header>
      {sample && <p className="card-note">Sample call: these are the sample's figures, not what {bill.provider} agreed.</p>}
      <div className="bill-fields">
        <label className="form-field">
          New monthly price, $
          <input className="field" required type="number" min="0" step="0.01" inputMode="decimal" value={price} onChange={(e) => setPrice(e.target.value)} />
        </label>
        <label className="form-field">
          New promo end
          <input className="field" type="date" value={promoEnds} onChange={(e) => setPromoEnds(e.target.value)} />
        </label>
      </div>
      {guess && <p className="card-note">The promo end is two weeks after the reminder date: check it against what the agent said.</p>}
      <div className="card-actions">
        <button className="btn primary" type="submit">
          <Save aria-hidden size={15} /> Save to bill
        </button>
      </div>
      {note && (
        <p className="card-note" role="status">
          {note}
        </p>
      )}
    </form>
  );
}
