# packages/contract

The call contract (SPEC §4) as zod schemas and their types: call events between the web and the call service, the `start` event, and the card props the brain writes and the web renders. One entry, `src/index.ts`; imported as `@line/contract` by `apps/web` and `services/call` (and `services/brain`).

## Events

```
web → call
  {type:"start", mission:{goal, business, customer, target?, redLines[], facts[], phone}}   first, live call
  {type:"start", practice:{company, product, price, floor, style}}                          first, practice
  {type:"tap", cardId, action, value?}
  {type:"say", text}
  {type:"join"} | {type:"hangup"}
call → web
  {type:"state", state:"dialing|menu|hold|human|ended", at}
  {type:"menu", step, at}
  {type:"utterance", speaker:"agent|line", text, final, at}
  {type:"fact", id, text, at}
  {type:"card", id, openui, expiresAt?, at}
  {type:"summary", openui, at}
```

- `at` and `expiresAt` are epoch milliseconds (numbers). The web only uses differences, so the sample logs keep call-relative times.
- `mission.redLines` are the labels of the prohibitions the user left on ("No new contract"); a permission the user turned on ("Line may say I will cancel") goes into `mission.facts`, with the plan and the leverage from the Mission screen. `phone` is E.164.
- `speaker: "agent"` is the business side (an IVR or a person); `"line"` is Line.
- `ServerEvent` and `ClientEvent` validate at both ends: the call service checks every event before it sends it, the web drops a line that does not parse.

## Sample logs

The replay logs (server events plus the recorded taps, one JSON object per line) still live in `apps/web/src/call/samples/`: the web loads them with Vite's `?raw`, which Node cannot import, and the dependency rules allow only the package entry.

## Tests

`npm test` in this folder: the `start` variants, E.164 phones, and the existing events.
