import { mkdtempSync, rmSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, expect, it, vi } from "vitest";
import { cacheMissingBookCover, readSchedule, writeSchedule } from "../data.js";
import { emptyMeeting } from "../meetings/store.js";
import { runMeetingWorker, type MeetingDiscord } from "../meetings/worker.js";
import { currentYearMonth, nextActiveYearMonth } from "../rotation.js";
import { formatSlot, MONTH_CHOICES, type Schedule } from "../types.js";
import { bookClubView, createWebServer } from "./server.js";
import { previewBooks, upcomingMeetingPlan } from "./preview-fixtures.js";

const baseUrl = new URL("https://dewey.example.com");
const server = createWebServer({
  baseUrl, port: 30002, clientSecret: "test-secret", applicationId: "123", meetingChannelId: "123",
  calendarToken: "test-token-for-dewey-calendar-export",
});
const bookUrl = "https://www.goodreads.com/book/show/123-a-book";
const bookCoverUrl = "https://m.media-amazon.com/cover.jpg";

function request(path: string, options?: { method?: string; cookie?: string; origin?: string; body?: unknown }) {
  return new Promise<{ status: number; headers: Map<string, string[]>; body: string }>((resolve) => {
    const req = Object.assign(Readable.from(options?.body ? [Buffer.from(JSON.stringify(options.body))] : []), {
      url: path,
      method: options?.method ?? "GET",
      headers: {
        cookie: options?.cookie,
        origin: options?.origin,
        "content-type": "application/json",
      },
    }) as unknown as IncomingMessage;
    let status = 200;
    const headers = new Map<string, string[]>();
    const res = {
      setHeader(name: string, value: string) {
        headers.set(name.toLowerCase(), [value]);
      },
      appendHeader(name: string, value: string) {
        const key = name.toLowerCase();
        headers.set(key, [...headers.get(key) ?? [], value]);
      },
      writeHead(code: number, values: Record<string, string> = {}) {
        status = code;
        for (const [name, value] of Object.entries(values)) headers.set(name.toLowerCase(), [value]);
        return this;
      },
      end(body?: string | Buffer) {
        resolve({ status, headers, body: body?.toString() ?? "" });
      },
    } as unknown as ServerResponse;
    server.emit("request", req, res);
  });
}

const directory = mkdtempSync(join(tmpdir(), "dewey-web-"));

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  rmSync(directory, { recursive: true, force: true });
});

it("preloads and caches the same heading font referenced by the stylesheet", async () => {
  const path = "/fonts/cormorant-garamond-latin.e027321a.woff2";
  const page = await request("/");
  expect(page.body).toContain(`rel="preload" href="${path}" as="font" type="font/woff2" crossorigin`);
  expect(page.headers.get("cache-control")).toEqual(["no-store"]);

  const css = await request("/style.css");
  expect(css.body).toContain(`url("${path}")`);
  expect(css.body).toContain("font-display: optional");

  const font = await request(path);
  expect(font.status).toBe(200);
  expect(font.headers.get("content-type")).toEqual(["font/woff2"]);
  expect(font.headers.get("cache-control")).toEqual(["public, max-age=31536000, immutable"]);
  expect(font.body.startsWith("wOF2")).toBe(true);
});

it("sorts upcoming assignments and shows only past months with books", () => {
  const schedule: Schedule = {
    members: [{ discordId: "111", name: "Alice" }, { discordId: "222", name: "Bob" }],
    rotation: [
      { year: 2027, month: 2, memberId: "111", pin: false },
      { year: 2026, month: 11, memberId: "111", pin: false },
      { year: 2026, month: 9, memberId: "222", pin: false, bookUrl },
      { year: 2027, month: 1, memberId: "222", pin: false },
      { year: 2026, month: 10, memberId: "111", pin: false, bookTitle: "Old Book" },
      { year: 2025, month: 12, memberId: "111", pin: false, bookTitle: "Holiday Pick" },
      { year: 2026, month: 12, memberId: "111", pin: false, bookTitle: "Current December" },
      { year: 2027, month: 12, memberId: "111", pin: false, bookTitle: "Future December" },
    ],
    exclusions: [],
  };
  const view = bookClubView(schedule, "111", { year: 2026, month: 12 });
  expect(view.upcoming.map((slot) => [slot.month, slot.canEdit])).toEqual([[1, false], [2, true]]);
  expect(view.history.map((slot) => [slot.month, slot.canEdit])).toEqual([[10, false], [9, false], [12, false]]);
  expect(formatSlot(2025, 12)).toBe("December 2025");
  expect(MONTH_CHOICES.some((choice) => choice.value === "12")).toBe(false);
});

