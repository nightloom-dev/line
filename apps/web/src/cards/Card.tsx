import { createLibrary, Renderer } from "@openuidev/react-lang";
import { Choice } from "./Choice";
import type { Tap } from "./contract";
import { DeadEnd } from "./DeadEnd";
import { FactList } from "./FactList";
import { InfoRequest } from "./InfoRequest";
import { Offer } from "./Offer";
import { Receipt } from "./Receipt";
import { toTap } from "./tap";
import "./cards.css";

/** Every card the brain can write. Any of them can be the program's `root`. */
export const library = createLibrary({
  components: [Offer, InfoRequest, Choice, DeadEnd, FactList, Receipt],
});

type Props = {
  /** `id` of the `card` event (SPEC §4); taps carry it back. */
  cardId: string;
  /** OpenUI Lang, complete or still streaming. */
  openui: string;
  streaming?: boolean;
  onTap: (tap: Tap) => void;
};

/** Renders one card event from OpenUI Lang and reports its button taps as contract taps. */
export function Card({ cardId, openui, streaming = false, onTap }: Props) {
  return (
    <Renderer
      response={openui}
      library={library}
      isStreaming={streaming}
      onAction={(event) => {
        const tap = toTap(cardId, event);
        if (tap) onTap(tap);
      }}
    />
  );
}
