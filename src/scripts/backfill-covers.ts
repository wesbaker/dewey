import { cacheMissingBookCover, readSchedule } from "../data.js";
import { getGoodreadsBook, goodreadsEditionId, searchGoodreads } from "../goodreads.js";

// The cover URLs published on these exact edition pages. Keep them available
// for the historical import when the Pi cannot retrieve Goodreads metadata.
const verifiedHistoricalCovers = new Map([
  ["18936229", "1385330016i/18936229.jpg"],
  ["26342025", "1444658392i/26342025.jpg"],
  ["35568170", "1513680746i/35568170.jpg"],
  ["201953605", "1699630911i/201953605.jpg"],
  ["208944365", "1708515061i/208944365.jpg"],
  ["221139964", "1745302474i/221139964.jpg"],
  ["223736287", "1749647448i/223736287.jpg"],
  ["244947506", "1789580257i/244947506.jpg"],
]);

const editions = new Set<string>();
let added = 0;
let unavailable = 0;
for (const slot of readSchedule().rotation) {
  if (!slot.bookUrl || slot.bookCoverUrl) continue;
  const editionId = goodreadsEditionId(slot.bookUrl);
  if (!editionId || editions.has(editionId)) continue;
  editions.add(editionId);

  const verifiedCover = verifiedHistoricalCovers.get(editionId);
  const book = verifiedCover ? undefined : await getGoodreadsBook(slot.bookUrl);
  const title = slot.bookTitle ?? book?.title;
  let cover = verifiedCover
    ? `https://m.media-amazon.com/images/S/compressed.photo.goodreads.com/books/${verifiedCover}`
    : book?.cover;
  if (!cover && title && title.length >= 2 && title.length <= 150) {
    try {
      const suggestions = await searchGoodreads(title);
      cover = suggestions.find((entry) => goodreadsEditionId(entry.url) === editionId)?.cover;
    } catch {
      // An unavailable search leaves the entry eligible for a later run.
    }
  }
  if (!cover) {
    unavailable++;
    console.log(`Could not look up cover for ${title ?? slot.bookUrl}`);
  } else if (cacheMissingBookCover(editionId, cover)) {
    added++;
    console.log(`Added cover for ${title ?? slot.bookUrl}`);
  }
}

console.log(`Added ${added} cover URLs. ${unavailable} lookups unresolved.`);
