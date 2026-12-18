// Business lookup on Google Maps through SerpApi.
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
  return { businesses: places.filter((p) => p.title).slice(0, 10).map(toBusiness), receipt: run.receipt };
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
