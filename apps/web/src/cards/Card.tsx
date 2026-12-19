import { createLibrary, createParser, Renderer } from "@openuidev/react-lang";
import type { z } from "zod";
import { Choice } from "./Choice";
import type { Tap } from "@line/contract";
import { DeadEnd } from "./DeadEnd";
import { FactList } from "./FactList";
import { InfoRequest } from "./InfoRequest";
import { Offer } from "./Offer";
import { Receipt } from "./Receipt";
import { Summary } from "./Summary";
import { PickedContext, toTap, type Picked } from "./tap";
import "./cards.css";

/** Every card the brain can write, and the call summary. Any of them can be the program's `root`. */
export const library = createLibrary({
  components: [Offer, InfoRequest, Choice, DeadEnd, FactList, Receipt, Summary],
});

let parser: ReturnType<typeof createParser> | undefined;
/**
 * The props of a finished card program whose root is the `component` card and matches its `schema`, else
 * undefined. For screens that act on a card's figures (a summary's prices), not only show them.
 */
export function propsOf<T>(openui: string, component: string, schema: z.ZodType<T>): T | undefined {
  const root = (parser ??= createParser(library.toJSONSchema())).parse(openui).root;
  if (root?.typeName !== component) return undefined;
  // An argument the model skipped arrives as null; the schemas say optional.
  const result = schema.safeParse(Object.fromEntries(Object.entries(root.props).filter(([, v]) => v != null)));
  return result.success ? result.data : undefined;
}

type Props = {
  /** `id` of the `card` event (SPEC §4), or "summary"; taps carry it back. */
  cardId: string;
  /** OpenUI Lang, complete or still streaming. */
  openui: string;
  streaming?: boolean;
  /** The tap the user made on this card, to keep its button marked. */
  picked?: Picked;
  onTap: (tap: Tap) => void;
};

/** Renders one card event from OpenUI Lang and reports its button taps as contract taps. */
export function Card({ cardId, openui, streaming = false, picked, onTap }: Props) {
  return (
    <PickedContext.Provider value={picked}>
      <Renderer
        response={openui}
        library={library}
        isStreaming={streaming}
        onAction={(event) => {
          const tap = toTap(cardId, event);
          if (tap) onTap(tap);
        }}
      />
    </PickedContext.Provider>
  );
}
