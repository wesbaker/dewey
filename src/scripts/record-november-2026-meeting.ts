import { pathToFileURL } from "node:url";
import { readSchedule } from "../data.js";
import { getMeeting, saveMeeting } from "../meetings/store.js";

const november = { year: 2026, month: 11 };

export function recordNovember2026Meeting(now = new Date()) {
  const schedule = readSchedule();
  const slot = schedule.rotation.find(row => row.year === november.year && row.month === november.month);
  const picker = schedule.members.find(member => member.discordId === slot?.memberId);
  if (picker?.name !== "Alan") return "assignment-mismatch";
  if (getMeeting(november)) return "existing-meeting";

  const location = new URL("https://www.google.com/maps/search/");
  location.search = new URLSearchParams({ api: "1", query: "Harry's Alehouse, Fredericksburg, Virginia" }).toString();
  saveMeeting(november, { id: picker.discordId, admin: true }, 0, "backfill", {
    restaurants: [{ name: "Harry's Alehouse", mapUrl: location.href }],
    times: [{ local: "2026-12-03T18:00" }],
    zone: "America/New_York",
  }, now);
  return "added";
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = recordNovember2026Meeting();
  if (result === "added") console.log("Recorded the December 3 meeting under Alan's November 2026 pick.");
  else if (result === "existing-meeting") console.log("November 2026 already has a meeting.");
  else {
    console.error("The November 2026 assignment did not match Alan. The meeting was skipped.");
    process.exitCode = 1;
  }
}
