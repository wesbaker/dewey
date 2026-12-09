import { timingSafeEqual } from "node:crypto";
import { calendar } from "../meetings/calendar.js";
import { MeetingError, monthKey, object, parseMonth, parsePlan, planPolls } from "../meetings/planning.js";
import { searchRestaurants } from "../meetings/restaurants.js";
import { listMeetings, saveMeeting, updateMeeting, type Meeting } from "../meetings/store.js";
import { meetingContext } from "../meetings/worker.js";
import { meetingSummary, meetingView } from "./meetings.js";
import { readFileSync } from "node:fs";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { readSchedule, updateBookPick } from "../data.js";
import { getGoodreadsBook, goodreadsBookUrl, searchGoodreads } from "../goodreads.js";
import { currentYearMonth, getUpcomingMemberSlots } from "../rotation.js";
import { compareSlots, isActiveMonth, type Schedule } from "../types.js";
import { webAuth, webConfig, type WebConfig } from "./auth.js";

const MAX_BODY_BYTES = 4096;

class RequestError extends Error {
  constructor(readonly status: number, message: string) {
    super(message);
  }
}

function sendJson(res: ServerResponse, status: number, data: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(data));
}

function redirect(res: ServerResponse, location: string): void {
  res.writeHead(303, { Location: location });
  res.end();
}

async function readJson(req: IncomingMessage, limit = MAX_BODY_BYTES): Promise<unknown> {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") {
    throw new RequestError(415, "Expected a JSON request.");
  }
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > limit) {
      req.resume();
      throw new RequestError(413, "The request is too large.");
    }
    chunks.push(chunk);
  }

  try {
    return JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new RequestError(400, "Invalid request.");
  }
}

async function readPick(req: IncomingMessage): Promise<{ url: string; year: number; month: number }> {
  const body = await readJson(req) as { url?: unknown; year: number; month: number } | undefined;
  const url = typeof body?.url === "string" && goodreadsBookUrl(body.url);
  if (!url || !Number.isInteger(body.year) || !Number.isInteger(body.month)) {
    throw new RequestError(400, "Choose a month and enter a Goodreads book link.");
  }
  return { url, year: body.year, month: body.month };
}

export function bookClubView(schedule: Schedule, memberId: string, now = currentYearMonth(), meetings: Meeting[] = []) {
  const members = new Map(schedule.members.map((member) => [member.discordId, member.name]));
  const slots = schedule.rotation.filter((slot) =>
    isActiveMonth(slot.month) || (slot.month === 12 && compareSlots(slot, now) < 0)
  ).sort(compareSlots);
  const editSlots = getUpcomingMemberSlots(slots, memberId, now);
  const meetingByMonth = new Map(meetings.map(meeting => [monthKey(meeting), meetingSummary(meeting)]));
  const rows = slots.map((slot) => ({
    year: slot.year,
    month: slot.month,
    picker: members.get(slot.memberId) ?? "Unknown member",
    bookUrl: slot.bookUrl && goodreadsBookUrl(slot.bookUrl),
    bookTitle: slot.bookTitle,
    bookCoverUrl: slot.bookCoverUrl,
    hasPick: Boolean(slot.bookUrl || slot.bookTitle),
    canEdit: editSlots.includes(slot),
    meeting: meetingByMonth.get(monthKey(slot)),
  }));
  return {
    name: members.get(memberId),
    upcoming: rows.filter((slot) => compareSlots(slot, now) >= 0),
    history: rows.filter((slot) => (slot.hasPick || slot.meeting?.start || slot.meeting?.status === "Cancelled") &&
      compareSlots(slot, now) < 0).reverse(),
    nextMeeting: rows.filter(slot => slot.meeting?.start && Date.parse(slot.meeting.start) > Date.now())
      .sort((a, b) => a.meeting!.start!.localeCompare(b.meeting!.start!))[0],
  };
}

