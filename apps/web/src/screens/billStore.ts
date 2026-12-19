import { Phone } from "@line/tools-api";
import { z } from "zod";
import type { Mission } from "./Mission";

/** One bill or subscription the user tracks. Kept only in this browser: no account, no server. */
export const Bill = z.object({
  id: z.string().min(1),
  name: z.string().trim().min(1, "required"),
  provider: z.string().trim().min(1, "required"),
  price: z.number({ error: "required" }).nonnegative("cannot be negative"),
  /** Last day of the promo price, YYYY-MM-DD. */
  promoEnds: z.iso.date("not a date").optional(),
  /** The provider's line, E.164: Renegotiate's Text instead uses it. */
  phone: Phone.optional(),
});
export type Bill = z.infer<typeof Bill>;

// Bump the version when Bill changes shape; an old key is then simply not read.
const KEY = "line.bills.v1";

/** The saved bills; anything that does not match `Bill` is dropped with a console warning. */
export function loadBills(): Bill[] {
  let saved: unknown;
  try {
    saved = JSON.parse(localStorage.getItem(KEY) ?? "[]");
  } catch (e) {
    console.warn("bills: dropped saved bills that could not be read", e);
    return [];
  }
  if (!Array.isArray(saved)) {
    console.warn("bills: dropped saved bills that are not a list", saved);
    return [];
  }
  const ids = new Set<string>();
  return saved.flatMap((item) => {
    const bill = Bill.safeParse(item);
    if (!bill.success) {
      console.warn("bills: dropped a saved bill that does not match", item, bill.error.issues);
      return [];
    }
    if (ids.has(bill.data.id)) {
      console.warn("bills: dropped a saved bill with a repeated id", item); // edits and React keys go by id
      return [];
    }
    ids.add(bill.data.id);
    return [bill.data];
  });
}

/** Throws when the browser refuses to store (private mode, storage off or full). */
export const saveBills = (bills: Bill[]) => localStorage.setItem(KEY, JSON.stringify(bills));

/** Whole days from `today` (local) to a YYYY-MM-DD date; negative once it has passed. */
export function daysLeft(date: string, today = new Date()) {
  const [y, m, d] = date.split("-").map(Number);
  return Math.round((Date.UTC(y!, m! - 1, d!) - Date.UTC(today.getFullYear(), today.getMonth(), today.getDate())) / 86_400_000);
}

export function promoStatus(date: string, today = new Date()) {
  const n = daysLeft(date, today);
  if (n > 1) return `ends in ${n} days`;
  if (n === 1) return "ends tomorrow";
  if (n === 0) return "ends today";
  return n === -1 ? "ended yesterday" : `ended ${-n} days ago`;
}

/** Soonest promo end first (an ended promo is the most urgent); bills without a date last. */
export const byPromoEnd = (bills: Bill[]) =>
  bills.toSorted(
    (a, b) =>
      (a.promoEnds ?? "9999").localeCompare(b.promoEnds ?? "9999") || a.provider.localeCompare(b.provider) || a.name.localeCompare(b.name),
  );

/**
 * Renegotiate: the Mission for a saved bill. Leverage stays empty until the tools API builds missions
 * (`POST /api/tools/mission`); the target starts at 80% of the price.
 */
export function missionFor(bill: Bill, today = new Date()): Mission {
  return {
    goal: `Renegotiate ${bill.name}`,
    business: bill.provider,
    plan: {
      name: bill.name,
      price: bill.price,
      note: bill.promoEnds ? `Promo ${promoStatus(bill.promoEnds, today)}` : "No promo end date saved",
      receipt: { source: "Your bills", cost: 0, detail: "Saved in this browser" },
    },
    leverage: [],
    target: { value: Math.round(bill.price * 0.8), min: Math.round(bill.price * 0.5) },
    redLines: [
      { id: "no-contract", label: "No new contract", on: true, refuses: "a new contract" },
      { id: "no-bundle", label: "No new bundle or add-ons", on: true, refuses: "a new bundle or add-on" },
      {
        id: "may-cancel",
        label: "Line may say I will cancel",
        on: false,
        says: { on: "May say you'll cancel if the offer stays above target.", off: "Won't say you'll cancel." },
      },
    ],
    contact: bill.phone ? { phone: bill.phone } : undefined,
  };
}