it("lists a backfilled meeting without inferring an RSVP count", () => {
  const month = { year: 2026, month: 11 };
  const member = { discordId: "111", name: "Alan" };
  const schedule: Schedule = {
    members: [member], rotation: [{ ...month, memberId: member.discordId, pin: false }], exclusions: [],
  };
  const meeting = { ...emptyMeeting(month), historical: true, confirmed: {
    start: "2026-12-03T23:00:00.000Z", zone: "America/New_York", duration: 120, notes: "",
    restaurant: { name: "Harry's Alehouse" },
  } };
  const view = bookClubView(schedule, member.discordId, { year: 2026, month: 12 }, [meeting]);
  expect(view.history[0].meeting).toMatchObject({
    start: "2026-12-03T23:00:00.000Z", restaurant: "Harry's Alehouse", yes: undefined,
  });
});

it("gates the schedule and writes only the signed-in member's assignment", async () => {
  vi.stubEnv("DEWEY_DATA_DIR", directory);
  const now = currentYearMonth();
  const other = nextActiveYearMonth(now.year, now.month);
  const own = nextActiveYearMonth(other.year, other.month);
  writeSchedule({
    members: [{ discordId: "111", name: "Alice" }, { discordId: "222", name: "Bob" }],
    rotation: [
      { ...own, memberId: "111", pin: true, bookUrl: previewBooks.upcoming.url, bookTitle: previewBooks.upcoming.title },
      { ...other, memberId: "222", pin: false },
    ],
    exclusions: [],
  });
  cacheMissingBookCover(previewBooks.upcoming.editionId, previewBooks.upcoming.cover);

  expect((await request("/")).body).toContain("Sign in with Discord");
  expect((await request("/healthz")).body).toBe("ok");
  expect((await request("/api/club")).status).toBe(401);

  const login = await request("/auth/discord");
  const authorize = new URL(login.headers.get("location")![0]);
  const state = authorize.searchParams.get("state");
  const stateCookie = login.headers.get("set-cookie")![0].split(";")[0];
  expect(authorize.searchParams.get("redirect_uri")).toBe(baseUrl.origin + "/auth/discord/callback");
  const upstream = vi.fn()
    .mockResolvedValueOnce(Response.json({ access_token: "token" }))
    .mockResolvedValueOnce(Response.json({ id: "999" }))
    .mockResolvedValueOnce(Response.json({ access_token: "token" }))
    .mockResolvedValueOnce(Response.json({ id: "111" }))
    .mockResolvedValueOnce(Response.json([
      { bookUrl, title: "A Book", imageUrl: bookCoverUrl },
    ]))
    .mockResolvedValueOnce(new Response(
      `<title>A Book by J. Doe | Goodreads</title><meta property="og:image" content="${bookCoverUrl}">`
    ));
  vi.stubGlobal("fetch", upstream);
  const invalid = await request("/auth/discord/callback?code=code&state=wrong", { cookie: stateCookie });
  expect(invalid.headers.get("location")).toEqual(["/?login=failed"]);
  expect(upstream).not.toHaveBeenCalled();

  const callback = `/auth/discord/callback?code=code&state=${state}`;
  const nonmember = await request(callback, { cookie: stateCookie });
  expect(nonmember.headers.get("location")).toEqual(["/?login=member"]);

  const verified = await request(callback, { cookie: stateCookie });
  const session = verified.headers.get("set-cookie")!.find((cookie) => cookie.startsWith("__Host-dewey_session="))!;
  expect(session).toContain("HttpOnly; SameSite=Lax");
  expect(session).toContain("Secure");
  const cookie = session.split(";")[0];
  expect(JSON.parse((await request("/api/club", { cookie })).body).name).toBe("Alice");

  const key = `${own.year}-${String(own.month).padStart(2, "0")}`;
  const meetingRoute = `/api/meetings/${key}`;
  const page = await request(`/meetings/${key}`);
  expect(page.status).toBe(200);
  expect(page.body).toContain('id="meeting"');
  expect(page.body).not.toContain('id="historical-month"');
  expect(page.body).not.toContain('id="next-meeting"');
  expect(page.body).not.toContain('id="pick"');
  expect(page.body).toContain('id="book-picker-template"');
  expect(page.body).toMatch(/<button[^>]+id="save"[^>]+disabled>Save pick<\/button>/);
  expect(page.body).toContain('href="/#schedule"');
  expect(page.body).not.toContain('href="/#pick"');
  expect(page.body).toContain('href="/#history"');
  expect((await request(meetingRoute)).status).toBe(401);
  expect(JSON.parse((await request(meetingRoute, { cookie })).body)).toMatchObject({
    canPickBook: true, book: { title: "A Psalm for the Wild-Built" },
  });
  const otherKey = `${other.year}-${String(other.month).padStart(2, "0")}`;
  expect(JSON.parse((await request(`/api/meetings/${otherKey}`, { cookie })).body))
    .toMatchObject({ canPickBook: false });
  const meetingOptions = { method: "POST", cookie, origin: baseUrl.origin };
  const plan = upcomingMeetingPlan(own);
  const meeting = await request(meetingRoute, {
    ...meetingOptions, body: { action: "publish", revision: 0, plan },
  });
  expect(meeting.status).toBe(200);
  const { confirmed } = JSON.parse(meeting.body).meeting;
  expect(confirmed.restaurant).toEqual({ name: "Sample Bistro", address: "100 Sample Street, Fredericksburg, VA" });
  expect(JSON.parse(meeting.body).meeting).not.toHaveProperty("reservation");
  expect(JSON.parse(meeting.body).rsvp).toMatchObject({ yes: 0, no: 0 });
  expect((await request(meetingRoute, {
    ...meetingOptions, body: { action: "reservation", revision: 1, status: "needed" },
  })).status).toBe(400);
  const club = JSON.parse((await request("/api/club", { cookie })).body);
  expect(club).not.toHaveProperty("nextMeeting");
  expect(club.upcoming).toMatchObject([
    other,
    { ...own, bookTitle: "A Psalm for the Wild-Built", bookCoverUrl: previewBooks.upcoming.cover, meeting: {
      status: "Confirmed", start: confirmed.start, restaurant: "Sample Bistro", directions: expect.stringContaining("Fredericksburg"), yes: 0,
    } },
  ]);
  expect(new Date(confirmed.start).getTime()).toBeGreaterThan(Date.now());
  const downloaded = await request(meetingRoute + ".ics", { cookie });
  expect(downloaded.status).toBe(200);
  expect(downloaded.body).toContain(String.raw`LOCATION:Sample Bistro\, 100 Sample Street\, Fredericksburg\, VA`);
  expect((await request(meetingRoute, { ...meetingOptions, body: { action: "cancel", revision: 0 } })).status).toBe(409);
  expect((await request("/calendar/" + "x".repeat(35) + ".ics")).status).toBe(404);
  const publicFeed = await request("/calendar/test-token-for-dewey-calendar-export.ics");
  expect(publicFeed.status).toBe(200);
  expect(publicFeed.body).toContain("STATUS:CONFIRMED");


  const lookup = await request("/api/books/search?q=A+Book", { cookie });
  expect(JSON.parse(lookup.body).books[0]).toMatchObject({ url: bookUrl, cover: bookCoverUrl });

  const save = { method: "POST", cookie, origin: baseUrl.origin };
  expect((await request("/api/pick", { ...save, origin: "https://elsewhere.example", body: { ...own, url: bookUrl } })).status).toBe(403);
  expect((await request("/api/pick", { ...save, body: { ...other, url: bookUrl } })).status).toBe(403);
  const picked = await request("/api/pick", { ...save, body: { ...own, url: bookUrl } });
  expect(picked.status).toBe(200);
  expect(JSON.parse(picked.body).upcoming).toContainEqual(expect.objectContaining({ bookUrl, bookCoverUrl }));
  expect(JSON.parse((await request(meetingRoute, { cookie })).body)).toMatchObject({
    canPickBook: true, book: { title: "A Book by J. Doe", cover: bookCoverUrl },
    meeting: { confirmed: { restaurant: { name: "Sample Bistro" } } },
  });
  const discord = {
    bookPick: vi.fn<NonNullable<MeetingDiscord["bookPick"]>>(),
    postPoll: vi.fn(), readPoll: vi.fn(), endPoll: vi.fn(),
    announcement: vi.fn(async () => "announcement"), event: vi.fn(async () => "event"), notify: vi.fn(),
  };
  await runMeetingWorker(discord);
  await runMeetingWorker(discord);
  expect(discord.bookPick).toHaveBeenCalledTimes(1);
  expect(discord.bookPick.mock.calls[0]?.[0]).toMatchObject({ bookUrl, bookTitle: "A Book by J. Doe" });
  expect(JSON.parse((await request("/api/club", { cookie })).body).upcoming)
    .toContainEqual(expect.objectContaining({ bookUrl, bookCoverUrl }));
  expect(readSchedule().rotation).toEqual([
    { ...own, pin: true, memberId: "111", bookTitle: "A Book by J. Doe", bookUrl, bookCoverUrl },
    { ...other, pin: false, memberId: "222" },
  ]);

  expect((await request("/auth/logout", save)).status).toBe(204);
  expect((await request("/api/club", { cookie })).status).toBe(401);
});
