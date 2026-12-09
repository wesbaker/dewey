import { DEFAULT_ZONE, monthKey, type Month } from "../meetings/planning.js";

const coverBase = "https://m.media-amazon.com/images/S/compressed.photo.goodreads.com/books/";

export const previewBooks = {
  upcoming: {
    editionId: "208944365",
    title: "A Psalm for the Wild-Built",
    url: "https://www.goodreads.com/book/show/208944365-a-psalm-for-the-wild-built",
    cover: coverBase + "1708515061i/208944365.jpg",
  },
  historical: {
    editionId: "244947506",
    title: "The Thrice-Bound Fool",
    url: "https://www.goodreads.com/book/show/244947506-the-thrice-bound-fool",
    cover: coverBase + "1789580257i/244947506.jpg",
  },
};

export function upcomingMeetingPlan(month: Month) {
  return {
    restaurants: [{ name: "Sample Bistro", address: "100 Sample Street, Fredericksburg, VA" }],
    dates: [{ day: monthKey(month) + "-18" }],
    time: "18:00",
    zone: DEFAULT_ZONE,
  };
}
