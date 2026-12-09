import { createHash, randomBytes } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { withDataStore } from "../data.js";

const SESSION_SECONDS = 7 * 24 * 60 * 60;
const STATE_SECONDS = 10 * 60;

export interface WebConfig {
  baseUrl: URL;
  port: number;
  applicationId: string;
  clientSecret: string;
  guildId?: string;
  meetingChannelId?: string;
  calendarToken?: string;
  isAdmin?: (memberId: string) => boolean | Promise<boolean>;
}

export function webConfig(applicationId: string): WebConfig | undefined {
  const rawUrl = process.env.WEB_PUBLIC_URL?.trim();
  if (!rawUrl) return;
  const baseUrl = new URL(rawUrl);
  if (
    (baseUrl.protocol !== "https:" &&
      !(baseUrl.protocol === "http:" && baseUrl.hostname === "127.0.0.1")) ||
    baseUrl.pathname !== "/" || baseUrl.search || baseUrl.hash ||
    baseUrl.username || baseUrl.password
  ) throw new Error("WEB_PUBLIC_URL must be an HTTPS origin or an HTTP loopback origin");
  const port = Number(process.env.WEB_PORT ?? 30002);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    throw new Error("WEB_PORT must be a valid TCP port");
  }
  const clientSecret = process.env.DISCORD_CLIENT_SECRET?.trim();
  if (!clientSecret) throw new Error("DISCORD_CLIENT_SECRET is required for the web app");
  return { baseUrl, port, applicationId, clientSecret };
}

function randomToken(): string {
  return randomBytes(32).toString("base64url");
}

function tokenHash(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

type Cookie = "session" | "state" | "return";

export function webAuth(config: WebConfig) {
  const secure = config.baseUrl.protocol === "https:";
  const redirectUri = new URL("/auth/discord/callback", config.baseUrl).href;
  const cookieName = (key: Cookie) => `${secure ? "__Host-" : ""}dewey_${key}`;

  function readCookie(req: IncomingMessage, key: Cookie): string | undefined {
    const prefix = cookieName(key) + "=";
    const value = req.headers.cookie?.split(";").map((part) => part.trim())
      .find((part) => part.startsWith(prefix))?.slice(prefix.length);
    if (value && (key === "return" ? /^20\d\d-(0[1-9]|1[0-2])$/.test(value) : /^[\w-]{43}$/.test(value))) return value;
  }

  function setCookie(res: ServerResponse, key: Cookie, value: string, maxAge: number): void {
    res.appendHeader("Set-Cookie",
      `${cookieName(key)}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`
    );
  }

  return {
    login(res: ServerResponse, target?: string): string {
      const state = randomToken();
      setCookie(res, "state", state, STATE_SECONDS);
      setCookie(res, "return", target ?? "", target ? STATE_SECONDS : 0);
      const url = new URL("https://discord.com/oauth2/authorize");
      url.search = new URLSearchParams({
        client_id: config.applicationId, redirect_uri: redirectUri,
        scope: "identify", response_type: "code", state,
      }).toString();
      return url.href;
    },

    async identify(req: IncomingMessage, res: ServerResponse, url: URL): Promise<string | undefined> {
      const state = readCookie(req, "state");
      const code = url.searchParams.get("code");
      setCookie(res, "state", "", 0);
      if (!state || state !== url.searchParams.get("state") || !code) return;

      const signal = AbortSignal.timeout(10_000);
      const response = await fetch("https://discord.com/api/v10/oauth2/token", {
        method: "POST", signal, redirect: "error",
        body: new URLSearchParams({
          client_id: config.applicationId, client_secret: config.clientSecret,
          grant_type: "authorization_code", redirect_uri: redirectUri, code,
        }),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return;
      }
      const { access_token: token } = await response.json() as { access_token?: string };
      if (!token) return;
      const profile = await fetch("https://discord.com/api/v10/users/@me", {
        headers: { Authorization: `Bearer ${token}` }, signal, redirect: "error",
      });
      if (!profile.ok) {
        await profile.body?.cancel();
        return;
      }
      const { id } = await profile.json() as { id?: string };
      if (id && /^\d+$/.test(id)) return id;
    },

    takeReturn(req: IncomingMessage, res: ServerResponse): string {
      const month = readCookie(req, "return");
      setCookie(res, "return", "", 0);
      return month ? "/meetings/" + month : "/";
    },

    start(req: IncomingMessage, res: ServerResponse, memberId: string): void {
      const token = randomToken();
      const previous = readCookie(req, "session");
      const now = Date.now();
      withDataStore((db) => {
        db.prepare("DELETE FROM web_sessions WHERE expires_at <= ? OR token_hash = ?")
          .run(now, previous ? tokenHash(previous) : "");
        db.prepare("INSERT INTO web_sessions (token_hash, member_id, expires_at) VALUES (?, ?, ?)")
          .run(tokenHash(token), memberId, now + SESSION_SECONDS * 1000);
      });
      setCookie(res, "session", token, SESSION_SECONDS);
    },

    memberId(req: IncomingMessage): string | undefined {
      const token = readCookie(req, "session");
      if (!token) return;
      return withDataStore((db) => {
        const row = db.prepare("SELECT member_id FROM web_sessions WHERE token_hash = ? AND expires_at > ?")
          .get(tokenHash(token), Date.now()) as { member_id: string } | undefined;
        return row?.member_id;
      });
    },

    logout(req: IncomingMessage, res: ServerResponse): void {
      const token = readCookie(req, "session");
      if (token) withDataStore((db) => {
        db.prepare("DELETE FROM web_sessions WHERE token_hash = ?").run(tokenHash(token));
      });
      setCookie(res, "session", "", 0);
    },
  };
}
