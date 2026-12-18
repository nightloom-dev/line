import { expect, it } from "vitest";
import { sameFact } from "../src/session.ts";

it("a fact said again in other words is the same fact; new information is not", () => {
  expect(sameFact("Internet 500 plan currently $89 a month", "Brightwave Internet's Internet 500 plan is $89 a month")).toBe(true);
  expect(sameFact("Internet 500 currently $89 a month", "Internet 500 plan currently $89 a month")).toBe(true);
  expect(sameFact("Business can offer $83 a month", "Business can offer $80 a month")).toBe(false);
  expect(sameFact("Business can offer $76 a month on Internet 500", "Internet 500 offered at $76 a month with no new contract")).toBe(false);
});
