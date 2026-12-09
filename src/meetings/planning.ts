export class MeetingError extends Error {
  constructor(message: string, readonly status = 400) { super(message); }
}

export const DEFAULT_ZONE = "America/New_York";
export type Month = { year: number; month: number };
export type Restaurant = { name: string; address?: string; mapUrl?: string; placeId?: string };
export type Time = { local: string; start: string; fold?: "earlier" | "later" };
export type Combination = { restaurant: Restaurant; time: Time };
export type PollKind = "restaurant" | "time" | "combined";
export type Plan = {
  restaurants: Restaurant[]; times: Time[]; combinations: Combination[];
  zone: string; duration: number; notes: string; pollHours: number;
  restaurantMulti: boolean; timeMulti: boolean; combinedMulti: boolean;
};
export type PollDefinition = { kind: PollKind; options: string[]; hours: number; multi: boolean };

export function monthKey(month: Month): string {
  return String(month.year).padStart(4, "0") + "-" + String(month.month).padStart(2, "0");
}

export function parseMonth(value: string): Month | undefined {
  const match = /^(20\d\d)-(0[1-9]|1[0-2])$/.exec(value);
  if (match) return { year: Number(match[1]), month: Number(match[2]) };
}

export function object(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) throw new MeetingError("Invalid meeting details.");
  return value as Record<string, unknown>;
}

export function field(value: unknown, max: number): string {
  if (value === undefined || value === null) return "";
  if (typeof value !== "string" || value.trim().length > max || value.includes("\0")) {
    throw new MeetingError("Invalid text field. Maximum length is " + max + ".");
  }
  return value.trim();
}

function integer(value: unknown, fallback: number, min: number, max: number): number {
  if (value === undefined) return fallback;
  if (typeof value !== "number" || !Number.isInteger(value) || value < min || value > max) {
    throw new MeetingError("Enter a whole number between " + min + " and " + max + ".");
  }
  return value;
}

function parseRestaurant(value: unknown): Restaurant {
  const row = object(value);
  const name = field(row.name, 100).replace(/\s+/g, " ");
  const address = field(row.address, 180);
  const mapUrl = field(row.mapUrl, 500);
  const placeId = field(row.placeId, 256);
  if (!name) throw new MeetingError("Enter a restaurant name.");
  if (placeId && !/^[\w-]+$/.test(placeId)) throw new MeetingError("Invalid Place ID.");
  if (mapUrl) {
    let url: URL;
    try { url = new URL(mapUrl); } catch { throw new MeetingError("Enter a valid map URL."); }
    const maps = ["maps.apple.com", "maps.google.com", "maps.app.goo.gl"].includes(url.hostname) ||
      (["google.com", "www.google.com", "goo.gl"].includes(url.hostname) && /^\/maps(?:\/|$)/.test(url.pathname));
    if (url.protocol !== "https:" || url.username || url.password || url.port || !maps) {
      throw new MeetingError("Use an HTTPS Apple Maps or Google Maps URL.");
    }
  }
  return { name, ...(address && { address }), ...(mapUrl && { mapUrl }), ...(placeId && { placeId }) };
}

export function directions(restaurant: Restaurant): { apple: string; google: string; preferred: string } {
  const query = [restaurant.name, restaurant.address].filter(Boolean).join(", ");
  const apple = "https://maps.apple.com/?" + new URLSearchParams({ q: query });
  const params = new URLSearchParams({ api: "1", query });
  if (restaurant.placeId) params.set("query_place_id", restaurant.placeId);
  const google = "https://www.google.com/maps/search/?" + params;
  return { apple, google, preferred: restaurant.mapUrl ?? (restaurant.placeId ? google : apple) };
}

function formatter(zone: string): Intl.DateTimeFormat {
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: zone, year: "numeric", month: "2-digit", day: "2-digit",
      hour: "2-digit", minute: "2-digit", hourCycle: "h23",
    });
  } catch { throw new MeetingError("Choose a valid IANA timezone."); }
}

export function localTime(date: Date, zone: string): string {
  const parts = Object.fromEntries(formatter(zone).formatToParts(date).map(p => [p.type, p.value]));
  return parts.year + "-" + parts.month + "-" + parts.day + "T" + parts.hour + ":" + parts.minute;
}

function matchingInstants(local: string, zone: string): number[] {
  if (!/^20\d{2}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(local)) throw new MeetingError("Enter a valid date and time.");
  const naive = Date.parse(local + ":00Z");
  if (!Number.isFinite(naive) || new Date(naive).toISOString().slice(0, 16) !== local) {
    throw new MeetingError("Enter a valid date and time.");
  }
  const hour = 3_600_000;
  const offsets = new Set([-36, 0, 36].map((hours) => {
    const sample = naive + hours * hour;
    return Date.parse(localTime(new Date(sample), zone) + ":00Z") - sample;
  }));
  const matches = [...offsets].map(offset => naive - offset)
    .filter(instant => localTime(new Date(instant), zone) === local).sort((a, b) => a - b);
  if (!matches.length) throw new MeetingError("That local time does not exist in this timezone.");
  return matches;
}

export function meetingTime(local: string, zone: string, fold?: "earlier" | "later"): string {
  const matches = matchingInstants(local, zone);
  if (matches.length > 1 && !fold) throw new MeetingError("That time occurs twice. Choose the earlier or later occurrence.");
  return new Date(matches[fold === "later" ? matches.length - 1 : 0]).toISOString();
}

