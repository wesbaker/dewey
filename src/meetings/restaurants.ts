import { withDataStoreTransaction } from "../data.js";
import { field, MeetingError } from "./planning.js";

type Candidate = { id: string; name: string; address?: string; attributions: { label: string; url?: string }[] };
export type PlacesConfig = { apiKey: string; area: string; dailyLimit?: number };
type Place = { id?: string; displayName?: { text?: string }; formattedAddress?: string;
  attributions?: { provider?: string; providerUri?: string }[] };

export async function searchRestaurants(
  raw: string, config: PlacesConfig, now = new Date(), fetcher = fetch,
): Promise<{ candidates: Candidate[]; strong?: Candidate }> {
  const query = field(raw, 100);
  if (query.length < 3) throw new MeetingError("Enter at least three letters of the restaurant name.");
  const day = now.toISOString().slice(0, 10);
  const limit = config.dailyLimit ?? 100;
  const allowed = withDataStoreTransaction(db => db.prepare(`
    INSERT INTO restaurant_lookup_usage (day, requests) VALUES (?, 1)
    ON CONFLICT(day) DO UPDATE SET requests = requests + 1 WHERE requests < ?
    RETURNING requests
  `).get(day, limit));
  if (!allowed) throw new MeetingError("Restaurant search reached today's limit. You can enter the location manually.", 429);
  let data: { places?: Place[] };
  try {
    const response = await fetcher("https://places.googleapis.com/v1/places:searchText", {
      method: "POST", redirect: "error", signal: AbortSignal.timeout(6000),
      headers: {
        "Content-Type": "application/json",
        "X-Goog-Api-Key": config.apiKey,
        "X-Goog-FieldMask": "places.id,places.displayName,places.formattedAddress,places.attributions",
      },
      body: JSON.stringify({ textQuery: query + " near " + config.area, includedType: "restaurant", pageSize: 5 }),
    });
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error("Places request failed.");
    }
    data = await response.json() as { places?: Place[] };
  } catch {
    throw new MeetingError("Restaurant search is unavailable. You can enter the location manually.", 502);
  }
  const candidates = (data.places ?? []).flatMap(place => {
    if (!place.id || !place.displayName?.text) return [];
    return [{
      id: place.id, name: place.displayName.text, address: place.formattedAddress,
      attributions: (place.attributions ?? []).flatMap(attribution =>
        attribution.provider ? [{ label: attribution.provider,
          ...(attribution.providerUri?.startsWith("https://") && { url: attribution.providerUri }) }] : []),
    }];
  });
  const normalize = (name: string) => name.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, "");
  const exact = candidates.filter(candidate => normalize(candidate.name) === normalize(query));
  return { candidates, strong: exact.length === 1 ? exact[0] : undefined };
}
