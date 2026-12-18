import { useIsStreaming, useTriggerAction, type ActionEvent } from "@openuidev/react-lang";
import type { Tap } from "@line/contract";

const TAP = "tap";

/**
 * For buttons inside a card: `tap(action, value?)` sends a tap through the
 * OpenUI renderer. `disabled` is true while the card is still streaming.
 */
export function useTap() {
  const trigger = useTriggerAction();
  const disabled = useIsStreaming();
  // The label is what OpenUI would show as a chat message; we keep it free of the value
  // so a secret (InfoRequest) never lands anywhere but the tap itself.
  const tap = (action: string, value?: string | number) =>
    void trigger(action, undefined, { type: TAP, params: value === undefined ? { action } : { action, value } });
  return { tap, disabled };
}

/** Renderer action → contract tap for the card it came from; null for anything else. */
export function toTap(cardId: string, event: ActionEvent): Tap | null {
  if (event.type !== TAP || typeof event.params.action !== "string") return null;
  const { action, value } = event.params;
  return typeof value === "string" || typeof value === "number"
    ? { type: "tap", cardId, action, value }
    : { type: "tap", cardId, action };
}
