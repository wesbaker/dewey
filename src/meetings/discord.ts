import { createHash } from "node:crypto";
import { escapeMarkdown } from "discord.js";
import { buildBookEmbed } from "../book-embed.js";
import { formatSlot } from "../types.js";
import { directions, monthKey } from "./planning.js";
import type { Meeting } from "./store.js";
import type { MeetingDiscord } from "./worker.js";

type Request = { body?: unknown; query?: URLSearchParams };
type DiscordRest = {
  get(route: `/${string}`, options?: Request): Promise<unknown>;
  post(route: `/${string}`, options?: Request): Promise<unknown>;
  patch(route: `/${string}`, options?: Request): Promise<unknown>;
};
export type DiscordMeetingConfig = { guild: string; channel: string; bot: string; role?: string; baseUrl: URL };

type DiscordPoll = {
  expiry: string;
  answers: { answer_id: number }[];
  results?: { is_finalized: boolean; answer_counts: { id: number; count: number }[] };
};
type Message = { id: string; author?: { id: string }; embeds?: { footer?: { text: string } }[]; poll?: DiscordPoll };
type Event = { id: string; status: number; description?: string; creator_id?: string };

function missing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "status" in error && error.status === 404;
}

function label(value: string, limit: number): string {
  let result = "";
  for (const char of value) {
    if ((result + char).length > limit) break;
    result += char;
  }
  return result;
}

function pollResult(message: Message) {
  if (!message.poll?.expiry || !message.poll.answers?.length) throw new Error("Discord did not return a poll.");
  return { messageId: message.id, closesAt: message.poll.expiry,
    answerIds: message.poll.answers.map(answer => answer.answer_id) };
}

function discordTime(start: string, style = "F") {
  return "<t:" + Math.floor(Date.parse(start) / 1000) + ":" + style + ">";
}

async function eventCover(url: string | undefined): Promise<string | undefined> {
  if (!url) return;
  try {
    const image = new URL(url);
    if (image.protocol !== "https:" || image.username || image.password || image.port ||
        !(image.hostname === "m.media-amazon.com" || image.hostname.endsWith(".goodreads.com") ||
          image.hostname.endsWith(".gr-assets.com"))) return;
    const response = await fetch(image, { redirect: "error", signal: AbortSignal.timeout(4000) });
    const mime = response.headers.get("content-type")?.split(";")[0];
    if (!response.ok || !response.body || !mime || !/^image\/(jpeg|png|gif|webp)$/.test(mime)) {
      await response.body?.cancel();
      return;
    }
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let size = 0;
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > 2_000_000) {
        await reader.cancel();
        return;
      }
      chunks.push(value);
    }
    if (size) return "data:" + mime + ";base64," + Buffer.concat(chunks).toString("base64");
  } catch {
    return undefined;
  }
}