export function createWebServer(config: WebConfig) {
  const auth = webAuth(config);
  const assets = new Map([
    ["/", ["index.html", "text/html"]],
    ["/app.js", ["app.js", "text/javascript"]],
    ["/meetings.js", ["meetings.js", "text/javascript"]],
    ["/terms", ["terms.html", "text/html"]],
    ["/style.css", ["style.css", "text/css"]],
    ["/fonts/cormorant-garamond-latin.e027321a.woff2", ["fonts/cormorant-garamond-latin.e027321a.woff2", "font/woff2", "public, max-age=31536000, immutable"]],
    ["/icon.svg", ["icon.svg", "image/svg+xml"]],
  ]);

  async function handle(req: IncomingMessage, res: ServerResponse) {
    const url = new URL(req.url ?? "/", config.baseUrl);
    const path = url.pathname;
    const method = req.method;

    res.setHeader("Cache-Control", "no-store");
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("Content-Security-Policy",
      "default-src 'self'; img-src 'self' https://m.media-amazon.com https://*.goodreads.com https://*.gr-assets.com; frame-ancestors 'none'; base-uri 'none'; form-action 'self'"
    );
    if (method === "POST" && req.headers.origin !== config.baseUrl.origin) {
      throw new RequestError(403, "This action must come from the Dewey website.");
    }

    if (method === "GET" && path === "/healthz") {
      res.writeHead(200, { "Content-Type": "text/plain; charset=utf-8" }).end("ok");
      return;
    }
    const monthPage = parseMonth(path.startsWith("/meetings/") ? path.slice(10) : "");
    const asset = assets.get(path) ?? (monthPage ? assets.get("/") : undefined);
    if ((method === "GET" || method === "HEAD") && asset) {
      const [filename, contentType, cacheControl] = asset;
      if (cacheControl) res.setHeader("Cache-Control", cacheControl);
      const file = new URL(filename === "icon.svg" ? "../../icon.svg" : `../../web/${filename}`, import.meta.url);
      const content = method === "HEAD" ? undefined : readFileSync(file);
      res.writeHead(200, { "Content-Type": contentType }).end(content);
      return;
    }

    if (method === "GET" && path === "/auth/discord") {
      const target = url.searchParams.get("month") ?? "";
      return redirect(res, auth.login(res, parseMonth(target) ? target : undefined));
    }
    if (method === "GET" && path === "/auth/discord/callback") {
      let memberId;
      try {
        memberId = await auth.identify(req, res, url);
      } catch {
        return redirect(res, "/?login=failed");
      }
      if (!memberId) return redirect(res, "/?login=failed");
      if (!readSchedule().members.some((member) => member.discordId === memberId)) {
        auth.logout(req, res);
        return redirect(res, "/?login=member");
      }
      auth.start(req, res, memberId);
      return redirect(res, auth.takeReturn(req, res));
    }
    if (method === "POST" && path === "/auth/logout") {
      auth.logout(req, res);
      res.writeHead(204).end();
      return;
    }

    function ics(schedule: Schedule, meetings: Meeting[], filename: string, download = false) {
      const data = calendar(meetings.map(meeting => {
        const context = meetingContext(schedule, meeting);
        return { meeting, picker: context.picker, bookTitle: context.title, bookAuthor: context.author };
      }), config);
      res.writeHead(200, { "Content-Type": "text/calendar; charset=utf-8",
        "Content-Disposition": (download ? "attachment" : "inline") + '; filename="' + filename + '.ics"' });
      res.end(method === "HEAD" ? undefined : data);
    }
    const feed = /^\/calendar\/([\w-]{32,128})\.ics$/.exec(path);
    if ((method === "GET" || method === "HEAD") && feed && config.calendarToken) {
      const supplied = Buffer.from(feed[1]);
      const expected = Buffer.from(config.calendarToken);
      if (supplied.length === expected.length && timingSafeEqual(supplied, expected)) {
        return ics(readSchedule(), listMeetings(), "dewey-book-club");
      }
    }
    if (path.startsWith("/calendar/")) throw new RequestError(404, "Calendar not found.");

    const memberId = auth.memberId(req);
    if (!memberId) throw new RequestError(401, "Sign in with Discord to continue.");
    const schedule = readSchedule();
    if (!schedule.members.some((member) => member.discordId === memberId)) {
      throw new RequestError(403, "This Discord account is not on Dewey’s member list.");
    }

    const isAdministrator = async () => memberId === process.env.ADMIN_DISCORD_ID || !!await config.isAdmin?.(memberId);

    async function clubResponse(currentSchedule: Schedule) {
      const view = bookClubView(currentSchedule, memberId!, currentYearMonth(), listMeetings());
      const calendarUrl = config.calendarToken ? new URL("/calendar/" + config.calendarToken + ".ics", config.baseUrl).href : undefined;
      const admin = await isAdministrator();
      return sendJson(res, 200, { ...view, calendarUrl, ...(admin && { members: currentSchedule.members }) });
    }
    if (method === "GET" && path === "/api/club") return clubResponse(schedule);

    const monthRoute = /^\/api\/meetings\/(20\d\d-\d\d)(\.ics|\/restaurants)?$/.exec(path);
    const month = monthRoute && parseMonth(monthRoute[1]);
    if (month && monthRoute) {
      const slot = schedule.rotation.find(slot => compareSlots(slot, month) === 0);
      if (!slot) {
        if (!await isAdministrator()) throw new RequestError(404, "This month has no assignment.");
        if (method === "GET" && !monthRoute[2]) {
          return sendJson(res, 200, { ...month, id: monthKey(month), admin: true, unassigned: true, members: schedule.members });
        }
        if (method === "POST" && !monthRoute[2]) {
          const body = object(await readJson(req, 32_768));
          if (body.action !== "backfill" || body.revision !== 0 || typeof body.pickerId !== "string") {
            throw new RequestError(400, "Choose a picker and save this historical meeting.");
          }
          saveMeeting(month, { id: memberId, admin: true }, 0, "backfill", body.plan, new Date(), body.pickerId);
          return sendJson(res, 200, meetingView(config, readSchedule(), listMeetings(), month, memberId, true));
        }
        throw new RequestError(404, "This month has no assignment.");
      }
      const admin = await isAdministrator();
      const view = () => meetingView(config, schedule, listMeetings(), month, memberId, admin);
      if (method === "GET" && monthRoute[2] === ".ics") {
        const meeting = listMeetings().find(meeting => compareSlots(meeting, month) === 0);
        if (!meeting?.confirmed || meeting.cancelled) throw new RequestError(404, "This meeting is not available to download.");
        return ics(schedule, [meeting], "dewey-" + monthKey(month), true);
      }
      if (method === "GET" && monthRoute[2] === "/restaurants") {
        if (!view()?.canManage) throw new RequestError(403, "Only the picker or an administrator can look up restaurants.");
        const apiKey = process.env.GOOGLE_PLACES_API_KEY?.trim();
        if (!apiKey) throw new RequestError(404, "Restaurant lookup is disabled.");
        return sendJson(res, 200, await searchRestaurants(url.searchParams.get("q") ?? "", {
          apiKey, area: process.env.MEETING_RESTAURANT_AREA?.trim() || "Fredericksburg, Virginia",
        }));
      }
      if (method === "GET" && !monthRoute[2]) return sendJson(res, 200, view());
      if (method === "POST" && !monthRoute[2]) {
        if (!view()?.canManage) throw new RequestError(403, "Only the picker or an administrator can manage this meeting.");
        const body = object(await readJson(req, 32_768));
        if (typeof body.revision !== "number" || !Number.isInteger(body.revision) || body.revision < 0) {
          throw new RequestError(400, "Include the current meeting revision.");
        }
        const actor = { id: memberId, admin };
        if (body.action === "draft" || body.action === "publish" || body.action === "backfill") {
          if (body.action === "publish" && !config.meetingChannelId && planPolls(parsePlan(body.plan)).length) {
            throw new RequestError(409, "Configure the book club Discord channel to open voting.");
          }
          saveMeeting(month, actor, body.revision, body.action, body.plan);
        } else updateMeeting(month, actor, body.revision, body);
        return sendJson(res, 200, view());
      }
    }

    if (method === "GET" && path === "/api/books/search") {
      const query = url.searchParams.get("q")?.trim() ?? "";
      if (query.length < 2 || query.length > 150) {
        throw new RequestError(400, "Enter a title between 2 and 150 characters.");
      }
      let books;
      try {
        books = await searchGoodreads(query);
      } catch {
        throw new RequestError(502, "Goodreads search is unavailable. You can still paste a book link.");
      }
      return sendJson(res, 200, { books });
    }

    if (method === "GET" && path === "/api/books/preview") {
      const bookUrl = goodreadsBookUrl(url.searchParams.get("url") ?? "");
      if (!bookUrl) throw new RequestError(400, "Enter a Goodreads book page URL.");
      const book = await getGoodreadsBook(bookUrl);
      return sendJson(res, 200, { book: book ?? { url: bookUrl } });
    }

    if (method === "POST" && path === "/api/pick") {
      const pick = await readPick(req);
      const slot = getUpcomingMemberSlots(schedule.rotation, memberId)
        .find((candidate) => compareSlots(candidate, pick) === 0);
      if (!slot) throw new RequestError(403, "You can only change your current or upcoming assignments.");
      const book = await getGoodreadsBook(pick.url);
      if (compareSlots(slot, currentYearMonth()) < 0 || !updateBookPick(slot, pick.url, book?.title, book?.cover, book?.author)) {
        throw new RequestError(409, "That assignment changed. Refresh the schedule and try again.");
      }
      return clubResponse(readSchedule());
    }

    throw new RequestError(404, "Page not found.");
  }

  return createServer({ requestTimeout: 15_000 }, (req, res) => {
    void handle(req, res).catch((error) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof RequestError || error instanceof MeetingError) return sendJson(res, error.status, { error: error.message });
      console.error("[dewey web]", error);
      sendJson(res, 500, { error: "Dewey could not complete the request. Try again." });
    });
  });
}

export function startWebServer(applicationId: string, meetingConfig: Partial<WebConfig> = {}): void {
  try {
    const config = webConfig(applicationId);
    if (!config) return;
    const server = createWebServer({ ...config, ...meetingConfig });
    server.on("error", (error) => console.error("[dewey web] Could not start:", error.message));
    server.listen(config.port, "127.0.0.1", () => {
      console.log(`[dewey web] Listening on 127.0.0.1:${config.port}`);
    });
  } catch (error) {
    console.error("[dewey web] Could not start:", error);
  }
}
