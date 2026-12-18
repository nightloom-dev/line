import { describe, expect, it } from "vitest";
import { ClientEvent, ServerEvent } from "../src/index";

const mission = { goal: "Lower the bill", business: "Brightwave", customer: "Alex Rivera", redLines: ["No new contract"], facts: [] };

describe("client events", () => {
  it("start a live call with a mission and an E.164 phone, or a practice with a persona", () => {
    expect(ClientEvent.parse({ type: "start", mission: { ...mission, phone: "+12125550147" } })).toMatchObject({ type: "start" });
    const practice = { company: "Brightwave", product: "Internet 500", price: 89, floor: 55, style: "firm" };
    expect(ClientEvent.parse({ type: "start", practice })).toEqual({ type: "start", practice });
  });

  it("reject a start without a usable phone or with neither mission nor practice", () => {
    expect(ClientEvent.safeParse({ type: "start", mission: { ...mission, phone: "212 555 0147" } }).success).toBe(false);
    expect(ClientEvent.safeParse({ type: "start" }).success).toBe(false);
  });

  it("keep taps, say and hangup as before", () => {
    expect(ClientEvent.parse({ type: "tap", cardId: "offer-1", action: "counter", value: 50 })).toMatchObject({ value: 50 });
    expect(ClientEvent.parse({ type: "hangup" })).toEqual({ type: "hangup" });
  });
});

describe("server events", () => {
  it("need an `at`", () => {
    expect(ServerEvent.safeParse({ type: "state", state: "ended" }).success).toBe(false);
    expect(ServerEvent.parse({ type: "state", state: "ended", at: 1 })).toEqual({ type: "state", state: "ended", at: 1 });
  });
});
