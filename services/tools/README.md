# services/tools

Process 2: the tools HTTP API from `packages/tools-api`, served over [Monid](https://monid.ai). Node's own `node:http`, no framework.

```sh
npm start            # http://127.0.0.1:5302/api/tools (TOOLS_PORT to change); reads MONID_API_KEY from the repo root .env
npm test             # vitest, against doc-derived fixtures; no network
npm run probe        # records real Monid responses, see "Probe" below (costs money)
```

The key is read from `MONID_API_KEY` and goes only into the `Authorization` header: it is never logged and never put in a response or an error message (errors are scrubbed of it as a last line of defence).

## Routes

| Route | Monid tool | Listed price |
| --- | --- | --- |
| `POST /api/tools/lookup` | `serpapi /google/maps` | $0.015 |
| `POST /api/tools/mission` | `exa /search`, `scrapecreators /reddit/search`, `vaquill /us/statutes/search` in parallel | $0.007 + $0.00188 + $0.04 |
| `POST /api/tools/scout`, `GET /api/tools/scout?calls=<id>,<id>` | `agentline /place-calls` per target (≤ 5), then `GET /v1/runs/{id}` | $0.10 first minute, then $0.10/min per call |
| `POST /api/tools/scout/stop` | `GET /v1/runs/{id}`, then `POST /v1/runs/{id}/stop` (key scope `runs:update`) | free; a stopped call is mostly not charged |
| `POST /api/tools/sms`, `GET /api/tools/sms?with=<phone>` | `agentline /send-messages`, `agentline /list-messages` | $0.02 per text, listing free |
| `POST /api/tools/letter/preview`, `/letter/send` | `lob /letters/preview`, `lob /letters/send` | free, from $0.834 |
| `POST /api/tools/email/preview`, `/email/send` | `agentmail /list-inboxes`, `agentmail /send-messages` | free, $0.001 per recipient |

### Scout: who it calls, and only once

- **Business lines only (SPEC §6).** `POST /scout` takes place ids, not phone numbers. The service dials the number that its own Google Maps lookup listed for that place, and refuses a place it has not listed (or listed without a US number) with `bad_request`. A number a business publishes on its Maps listing is a business line; a number typed into the request could be anyone's. The listed places live in process memory (newest 1000), so after a restart the web looks the businesses up again.
- **No double calls.** Monid documents an `idempotency-key` header on `POST /v1/run` (the repeat gets the first request's run and no new charge; keys last 7 days per workspace). `POST /scout` requires a `requestId` (a UUID, new per attempt, the same when repeating it), and each call goes out with the key `scout:<requestId>:<placeId>`. A repeat while the first is still starting gets Monid's 409 `IDEMPOTENCY_KEY_IN_USE`, returned as `rate_limited` with `retryAfterSec: 1`; the same id with a different request is Monid's 422 `IDEMPOTENCY_KEY_REUSED`, returned as `bad_request`. The billed sends work the same way: `POST /sms`, `/letter/send` and `/email/send` require a `requestId` and send the keys `sms:<requestId>`, `letter:<requestId>` and `email:<requestId>`, so a send repeated after no answer texts, mails or emails once. The web keeps a request id only while the same send is retried after no answer (or a `rate_limited` answer); after any other answer the next send gets a new one. Lookup and mission send no key.
- **Short calls.** The scout brief tells the AgentLine persona to keep each call under 3 minutes and to end it without an answer after that. AgentLine has no documented call-length limit, so this is an instruction, not a hard stop; `POST /scout/stop` hangs a call up. It stops only AgentLine calls (it reads the run first), so it can never cancel a letter.

The AgentLine number and the AgentMail inbox are the first ones the free `/list-numbers` and `/list-inboxes` return; provisioning them is a manual step in Monid ($2/month for a number, $1/month for an inbox). Every run sends a `maxCost` cap (0 for free tools), so a price change fails with `over_budget` instead of charging more. Errors come back as `{ error: { code, message, retryAfterSec? } }` with the codes in `packages/tools-api`.

## Monid: what the public docs say

Sources: the [OpenAPI contract](https://monid.ai/openapi.json), [API quickstart](https://monid.ai/docs/guide/quickstart-api), [How it works](https://monid.ai/docs/guide/how-it-works), the [tools catalog](https://monid.ai/tools.md), the public catalog cards (`GET https://api.monid.ai/public/v1/providers/{provider}/endpoints/{endpoint}`, no key) and the [Reddit page](https://monid.ai/tools/reddit.md).

- **Auth.** `Authorization: Bearer <key>` on every `/v1/*` route; keys are created at [app.monid.ai/access/api-keys](https://app.monid.ai/access/api-keys). A key carries scopes (`runs:create`, `runs:get`, …); a missing scope is a 403.
- **Discover → inspect → run.** `POST /v1/discover/endpoints` (search by meaning) and `POST /v1/inspect` (input schema, price, notes) are free. `POST /v1/run` with `{ provider, endpoint, input: { body?, queryParams?, pathParams? }, maxCost? }` is the only billed step. The catalog is also browsable without a key at `/public/v1/endpoints`.
- **Sync and async runs.** A synchronous run answers with the whole run `{ runId, status, output, providerResponse: { httpStatus, error }, billing, … }`. Long endpoints answer 202 and are polled with `GET /v1/runs/{runId}`; `POST /v1/runs/{runId}/stop` stops one (hangs up a call, cancels a letter in Lob's 4-hour window; a stopped run is not charged). Statuses: `READY`, `RUNNING`, `STOPPING`, `COMPLETED`, `FAILED`, `BLOCKED`, `STOPPED`, `TIMED_OUT`.
- **Cost.** A finished `POST /v1/run` carries `billing.reportedCost { value (integer), unit: MICRO_DOLLAR | CENT | DOLLAR, currency: USD }`; `GET /v1/runs/{id}` carries `cost { value, currency }` and the listed `price`. Monid's own guide warns that renewal prices are in micro-dollars (1000000 = $1.00). `maxCost` caps the estimate (400 `MAX_COST_EXCEEDED`, nothing charged); metered tools can end above it. While a run is in flight its estimate is held against the balance.
- **Errors.** Monid errors are `{ code, message, errorCode }`: 401 bad key, 402 wallet too low, 403 scope, 404 unknown endpoint, 408 run timed out (not charged), 409 idempotency key in use, 410 endpoint retired, 429 rate limited with `Retry-After` (nothing ran). A provider error is a `COMPLETED` run whose `providerResponse.httpStatus` is the provider's status, returned with the same HTTP status (a provider 402 comes back as 502, not charged). A workspace budget or run cap gives 200 with `status: "BLOCKED"` and a user-readable `reason`.
- **Retries.** An `idempotency-key` header makes a repeated `POST /v1/run` return the same run instead of charging again (keys last 7 days). The service retries only a Monid 429 with a `Retry-After` of 5 s or less, once.
- **Providers we use.** AgentLine ([catalog](https://monid.ai/tools/agentline.md), [vendor docs](https://docs.agentline.cloud/guides/calls)): a number's AI persona places the call, the run stays `RUNNING` while the call is live and completes with the call record and transcript (turns with `role` human/agent, `text`, `timestamp`). No live call control through Monid: AgentLine's own `/v1/calls/{id}/listen` and relay are not exposed (SPEC §9). Lob ([catalog](https://monid.ai/tools/lob.md)): preview is free and returns a PDF proof with page and sheet counts; send stays `RUNNING` for the 4-hour cancellation window. AgentMail ([catalog](https://monid.ai/tools/agentmail.md)): sending bills per recipient. Vaquill ([catalog](https://monid.ai/tools/vaquill.md), [search reference](https://www.vaquill.ai/docs/api-reference/us-statutes/search-us-statutes-constitutions-court-rules-and-executive-actions)): US federal and state law, results with `citation`, `excerpt`, `sourceUrl`. Reddit through ScrapeCreators (`queryParams`, as GET endpoints take them). Web search through Exa ([reference](https://exa.ai/docs/reference/search)). Places through SerpApi Google Maps ([reference](https://serpapi.com/google-maps-api)).

### Documented vs guessed

Documented: the run envelope, statuses, error codes, cost fields, async 202 + polling, the Reddit search input (`queryParams` `query`, `filter`, `sort`) and output (`posts[]` with `title`, `selftext`, `subreddit`, `permalink`, `created_utc`), the Exa, SerpApi and Vaquill field names (their vendor references), and which fields each AgentLine, Lob and AgentMail output carries (catalog card summaries).

Documented by the live probe 2026-12-17 (Monid's own input schemas, `inspect/*.json`):
- AgentLine `/place-calls` body `{ fromNumberId, to, instructions?, greeting?, voiceId? }` (`fromNumberId` and `to` required); `/send-messages` body `{ fromNumberId, to, body }` (`to` is a US or Canadian E.164 number); `/list-messages` takes `numberId` (required), `limit` and optional `conversationId` in the body, not the query. `fromNumberId` and `numberId` are the number's `externalId`.
- `/list-numbers` answers a bare array of numbers (`externalId`, `phoneNumber`, …); AgentMail `/list-inboxes` answers `{ count, inboxes: [...] }` with the address as `inboxId`. `listOf` takes a bare array or the first array in an object.
- AgentMail `/send-messages` body `{ inboxId, to[], subject, text }`.
- Lob `/letters/preview` and `/letters/send` require `to`, `from`, `file`, `color`, `mail_type` (we send `usps_first_class`). Addresses use Lob's names (`name` or `company`, `address_line1`…`address_zip`). `file` is an HTML string of at most 10,000 characters (refused with `bad_request` before Monid). Page 1's address window must stay blank, or `address_placement: "insert_blank_page"` adds a blank first page (charged as a page); the web leaves a 3.5 in top margin.
- Vaquill `state` is a lowercase jurisdiction (`"tx"`, `"federal"`), alone or in a list; `limit` 1–50. Reddit (ScrapeCreators) `queryParams` `query`, `filter`, `sort`, `timeframe` (`"month"` is one of its values).

Guessed, to be confirmed by the probe's recorded outputs:
- The `/list-messages` output wrapper, AgentLine message fields in snake_case (`from_number`, `to_number`, `created_at`, `direction: inbound|outbound`), the Lob proof URL as `url`, and `cost.value` in `GET /v1/runs/{id}` being dollars.
- Live call progress: Monid shows only the run status, so a scout tile is `dialing` / `live` / `done` / `failed`; hold and answered states are not visible. A stopped call is `failed` with outcome `stopped` (Monid may instead end it `COMPLETED` with the minutes it ran).

The test fixtures in `test/fixtures/doc-derived/` follow these docs and guesses (each names its sources in `_docDerived`). Replace them with the probe's recordings.

## Probe

`scripts/probe.ts` saves real Monid responses to `test/fixtures/live/` and prints only HTTP statuses and shapes (keys and types), never the key or values. Run it from this folder once `MONID_API_KEY` is in the root `.env`:

```sh
npm run probe
```

That inspects every endpoint the service uses (free, saved to `live/inspect/`), runs each read-only tool once (Google Maps, Exa, Reddit, Vaquill: about $0.07; list numbers, list inboxes, list messages and a Lob letter preview are free) and reads one run back with `GET /v1/runs/{id}`.

Calls and texts cost money and reach a real phone, so they are off unless asked for, and only to your own number:

```sh
npm run probe -- --with-calls --to +1XXXXXXXXXX --email you@example.com
```

That adds one SMS ($0.02), one AgentLine call followed until it ends (from $0.10) and one AgentMail email ($0.001, only with `--email`). It never sends a Lob letter. Both modes need an AgentLine number and an AgentMail inbox in the workspace for the steps that use them; without them those steps are skipped or fail and the response is saved anyway.
