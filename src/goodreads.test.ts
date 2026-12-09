import { afterEach, describe, expect, it, vi } from "vitest";
import {
  getGoodreadsBook,
  goodreadsEditionId,
  goodreadsBookUrl,
  parseGoodreadsBookPage,
  parseGoodreadsSuggestions,
} from "./goodreads.js";

const url = "https://www.goodreads.com/book/show/123-a-book";

afterEach(() => vi.unstubAllGlobals());

describe("Goodreads books", () => {
  it("normalizes edition URLs and drops tracking parameters", () => {
    expect(goodreadsBookUrl("http://goodreads.com/book/show/123-a-book/?ref=1#review")).toBe(url);
    expect(goodreadsEditionId("http://goodreads.com/book/show/123.A_Book/?ref=1")).toBe("123");
    expect(goodreadsEditionId("https://www.goodreads.com/book/show/123")).toBe("123");
  });

  it.each([
    "https://goodreads.com.evil.test/book/show/123",
    "https://www.goodreads.com@evil.test/book/show/123",
    "https://www.goodreads.com:444/book/show/123",
    "https://www.goodreads.com/search?q=123",
    "file:///book/show/123",
  ])("rejects %s", (input) => expect(goodreadsBookUrl(input)).toBeUndefined());

  it("extracts the displayed title and cover from an edition page", () => {
    const cover = "https://m.media-amazon.com/book.jpg?a=1&b=2";
    expect(parseGoodreadsBookPage(
      '<title>A Book &#x26; Another by J. Doe | Goodreads</title>' +
      '<meta content="https://m.media-amazon.com/book.jpg?a=1&amp;b=2" property="og:image">',
      url,
    )).toEqual({ url, title: "A Book & Another by J. Doe", cover });
    expect(parseGoodreadsBookPage(
      '<title>A Book | Goodreads</title><meta property="og:image" content="https://i.gr-assets.com/nophoto/book/123.png">',
      url,
    )?.cover).toBeUndefined();
  });

  it("keeps valid book suggestions and rejects off-site links", () => {
    const cover = "https://i.gr-assets.com/cover.jpg";
    expect(parseGoodreadsSuggestions([
      { bookUrl: "/book/show/123-a-book?ref=1", title: "A Book (Series 1)", bookTitleBare: "A Book", author: { name: "J. Doe" }, imageUrl: cover },
      { bookUrl: "https://evil.test/book/show/123", title: "Fake" },
      null,
    ])).toEqual([{ url, title: "A Book", author: "J. Doe", cover }]);
  });

  it("follows an edition redirect within Goodreads but never off site", async () => {
    const fetch = vi.fn()
      .mockResolvedValueOnce(new Response(null, { status: 301, headers: { location: "/book/show/123-a-book" } }))
      .mockResolvedValueOnce(new Response(null, { status: 302, headers: { location: "https://evil.test/" } }));
    vi.stubGlobal("fetch", fetch);
    expect(await getGoodreadsBook("https://goodreads.com/book/show/123")).toBeUndefined();
    expect(fetch.mock.calls.map(([address]) => address)).toEqual([
      "https://www.goodreads.com/book/show/123",
      url,
      "https://r.jina.ai/http://www.goodreads.com/book/show/123",
    ]);
  });

  it.each([202, "network failure"])("uses the reader fallback after %s", async (failure) => {
    const fetch = vi.fn();
    if (typeof failure === "number") {
      fetch.mockResolvedValueOnce(new Response("", { status: failure }));
    } else {
      fetch.mockRejectedValueOnce(new Error(failure));
    }
    fetch.mockResolvedValueOnce(new Response("Title: A Book by J. Doe"));
    vi.stubGlobal("fetch", fetch);
    expect(await getGoodreadsBook(url)).toEqual({ url, title: "A Book by J. Doe" });
    expect(fetch.mock.calls.map(([address]) => address)).toEqual([
      url, "https://r.jina.ai/http://www.goodreads.com/book/show/123-a-book",
    ]);
  });
});

it("recognizes a separately supplied author while keeping the legacy display title", () => {
  expect(parseGoodreadsBookPage(
    '<title>A Book by J. Doe | Goodreads</title>' +
    '<script type="application/ld+json">{"@type":"Book","author":[{"name":"J. Doe"}]}</script>',
    url,
  )).toMatchObject({ title: "A Book by J. Doe", author: "J. Doe" });
});