export function discordMeetings(rest: DiscordRest, config: DiscordMeetingConfig): MeetingDiscord {
  const allowed = { parse: [] as string[] };
  const page = (meeting: Meeting) => new URL("/meetings/" + monthKey(meeting), config.baseUrl).href;
  const messageLink = (messageId: string) => "https://discord.com/channels/" +
    [config.guild, config.channel, messageId].join("/");
  const safe = (value: string | undefined, limit = 200) => label(escapeMarkdown(value ?? ""), limit);
  const nonceFor = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 24);

  async function findMessage(channel: string, key: string): Promise<Message | undefined> {
    const marker = "Dewey · " + nonceFor(key);
    let before: string | undefined;
    for (let index = 0; index < 5; index++) {
      const query = new URLSearchParams({ limit: "100" });
      if (before) query.set("before", before);
      const recent = await rest.get(`/channels/${channel}/messages`, { query }) as Message[];
      const previous = recent.find(message => message.author?.id === config.bot &&
        message.embeds?.some(embed => embed.footer?.text === marker));
      if (previous) return previous;
      if (recent.length < 100) return;
      before = recent.at(-1)?.id;
    }
    throw new Error("Could not safely reconcile a previous Discord send in recent history.");
  }

  async function send(channel: string, key: string, attempt: number, body: Record<string, unknown>): Promise<Message> {
    const messages = `/channels/${channel}/messages` as const;
    const nonce = nonceFor(key);
    const marker = "Dewey · " + nonce;
    if (attempt > 1) {
      const previous = await findMessage(channel, key);
      if (previous) return previous;
    }
    const [embed] = body.embeds as Record<string, unknown>[] | undefined ?? [];
    return await rest.post(messages, { body: {
      allowed_mentions: allowed, ...body, nonce, enforce_nonce: true,
      embeds: [{ ...embed, footer: { text: marker } }],
    } }) as Message;
  }

  return {
    async bookPick(slot, member, key, attempt) {
      const month = formatSlot(slot.year, slot.month);
      const embed = buildBookEmbed({ slot, member, label: month, embedTitle: "📚 Book Picked: " + month });
      if (slot.bookCoverUrl) embed.setThumbnail(slot.bookCoverUrl);
      await send(config.channel, key, attempt, { embeds: [embed.toJSON()] });
    },

    async findPoll(key) {
      const message = await findMessage(config.channel, key);
      if (message) return pollResult(message);
    },

    async deliveryMissing(meeting) {
      if (!meeting.announcementId || !meeting.eventId) return true;
      try {
        await Promise.all([
          rest.get(`/channels/${config.channel}/messages/${meeting.announcementId}`),
          rest.get(`/guilds/${config.guild}/scheduled-events/${meeting.eventId}`),
        ]);
        return false;
      } catch (error) {
        if (missing(error)) return true;
        throw error;
      }
    },

    async postPoll(meeting, poll, key, attempt) {
      const what = { restaurant: "Restaurant", time: "Date and time", combined: "Restaurant and time" }[poll.kind];
      const zone = meeting.votingPlan?.zone;
      const question = formatSlot(meeting.year, meeting.month) + " · " + what + (poll.kind !== "restaurant" && zone ? " (" + zone + ")" : "");
      const message = await send(config.channel, key, attempt, { poll: {
        question: { text: question }, duration: poll.hours, allow_multiselect: poll.multi, layout_type: 1,
        answers: poll.options.map((option, i) => ({
          poll_media: { text: (i + 1) + ". " + label(option, 55 - String(i + 1).length - 2) },
        })),
      } });
      return pollResult(message);
    },

    async readPoll(messageId, answerIds) {
      let message: Message;
      try { message = await rest.get(`/channels/${config.channel}/messages/${messageId}`) as Message; }
      catch (error) { if (missing(error)) return "missing"; throw error; }
      if (!message.poll) return "missing";
      const results = message.poll.results;
      if (!results) return { final: false };
      const votes = new Map(results.answer_counts.map(count => [count.id, count.count]));
      return { final: results.is_finalized, counts: answerIds.map(id => votes.get(id) ?? 0) };
    },

    async endPoll(messageId) {
      try { await rest.post(`/channels/${config.channel}/polls/${messageId}/expire`); }
      catch (error) {
        if (missing(error)) return;
        const message = await rest.get(`/channels/${config.channel}/messages/${messageId}`) as Message;
        if (message.poll && Date.parse(message.poll.expiry) <= Date.now()) return;
        throw error;
      }
    },

    async announcement(meeting, context, kind, key, attempt) {
      const role = config.role;
      const mention = role ? "<@&" + role + "> " : "";
      const clubMentions = role ? { parse: [], roles: [role] } : allowed;
      const month = formatSlot(meeting.year, meeting.month);
      const url = page(meeting);
      if (kind === "polls") {
        const links = meeting.polls.flatMap(poll => poll.messageId && poll.closesAt ?
          ["[" + { restaurant: "Restaurant", time: "Date and time", combined: "Restaurant and time" }[poll.kind] +
           "](" + messageLink(poll.messageId) + ") closes " + discordTime(poll.closesAt, "R")] : []);
        return (await send(config.channel, key, attempt, {
          content: mention + "**Voting is open for " + month + "**\n" + links.join("\n") + "\n[Dewey](" + url + ")",
          allowed_mentions: clubMentions,
        })).id;
      }
      const meetingDetails = meeting.confirmed;
      if (!meetingDetails) throw new Error("Missing confirmed meeting.");
      if (kind === "change" || kind === "cancel") {
        const message = kind === "change" ? "Meeting rescheduled to " + discordTime(meetingDetails.start) +
          ". Please RSVP again." : "Meeting cancelled.";
        return (await send(config.channel, key, attempt, {
          content: mention + "**" + month + " Book Club**\n" + message + "\n[Dewey](" + url + ")",
          allowed_mentions: clubMentions,
        })).id;
      }

      const content = [
        "**" + month + " Book Club" + (meeting.cancelled ? " · Cancelled" : "") + "**",
        context.title && safe(context.title) + (context.author ? " · " + safe(context.author) : ""),
        context.picker && "Picker: " + safe(context.picker),
        discordTime(meetingDetails.start),
        safe(meetingDetails.restaurant.name), safe(meetingDetails.restaurant.address),
        "<" + directions(meetingDetails.restaurant).preferred + ">",
        safe(meetingDetails.notes, 660),
        "[Dewey](" + url + ")",
      ].filter(Boolean).join("\n");
      const components = meeting.cancelled ? [] : [{
        type: 1, components: (["yes", "no"] as const).map(response => ({
          type: 2, label: response === "yes" ? "Yes" : "No", style: response === "yes" ? 3 : 2,
          custom_id: ["dewey-rsvp", monthKey(meeting), meeting.attendanceRevision, response].join(":"),
        })),
      }];
      const embed = context.cover ? [{ thumbnail: { url: context.cover } }] : [];
      const body = { content: label(content, 2000), components, embeds: embed, allowed_mentions: allowed };
      const canonicalKey = "meeting:" + monthKey(meeting) + ":" + (meeting.announcementId ?? "initial");
      const patch = (id: string) => rest.patch(`/channels/${config.channel}/messages/${id}`, {
        body: { ...body, embeds: [{ ...embed[0], footer: { text: "Dewey · " + nonceFor(canonicalKey) } }] },
      }) as Promise<Message>;
      if (meeting.announcementId) {
        try {
          return (await patch(meeting.announcementId)).id;
        } catch (error) { if (!missing(error)) throw error; }
      }
      if (meeting.announcementStarted || attempt > 1) {
        const recovered = await findMessage(config.channel, canonicalKey);
        if (recovered) return (await patch(recovered.id)).id;
      }
      if (meeting.cancelled) return meeting.announcementId ?? "";
      const first = !meeting.announcementId;
      const message = await send(config.channel, canonicalKey, 1, {
        ...body, content: first ? label(mention + content, 2000) : body.content,
        allowed_mentions: first ? clubMentions : allowed,
      });
      if (first) return message.id;
      return (await patch(message.id)).id;
    },

    async event(meeting, context) {
      const details = meeting.confirmed;
      if (!details) return;
      const route = `/guilds/${config.guild}/scheduled-events` as const;
      const url = page(meeting);
      const events = await rest.get(route) as Event[];
      const existing = events.find(event => event.id === meeting.eventId) ??
        events.find(event => event.creator_id === config.bot && event.status === 1 &&
          event.description?.split("\n").includes(url));
      if (meeting.cancelled) {
        if (existing?.status === 1) await rest.patch(`${route}/${existing.id}`, { body: { status: 4 } });
        if (existing?.status === 2) await rest.patch(`${route}/${existing.id}`, { body: { status: 3 } });
        return existing?.id;
      }
      if (Date.parse(details.start) <= Date.now()) return existing?.id;
      const cover = await eventCover(context.cover);
      const book = [context.title, context.author].filter(Boolean).join(" · ");
      const name = "Book Club · " + (context.title || formatSlot(meeting.year, meeting.month));
      const body = {
        name: label(name, 100), privacy_level: 2, entity_type: 3,
        entity_metadata: { location: label([details.restaurant.name, details.restaurant.address].filter(Boolean).join(", "), 100) },
        scheduled_start_time: details.start,
        scheduled_end_time: new Date(Date.parse(details.start) + details.duration * 60_000).toISOString(),
        description: [url, book, context.picker && "Picker: " + context.picker,
          directions(details.restaurant).preferred, details.notes].filter(Boolean).join("\n").slice(0, 1000),
        ...(cover && { image: cover }),
      };
      if (existing?.status === 2) await rest.patch(`${route}/${existing.id}`, { body: { status: 3 } });
      return ((existing?.status === 1
        ? await rest.patch(`${route}/${existing.id}`, { body })
        : await rest.post(route, { body })) as Event).id;
    },

    async notify(userId, text, key, attempt) {
      const channel = await rest.post("/users/@me/channels", { body: { recipient_id: userId } }) as { id: string };
      const match = /^(20\d\d-\d\d):/.exec(key);
      await send(channel.id, key, attempt, {
        content: text + (match ? "\n" + new URL("/meetings/" + match[1], config.baseUrl).href : ""),
      });
    },
  };
}
