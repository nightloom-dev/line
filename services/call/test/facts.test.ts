import { expect, it } from "vitest";
import { sameFact } from "../src/session.ts";

it("a fact said again in other words is the same fact", () => {
  expect(sameFact("Internet 500 is $89 a month", "Internet 500 plan currently $89 a month")).toBe(true);
  expect(sameFact("Internet 500 plan currently $89 a month", "Brightwave Internet's Internet 500 plan is $89 a month", "Brightwave Internet")).toBe(true);
  expect(sameFact("Confirmation number is 88213", "The confirmation number 88213")).toBe(true);
});

it("a reversal, another date, name or number is a new fact", () => {
  for (const [a, b] of [
    ["Item is in stock", "Item is not in stock"],
    ["A new contract is required", "No new contract is required"],
    ["Promo price ends March 15", "Promo price ends April 15"],
    ["Agent is Maria from billing", "Agent is John from billing"],
    ["Promo price $65 for 12 months", "Price after 12 months is $65"],
    ["Business can offer $83 a month", "Business can offer $80 a month"],
    ["Confirmation number 88213", "Confirmation number 88214"],
  ])
    expect(sameFact(a!, b!), `${a} / ${b}`).toBe(false);
});
