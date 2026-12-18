// One live model call through `hear`, with its timing (SPEC §5: end of turn → first card ≤ 1.2 s).
// Costs a fraction of a cent. Run: npm run smoke (reads ANTHROPIC_API_KEY from the repo root .env).
import { hear, type Mission } from "../src/index.ts";

const mission: Mission = {
  goal: "Lower the internet bill",
  business: "Brightwave Internet",
  customer: "Alex Rivera",
  target: 55,
  redLines: ["No new contract", "No TV or phone bundle"],
  facts: ["Internet 500 at $89/mo, promo ended Oct 31", "Cascade Fiber sells 500 Mbps for $45/mo at this address, no contract."],
};
const utterance = "I can offer Internet 500 at sixty-five dollars a month for twelve months, no contract. After that it goes back to eighty-nine.";

const start = performance.now();
const heard = await hear(mission, [{ speaker: "agent", text: "Thanks for holding, this is Maria on the loyalty team." }], utterance);
console.log(JSON.stringify(heard, null, 2));
console.log(`hear: ${Math.round(performance.now() - start)} ms`);
