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

async function readPick(req: IncomingMessage): Promise<{ url: string; year: number; month: number }> {
  if (req.headers["content-type"]?.split(";")[0] !== "application/json") {
    throw new RequestError(415, "Expected a JSON request.");
  }
  const chunks: Buffer[] = [];
  let length = 0;
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    length += chunk.length;
    if (length > MAX_BODY_BYTES) {
      req.resume();
      throw new RequestError(413, "The request is too large.");
    }
    chunks.push(chunk);
  }
  let body;
  try {
    body = JSON.parse(Buffer.concat(chunks).toString());
  } catch {
    throw new RequestError(400, "Invalid request.");
  }
  const url = typeof body?.url === "string" && goodreadsBookUrl(body.url);
  if (!url || !Number.isInteger(body.year) || !Number.isInteger(body.month)) {
    throw new RequestError(400, "Choose a month and enter a Goodreads book link.");
  }
  return { url, year: body.year, month: body.month };
}

export function bookClubView(schedule: Schedule, memberId: string, now = currentYearMonth()) {
  const members = new Map(schedule.members.map((member) => [member.discordId, member.name]));
  const slots = schedule.rotation.filter((slot) =>
    isActiveMonth(slot.month) || (slot.month === 12 && compareSlots(slot, now) < 0)
  ).sort(compareSlots);
  const editSlots = getUpcomingMemberSlots(slots, memberId, now);
  const rows = slots.map((slot) => ({
    year: slot.year,
    month: slot.month,
    picker: members.get(slot.memberId) ?? "Unknown member",
    bookUrl: slot.bookUrl && goodreadsBookUrl(slot.bookUrl),
    bookTitle: slot.bookTitle,
    bookCoverUrl: slot.bookCoverUrl,
    hasPick: Boolean(slot.bookUrl || slot.bookTitle),
    canEdit: editSlots.includes(slot),
  }));
  return {
    name: members.get(memberId),
    upcoming: rows.filter((slot) => compareSlots(slot, now) >= 0),
    history: rows.filter((slot) => slot.hasPick && compareSlots(slot, now) < 0).reverse(),
  };
}

export function createWebServer(config: WebConfig) {
  const auth = webAuth(config);
  const assets = new Map([
    ["/", ["index.html", "text/html"]],
    ["/app.js", ["app.js", "text/javascript"]],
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
    const asset = assets.get(path);
    if ((method === "GET" || method === "HEAD") && asset) {
      const [filename, contentType, cacheControl] = asset;
      if (cacheControl) res.setHeader("Cache-Control", cacheControl);
      const file = new URL(filename === "icon.svg" ? "../../icon.svg" : `../../web/${filename}`, import.meta.url);
      const content = method === "HEAD" ? undefined : readFileSync(file);
      res.writeHead(200, { "Content-Type": contentType }).end(content);
      return;
    }

    if (method === "GET" && path === "/auth/discord") return redirect(res, auth.login(res));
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
      return redirect(res, "/");
    }
    if (method === "POST" && path === "/auth/logout") {
      auth.logout(req, res);
      res.writeHead(204).end();
      return;
    }

    const memberId = auth.memberId(req);
    if (!memberId) throw new RequestError(401, "Sign in with Discord to continue.");
    const schedule = readSchedule();
    if (!schedule.members.some((member) => member.discordId === memberId)) {
      throw new RequestError(403, "This Discord account is not on Dewey’s member list.");
    }

    if (method === "GET" && path === "/api/club") {
      return sendJson(res, 200, bookClubView(schedule, memberId));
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
      if (compareSlots(slot, currentYearMonth()) < 0 || !updateBookPick(slot, pick.url, book?.title, book?.cover)) {
        throw new RequestError(409, "That assignment changed. Refresh the schedule and try again.");
      }
      return sendJson(res, 200, bookClubView(readSchedule(), memberId));
    }

    throw new RequestError(404, "Page not found.");
  }

  return createServer({ requestTimeout: 15_000 }, (req, res) => {
    void handle(req, res).catch((error) => {
      if (res.headersSent) {
        res.destroy();
        return;
      }
      if (error instanceof RequestError) return sendJson(res, error.status, { error: error.message });
      console.error("[dewey web]", error);
      sendJson(res, 500, { error: "Dewey could not complete the request. Try again." });
    });
  });
}

export function startWebServer(applicationId: string): void {
  try {
    const config = webConfig(applicationId);
    if (!config) return;
    const server = createWebServer(config);
    server.on("error", (error) => console.error("[dewey web] Could not start:", error.message));
    server.listen(config.port, "127.0.0.1", () => {
      console.log(`[dewey web] Listening on 127.0.0.1:${config.port}`);
    });
  } catch (error) {
    console.error("[dewey web] Could not start:", error);
  }
}
