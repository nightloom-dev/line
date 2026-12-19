import { useIsStreaming, useTriggerAction, type ActionEvent } from "@openuidev/react-lang";
import { createContext, useContext } from "react";
import type { Tap } from "@line/contract";

const TAP = "tap";

/** What the user last tapped on a card, without any secret value; `refused` when Line would not say it. */
export type Picked = { action: string; value?: string | number; refused?: boolean };
export const PickedContext = createContext<Picked | undefined>(undefined);

/**
 * For buttons inside a card: `tap(action, value?)` sends a tap through the
 * OpenUI renderer. `disabled` is true while the card is still streaming.
 * `picked(action, value?)` marks the button the user tapped: "picked", "refused" or undefined.
 */
export function useTap() {
  const trigger = useTriggerAction();
  const disabled = useIsStreaming();
  const last = useContext(PickedContext);
  const picked = (action: string, value?: string | number) =>
    last?.action === action && (value === undefined || last.value === value) ? (last.refused ? "refused" : "picked") : undefined;
  // The label is what OpenUI would show as a chat message; we keep it free of the value
  // so a secret (InfoRequest) never lands anywhere but the tap itself.
  const tap = (action: string, value?: string | number) =>
    void trigger(action, undefined, { type: TAP, params: value === undefined ? { action } : { action, value } });
  return { tap, disabled, picked };
}

/** Renderer action → contract tap for the card it came from; null for anything else. */
export function toTap(cardId: string, event: ActionEvent): Tap | null {
  if (event.type !== TAP || typeof event.params.action !== "string") return null;
  const { action, value } = event.params;
  return typeof value === "string" || typeof value === "number"
    ? { type: "tap", cardId, action, value }
    : { type: "tap", cardId, action };
}
