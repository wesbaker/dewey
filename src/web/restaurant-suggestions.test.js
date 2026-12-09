import { expect, it } from "vitest";
import { matchingRestaurants } from "../../web/meetings.js";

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
