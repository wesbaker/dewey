import { expect, it } from "vitest";
import { matchingRestaurants, suggestedDate } from "../../web/meetings.js";

it("narrows restaurant suggestions to the typed words and ranks names beginning with the query first", () => {
  const places = [
    { name: "The Corner Alehouse" }, { name: "Harry’s Alehouse" },
    { name: "Alehouse Kitchen" }, { name: "Diner One" },
  ];
  expect(matchingRestaurants(places, "")).toEqual([]);
  expect(matchingRestaurants(places, "ale").map(place => place.name))
    .toEqual(["Alehouse Kitchen", "The Corner Alehouse", "Harry’s Alehouse"]);
  expect(matchingRestaurants(places, "  Harry's   Ale  ")).toEqual([places[1]]);
  expect(matchingRestaurants(places, "jazz")).toEqual([]);
});

it("suggests an unused date in the most recently added option's month", () => {
  expect(suggestedDate([])).toBe("");
  expect(suggestedDate([{ day: "2027-01-15" }])).toBe("2027-01-16");
  expect(suggestedDate([{ day: "2027-02-01" }, { day: "2027-02-28" }])).toBe("2027-02-02");
});
