import { directions, monthKey } from "./planning.js";
import type { Meeting } from "./store.js";

export type CalendarEntry = { meeting: Meeting; picker?: string; bookTitle?: string; bookAuthor?: string };
export type CalendarSource = { baseUrl: URL; guildId?: string; meetingChannelId?: string };

function escapeText(value: string): string {
  return value.replaceAll("\\", "\\\\").replaceAll("\r\n", "\n").replaceAll("\r", "\n")
    .replaceAll("\n", "\\n").replaceAll(",", "\\,").replaceAll(";", "\\;");
}

function stamp(value: string | number): string {
  return new Date(value).toISOString().replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function fold(line: string): string {
  let out = "";
  let bytes = 0;
  for (const character of line) {
    const size = Buffer.byteLength(character);
    if (bytes + size > 75) {
      out += "\r\n ";
      bytes = 1;
    }
    bytes += size;
    out += character;
  }
  return out;
}

export function calendar(entries: CalendarEntry[], source: CalendarSource): string {
  const lines = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Dewey//Book Club//EN", "CALSCALE:GREGORIAN", "X-WR-CALNAME:Dewey Book Club"];
  for (const { meeting, picker, bookTitle, bookAuthor } of entries) {
    const details = meeting.confirmed;
    if (!details) continue;
    const month = monthKey(meeting);
    const page = new URL("/meetings/" + month, source.baseUrl).href;
    const announcement = meeting.announcementId && source.guildId && source.meetingChannelId
      ? "https://discord.com/channels/" + [source.guildId, source.meetingChannelId, meeting.announcementId].join("/")
      : undefined;
    const title = bookTitle ? "Book Club · " + bookTitle : "Book Club · " + month;
    const description = [bookAuthor && "Author: " + bookAuthor, picker && "Picker: " + picker,
      details.notes, directions(details.restaurant).preferred, page, announcement].filter(Boolean).join("\n");
    lines.push("BEGIN:VEVENT", "UID:dewey-" + month + "@" + source.baseUrl.hostname,
      "SEQUENCE:" + meeting.calendarRevision, "DTSTAMP:" + stamp(meeting.updatedAt ?? details.start),
      "DTSTART:" + stamp(details.start), "DTEND:" + stamp(Date.parse(details.start) + details.duration * 60_000),
      "SUMMARY:" + escapeText(title), "DESCRIPTION:" + escapeText(description),
      "LOCATION:" + escapeText([details.restaurant.name, details.restaurant.address].filter(Boolean).join(", ")),
      "URL:" + page, "STATUS:" + (meeting.cancelled ? "CANCELLED" : "CONFIRMED"), "END:VEVENT");
  }
  return [...lines, "END:VCALENDAR"].map(fold).join("\r\n") + "\r\n";
}
