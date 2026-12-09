const GOODREADS = "https://www.goodreads.com";

export interface GoodreadsBook {
  url: string;
  title: string;
  author?: string;
  cover?: string;
}

export function goodreadsBookUrl(input: string): string | undefined {
  try {
    const url = new URL(input.trim());
    if (
      !["https:", "http:"].includes(url.protocol) ||
      !["www.goodreads.com", "goodreads.com"].includes(url.hostname) ||
      url.username || url.password || url.port ||
      !/^\/book\/show\/\d+(?:[.-][^/]+)?\/?$/.test(url.pathname)
    ) return;
    return new URL(url.pathname.replace(/\/$/, ""), GOODREADS).href;
  } catch {
    return;
  }
}

export function goodreadsEditionId(input: string): string | undefined {
  return goodreadsBookUrl(input)?.match(/\/book\/show\/(\d+)/)?.[1];
}

function decodeHtml(value: string): string {
  const entities: Record<string, string> = {
    amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " ",
  };
  return value.replace(/&(#x[\da-f]+|#\d+|[a-z]+);/gi, (match, entity: string) => {
    if (!entity.startsWith("#")) {
      return Object.hasOwn(entities, entity) ? entities[entity] : match;
    }
    const hex = entity[1]?.toLowerCase() === "x";
    const code = Number.parseInt(entity.slice(hex ? 2 : 1), hex ? 16 : 10);
    return code <= 0x10ffff ? String.fromCodePoint(code) : match;
  }).trim();
}

function coverUrl(value: unknown): string | undefined {
  if (typeof value !== "string") return;
  try {
    const url = new URL(value);
    if (
      url.protocol === "https:" && !url.username && !url.password && !url.port &&
      !/\/nophoto\//i.test(url.pathname) &&
      (url.hostname === "m.media-amazon.com" || url.hostname.endsWith(".goodreads.com") || url.hostname.endsWith(".gr-assets.com"))
    ) return url.href;
  } catch {
    return;
  }
}

function structuredAuthor(html: string): string | undefined {
  for (const match of html.matchAll(/<script\s+[^>]*type=["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi)) {
    try {
      const payload = JSON.parse(match[1]);
      const entries = Array.isArray(payload) ? payload : payload?.["@graph"] ?? [payload];
      if (!Array.isArray(entries)) continue;
      for (const entry of entries) {
        if (entry?.["@type"] !== "Book") continue;
        const people = Array.isArray(entry.author) ? entry.author : [entry.author];
        const names = people.flatMap((person: { name?: string } | undefined) =>
          typeof person?.name === "string" && person.name.trim() ? [person.name.trim()] : []);
        if (names.length) return names.join(", ").slice(0, 200);
      }
    } catch {
      // Other structured data or the page title can still identify the book.
    }
  }
}

export function parseGoodreadsBookPage(html: string, url: string): GoodreadsBook | undefined {
  const pageTitle = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i)?.[1];
  const title = pageTitle && decodeHtml(pageTitle).match(/^(.+?)\s*\|\s*Goodreads$/s)?.[1].trim();
  if (!title) return;
  const imageTag = html.match(/<meta\s+[^>]*(?:property|name)=["']og:image["'][^>]*>/i)?.[0];
  const image = imageTag?.match(/\bcontent=(?:"([^"]*)"|'([^']*)')/i);
  const cover = image ? coverUrl(decodeHtml(image[1] ?? image[2])) : undefined;
  const author = structuredAuthor(html);
  return { url, title, cover, ...(author && { author }) };
}

async function fetchGoodreads(url: string): Promise<Response> {
  // Goodreads can redirect a bare edition ID to a slug. Follow only validated
  // Goodreads book URLs, including when the caller supplies an external link.
  const signal = AbortSignal.timeout(10_000);
  for (let attempt = 0; attempt < 4; attempt++) {
    const response = await fetch(url, {
      headers: { "User-Agent": "Mozilla/5.0 (compatible; BookClubBot/1.0)" },
      redirect: "manual", signal,
    });
    if (![301, 302, 303, 307, 308].includes(response.status)) return response;
    await response.body?.cancel();
    const location = response.headers.get("location");
    const next = location && goodreadsBookUrl(new URL(location, url).href);
    if (!next) break;
    url = next;
  }
  throw new Error("Unexpected Goodreads redirect");
}

export async function getGoodreadsBook(input: string): Promise<GoodreadsBook | undefined> {
  const url = goodreadsBookUrl(input);
  if (!url) return;
  try {
    const response = await fetchGoodreads(url);
    if (response.ok) {
      const book = parseGoodreadsBookPage(await response.text(), url);
      if (book) return book;
    } else {
      await response.body?.cancel();
    }
  } catch {
    // Keep the existing text reader fallback when Goodreads is unavailable.
  }

  try {
    const readerUrl = `https://r.jina.ai/http://${url.slice("https://".length)}`;
    const response = await fetch(readerUrl, {
      redirect: "error",
      signal: AbortSignal.timeout(10_000),
    });
    if (!response.ok) {
      await response.body?.cancel();
      return;
    }
    const title = (await response.text()).match(/^Title:[ \t]*(.+)$/m)?.[1].trim();
    if (title) return { url, title };
  } catch {
    return;
  }
}

export function parseGoodreadsSuggestions(payload: unknown): GoodreadsBook[] {
  if (!Array.isArray(payload)) throw new Error("Unexpected Goodreads search response");
  return payload.flatMap((entry) => {
    if (!entry || typeof entry.bookUrl !== "string" || typeof entry.title !== "string") return [];
    const url = goodreadsBookUrl(entry.bookUrl.startsWith("/") ? GOODREADS + entry.bookUrl : entry.bookUrl);
    const title = decodeHtml(typeof entry.bookTitleBare === "string" ? entry.bookTitleBare : entry.title);
    if (!url || !title) return [];
    const author = typeof entry.author?.name === "string" ? decodeHtml(entry.author.name) : undefined;
    return [{ url, title, author, cover: coverUrl(entry.imageUrl) }];
  }).slice(0, 8);
}

export async function searchGoodreads(query: string): Promise<GoodreadsBook[]> {
  const url = new URL("/book/auto_complete", GOODREADS);
  url.search = new URLSearchParams({ format: "json", q: query }).toString();
  const response = await fetchGoodreads(url.href);
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error("Goodreads search is unavailable");
  }
  return parseGoodreadsSuggestions(await response.json());
}
