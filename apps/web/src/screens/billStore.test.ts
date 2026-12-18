import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { byPromoEnd, daysLeft, loadBills, missionFor, promoStatus, saveBills, type Bill } from "./billStore";

const KEY = "line.bills.v1";
const internet: Bill = { id: "b1", name: "Internet 500", provider: "Brightwave Internet", price: 89, promoEnds: "2027-01-10", phone: "+12125550147" };
const phone: Bill = { id: "b2", name: "Unlimited plan", provider: "Northline Mobile", price: 64.99, promoEnds: "2026-11-30" };
const gym: Bill = { id: "b3", name: "Gym", provider: "Ironside", price: 35 };

let warn: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  localStorage.clear();
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
});
afterEach(() => warn.mockRestore());

describe("bill store", () => {
  it("round-trips bills through localStorage under a versioned key", () => {
    expect(loadBills()).toEqual([]);
    saveBills([internet, phone, gym]);
    expect(JSON.parse(localStorage.getItem(KEY)!)).toHaveLength(3);
    expect(loadBills()).toEqual([internet, phone, gym]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("drops bad data with a warning and keeps the good bills", () => {
    localStorage.setItem(
      KEY,
      JSON.stringify([
        internet,
        { ...phone, price: "64.99" }, // a string price
        { ...gym, promoEnds: "2026-02-30" }, // not a date
        { ...gym, id: "b4", phone: "555-0147" }, // not E.164
        { id: "b5", name: "", provider: "x", price: 1 },
        null,
        { ...gym, id: "b1" }, // a repeated id
      ]),
    );
    expect(loadBills()).toEqual([internet]);
    expect(warn).toHaveBeenCalledTimes(6);

    for (const junk of ["{not json", '{"bills": []}', "42"]) {
      warn.mockClear();
      localStorage.setItem(KEY, junk);
      expect(loadBills()).toEqual([]);
      expect(warn).toHaveBeenCalledTimes(1);
    }
  });

  it("sorts by promo end, soonest (or ended) first, bills without a date last", () => {
    const tv: Bill = { id: "b6", name: "TV", provider: "Cableco", price: 20, promoEnds: "2027-01-10" };
    expect(byPromoEnd([gym, internet, tv, phone]).map((b) => b.id)).toEqual(["b2", "b1", "b6", "b3"]);
  });

  it("counts whole days left in local time, across a month and a DST change", () => {
    const today = new Date(2026, 11, 17, 23, 30); // Dec 17, 11:30 pm
    expect(daysLeft("2026-12-17", today)).toBe(0);
    expect(daysLeft("2026-12-18", today)).toBe(1);
    expect(daysLeft("2027-01-10", today)).toBe(24);
    expect(daysLeft("2026-12-01", today)).toBe(-16);
    expect(daysLeft("2027-04-01", new Date(2027, 2, 1, 0, 5))).toBe(31); // March 14 springs forward in the US

    expect(promoStatus("2027-01-10", today)).toBe("ends in 24 days");
    expect(promoStatus("2026-12-18", today)).toBe("ends tomorrow");
    expect(promoStatus("2026-12-17", today)).toBe("ends today");
    expect(promoStatus("2026-12-16", today)).toBe("ended yesterday");
    expect(promoStatus("2026-12-01", today)).toBe("ended 16 days ago");
  });
});

describe("Renegotiate prefill", () => {
  it("builds the Mission for a bill: goal, plan, target at 80%, red lines, the provider's phone", () => {
    const m = missionFor(internet, new Date(2026, 11, 17));
    expect(m.goal).toBe("Renegotiate Internet 500");
    expect(m.business).toBe("Brightwave Internet");
    expect(m.plan).toMatchObject({ name: "Internet 500", price: 89, note: "Promo ends in 24 days" });
    expect(m.plan!.receipt).toEqual({ source: "Your bills", cost: 0, detail: "Saved in this browser" });
    expect(m.target).toEqual({ value: 71, min: 45 });
    expect(m.redLines.filter((r) => r.on).map((r) => r.id)).toEqual(["no-contract", "no-bundle"]);
    expect(m.leverage).toEqual([]);
    expect(m.scout).toBeUndefined();
    expect(m.contact).toEqual({ phone: "+12125550147" });

    expect(missionFor(gym).plan!.note).toBe("No promo end date saved");
    expect(missionFor(gym).contact).toBeUndefined();
  });
});