function list<T>(raw: unknown, parse: (value: unknown) => T, key: (value: T) => string): T[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw) || raw.length > 10) throw new MeetingError("Enter up to 10 options per poll.");
  const items = raw.map(parse);
  if (new Set(items.map(key)).size !== items.length) throw new MeetingError("Remove duplicate options.");
  return items;
}

function restaurantKey(restaurant: Restaurant): string {
  return (restaurant.name + "|" + (restaurant.address ?? "")).toLowerCase();
}

export function parsePlan(value: unknown): Plan {
  const row = object(value);
  const zone = field(row.zone, 100) || process.env.MEETING_TIMEZONE?.trim() || DEFAULT_ZONE;
  formatter(zone);
  function time(value: unknown): Time {
    const input = object(value);
    const local = field(input.local, 16);
    const fold = input.fold === "earlier" || input.fold === "later" ? input.fold : undefined;
    const start = meetingTime(local, zone, fold);
    return { local, start, ...(fold && matchingInstants(local, zone).length > 1 && { fold }) };
  }
  const combinations = list(row.combinations, value => {
    const option = object(value);
    return { restaurant: parseRestaurant(option.restaurant), time: time(option.time) };
  }, option => restaurantKey(option.restaurant) + "|" + option.time.start);
  const restaurants = list(row.restaurants, parseRestaurant, restaurantKey);
  if (row.dates !== undefined && row.times !== undefined) {
    throw new MeetingError("Choose dates with a shared time or provide complete time options.");
  }
  const times = row.dates === undefined
    ? list(row.times, time, option => option.start)
    : list(row.dates, value => {
      const date = object(value);
      return time({ local: field(date.day, 10) + "T" + field(row.time, 5), fold: date.fold });
    }, option => option.start);
  if (combinations.length && (restaurants.length || times.length)) {
    throw new MeetingError("Choose separate options or complete restaurant and time combinations.");
  }
  const days = row.pollDays;
  if (days !== undefined && days !== 3 && days !== 7) {
    throw new MeetingError("Choose a voting duration of 3 or 7 days.");
  }
  return {
    restaurants, times, combinations, zone,
    duration: integer(row.duration, 120, 15, 1440),
    notes: field(row.notes, 700),
    pollHours: days === undefined ? integer(row.pollHours, 72, 1, 768) : days * 24,
    restaurantMulti: row.restaurantMulti !== false,
    timeMulti: row.timeMulti !== false,
    combinedMulti: row.combinedMulti === true,
  };
}

function timeLabel(local: string, showTime: boolean, fold?: Time["fold"]): string {
  const date = new Date(local + ":00Z");
  const day = date.getUTCDate();
  const suffix = day >= 11 && day <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[day % 10] ?? "th";
  const weekdayAndMonth = new Intl.DateTimeFormat("en-US", {
    timeZone: "UTC", weekday: "long", month: "long",
  }).formatToParts(date);
  const weekday = weekdayAndMonth.find(part => part.type === "weekday")!.value;
  const month = weekdayAndMonth.find(part => part.type === "month")!.value;
  const clock = showTime || fold
    ? " at " + new Intl.DateTimeFormat("en-US", { timeZone: "UTC", hour: "numeric", minute: "2-digit" }).format(date)
    : "";
  return weekday + ", " + month + " " + day + suffix + clock + (fold ? " (" + fold + ")" : "");
}

export function displayPollOptions(kind: PollKind, options: string[]): string[] {
  if (kind === "restaurant") return options;
  const legacy = options.map(option => /^(20\d\d-\d\d-\d\d) (\d\d:\d\d)(?: \((earlier|later)\))?(.*)$/.exec(option));
  const showTime = kind === "combined" || new Set(legacy.map(match => match?.[2])).size > 1;
  return options.map((option, index) => {
    const match = legacy[index];
    if (!match) return option;
    const local = match[1] + "T" + match[2];
    const hasOtherOccurrence = match[3] && legacy.some(other =>
      other?.[1] === match[1] && other[2] === match[2] && other[3] && other[3] !== match[3]);
    return timeLabel(local, showTime, hasOtherOccurrence ? match[3] as Time["fold"] : undefined) + match[4];
  });
}

export function planPolls(plan: Plan): PollDefinition[] {
  const polls: PollDefinition[] = [];
  const add = (kind: PollKind, options: string[], multi: boolean) => {
    if (options.length > 1) polls.push({ kind, options, hours: plan.pollHours, multi });
  };
  add("restaurant", plan.restaurants.map(r => r.name + (r.address ? " · " + r.address : "")), plan.restaurantMulti);
  const showTime = new Set(plan.times.map(time => time.local.slice(11))).size > 1;
  add("time", plan.times.map(time => timeLabel(time.local, showTime, time.fold)), plan.timeMulti);
  add("combined", plan.combinations.map(o => timeLabel(o.time.local, true, o.time.fold) + " · " + o.restaurant.name), plan.combinedMulti);
  return polls;
}

export function pollWinner(counts: number[]): number | undefined {
  const highest = Math.max(0, ...counts);
  if (highest > 0 && counts.filter(count => count === highest).length === 1) return counts.indexOf(highest);
}
