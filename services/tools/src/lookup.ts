// Business lookup on Google Maps through SerpApi. It also remembers which number each place listed:
// scout dials only those (SPEC §6: business lines only).
import type { Business, LookupRequest, LookupResponse } from "@line/tools-api";
import { runTool } from "./monid.ts";

type Place = {
  title?: string;
  address?: string;
  phone?: string;
  rating?: number;
  reviews?: number;
  website?: string;
  type?: string;
  place_id?: string;
};

type Listed = Business & { placeId: string; phone: string };

/**
 * Places our lookups returned with a dialable number, newest last.
 * ponytail: process memory, newest 1000; after a restart the user looks the businesses up again.
 */
const listed = new Map<string, Listed>();
const maxListed = 1000;

/** The business a lookup listed under this place id, with the number Google Maps gave for it. */
export const listedBusiness = (placeId: string): Listed | undefined => listed.get(placeId);

export async function lookup({ query, near }: LookupRequest): Promise<LookupResponse> {
  const run = await runTool({
    provider: "serpapi",
    endpoint: "/google/maps",
    source: "Google Maps (SerpApi)",
    maxCost: 0.02,
    input: { queryParams: { type: "search", q: near ? `${query} near ${near}` : query } },
  });
  const output = run.output as { local_results?: Place[]; place_results?: Place } | null;
  const places = output?.local_results ?? (output?.place_results ? [output.place_results] : []);
  const businesses = places.filter((p) => p.title).slice(0, 10).map(toBusiness);
  for (const b of businesses) {
    if (!b.placeId || !b.phone) continue;
    listed.delete(b.placeId); // re-insert: newest last
    listed.set(b.placeId, b as Listed);
    if (listed.size > maxListed) listed.delete(listed.keys().next().value!);
  }
  return { businesses, receipt: run.receipt };
}

const toBusiness = (place: Place): Business => ({
  name: place.title!,
  address: place.address,
  phone: e164(place.phone),
  rating: place.rating,
  reviews: place.reviews,
  website: place.website,
  category: place.type,
  placeId: place.place_id,
});

/** "(512) 555-0100" → "+15125550100"; numbers outside the US and Canada are dropped (AgentLine can't dial them). */
function e164(phone: string | undefined): string | undefined {
  const digits = phone?.replace(/\D/g, "") ?? "";
  if (digits.length === 10) return `+1${digits}`;
  if (digits.length === 11 && digits.startsWith("1")) return `+${digits}`;
  return undefined;
}
