import { cacheMissingBookCover, readSchedule } from "../data.js";
import { getGoodreadsBook, goodreadsEditionId, searchGoodreads } from "../goodreads.js";

const editions = new Set<string>();
let added = 0;
let unavailable = 0;
for (const slot of readSchedule().rotation) {
  if (!slot.bookUrl || slot.bookCoverUrl) continue;
  const editionId = goodreadsEditionId(slot.bookUrl);
  if (!editionId || editions.has(editionId)) continue;
  editions.add(editionId);

  const book = await getGoodreadsBook(slot.bookUrl);
  const title = slot.bookTitle ?? book?.title;
  let cover = book?.cover;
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
    console.log(`No cover available for ${title ?? slot.bookUrl}`);
  } else if (cacheMissingBookCover(editionId, cover)) {
    added++;
    console.log(`Added cover for ${title ?? slot.bookUrl}`);
  }
}

console.log(`Added ${added} cover URLs. ${unavailable} unavailable.`);
