// AgentLine helpers shared by scout calls and text mode.
import { ownResource } from "./monid.ts";

/** Number id for AgentLine's `fromNumberId` / `numberId`: the first number in the Monid workspace. */
export const ownNumber = () =>
  ownResource("agentline", "/list-numbers", "externalId", "No AgentLine number in the Monid workspace (agentline /provision-numbers, $2/month)");

/** "agent" is the person at the business (as in the call contract), "line" is our side. */
export function turns(transcript: unknown): { speaker: "agent" | "line" | "unknown"; text: string }[] {
  if (typeof transcript === "string") return transcript ? [{ speaker: "unknown", text: transcript }] : [];
  if (!Array.isArray(transcript)) return [];
  return transcript
    .filter((turn) => typeof turn?.text === "string")
    .map((turn) => ({
      speaker: turn.role === "human" || turn.role === "user" ? "agent" : turn.role === "agent" || turn.role === "assistant" ? "line" : "unknown",
      text: turn.text,
    }));
}
