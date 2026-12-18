// Mission leverage: competitor offers (Exa web search), recent customer reports (Reddit via ScrapeCreators),
// applicable rules with a quote (Vaquill). The three run in parallel and fail independently.
import type { MissionRequest, MissionResponse, Offer, Receipt, Report, Rule } from "@line/tools-api";
import { runTool, toApiError } from "./monid.ts";

export async function mission(request: MissionRequest): Promise<MissionResponse> {
  const [offers, reports, rules] = await Promise.all([
    section(competitorOffers(request)),
    section(customerReports(request)),
    section(applicableRules(request)),
  ]);
  return { offers, reports, rules };
}

async function section<T>(work: Promise<{ items: T[]; receipt: Receipt }>) {
  try {
    return { ok: true as const, ...(await work) };
  } catch (error) {
    return { ok: false as const, error: toApiError(error) };
  }
}

type ExaResult = { title?: string; url?: string; publishedDate?: string; highlights?: string[]; text?: string };

async function competitorOffers({ business, address, goal }: MissionRequest) {
  const run = await runTool({
    provider: "exa",
    endpoint: "/search",
    source: "Web search (Exa)",
    maxCost: 0.01,
    input: {
      body: {
        query: `Plans, prices and promotions from competitors of ${business} available at ${address}, for someone who wants to: ${goal}`,
        type: "auto",
        numResults: 5,
        contents: { highlights: true },
      },
    },
  });
  const results = (run.output as { results?: ExaResult[] } | null)?.results ?? [];
  const items: Offer[] = results
    .filter((r) => r.url)
    .map((r) => ({
      title: r.title ?? r.url!,
      url: r.url!,
      snippet: (r.highlights?.join(" ") || r.text || "").slice(0, 600),
      publishedAt: r.publishedDate,
    }));
  return { items, receipt: run.receipt };
}

type RedditPost = {
  title?: string;
  selftext?: string;
  subreddit?: string;
  permalink?: string;
  url?: string;
  score?: number;
  created_utc?: number;
};

async function customerReports({ business }: MissionRequest) {
  const run = await runTool({
    provider: "scrapecreators",
    endpoint: "/reddit/search",
    source: "Reddit (ScrapeCreators)",
    maxCost: 0.005,
    input: { queryParams: { query: business, filter: "posts", sort: "relevance", timeframe: "month" } },
  });
  const posts = (run.output as { posts?: RedditPost[] } | null)?.posts ?? [];
  const items: Report[] = posts
    .filter((p) => p.title && (p.permalink || p.url))
    .slice(0, 8)
    .map((p) => ({
      title: p.title!,
      url: p.permalink ? `https://www.reddit.com${p.permalink}` : p.url!,
      subreddit: p.subreddit ?? "",
      text: (p.selftext ?? "").slice(0, 600),
      postedAt: typeof p.created_utc === "number" ? new Date(p.created_utc * 1000).toISOString() : undefined,
      score: p.score,
    }));
  return { items, receipt: run.receipt };
}

type Statute = { citation?: string; title?: string; excerpt?: string; snippet?: string; sourceUrl?: string; externalUrl?: string };

async function applicableRules({ address, goal, state }: MissionRequest) {
  const jurisdiction = state ?? address.match(/\b([A-Z]{2})\s*(\d{5}(-\d{4})?)?\s*$/)?.[1];
  const run = await runTool({
    provider: "vaquill",
    endpoint: "/us/statutes/search",
    source: "US law (Vaquill)",
    maxCost: 0.05,
    input: {
      body: { query: goal, limit: 3, excludeRepealed: true, ...(jurisdiction && { state: [jurisdiction.toLowerCase(), "federal"] }) },
    },
  });
  const results = (run.output as { results?: Statute[] } | null)?.results ?? [];
  const items: Rule[] = results
    .filter((r) => r.citation && (r.excerpt || r.snippet))
    .map((r) => ({
      citation: r.citation!,
      title: r.title ?? "",
      quote: (r.excerpt || r.snippet)!.slice(0, 600),
      url: r.sourceUrl ?? r.externalUrl,
    }));
  return { items, receipt: run.receipt };
}
