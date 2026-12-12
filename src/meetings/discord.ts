import { createHash } from "node:crypto";
import { escapeMarkdown, MessageFlags } from "discord.js";
import { buildBookEmbed } from "../book-embed.js";
import { withDataStore } from "../data.js";
import { formatSlot } from "../types.js";
import { displayPollOptions, monthKey } from "./planning.js";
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
type Message = {
  id: string;
  author?: { id: string };
  content?: string;
  timestamp?: string;
  embeds?: { footer?: { text: string } }[];
  components?: { components?: { custom_id?: string }[] }[];
  poll?: DiscordPoll;
};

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

function meetingDateTime(start: string, zone: string): string {
  return new Intl.DateTimeFormat("en-US", {
    timeZone: zone, dateStyle: "full", timeStyle: "short",
  }).format(new Date(start));
}

export function discordMeetings(rest: DiscordRest, config: DiscordMeetingConfig): MeetingDiscord {
  const allowed = { parse: [] as string[] };
  const page = (meeting: Meeting) => new URL("/meetings/" + monthKey(meeting), config.baseUrl).href;
  const safe = (value: string | undefined, limit = 200) => label(escapeMarkdown(value ?? ""), limit);
  const nonceFor = (key: string) => createHash("sha256").update(key).digest("hex").slice(0, 24);

  async function findMessage(channel: string, key: string, matches?: (message: Message) => boolean): Promise<Message | undefined> {
    const nonce = nonceFor(key);
    const marker = "Dewey · " + nonce;
    const first = withDataStore(db => db.prepare("SELECT started_at FROM meeting_sends WHERE nonce = ?").get(nonce));
    // Allow for clock skew. Older jobs without a timestamp still require full reconciliation.
    const cutoff = Number(first?.started_at) - 60_000;
    let before: string | undefined;
    for (let index = 0; index < 5; index++) {
      const query = new URLSearchParams({ limit: "100" });
      if (before) query.set("before", before);
      const recent = await rest.get(`/channels/${channel}/messages`, { query }) as Message[];
      const previous = recent.find(message => message.author?.id === config.bot &&
        (message.embeds?.some(embed => embed.footer?.text === marker) ||
          (message.poll && message.content?.endsWith("#poll-" + nonce + ">)")) || matches?.(message)));
      if (previous) return previous;
      if (recent.length < 100 || Date.parse(recent.at(-1)?.timestamp ?? "") < cutoff) return;
      before = recent.at(-1)?.id;
    }
    throw new Error("Could not safely reconcile a previous Discord send in recent history.");
  }

  async function send(channel: string, key: string, attempt: number, body: Record<string, unknown>,
    matches?: (message: Message) => boolean): Promise<Message> {
    const messages = `/channels/${channel}/messages` as const;
    const nonce = nonceFor(key);
    const marker = "Dewey · " + nonce;
    if (attempt > 1) {
      const previous = await findMessage(channel, key, matches);
      if (previous) return previous;
    }
    const [embed] = body.embeds as Record<string, unknown>[] | undefined ?? [];
    if (attempt === 1) {
      withDataStore(db => db.prepare("INSERT OR IGNORE INTO meeting_sends (nonce, started_at) VALUES (?, ?)")
        .run(nonce, Date.now()));
    }
    return await rest.post(messages, { body: {
      allowed_mentions: allowed, ...body, nonce, enforce_nonce: true,
      ...(!body.poll && !matches && { embeds: [{ ...embed, footer: { text: marker } }] }),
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

    async announcementMissing(meeting) {
      if (!meeting.announcementId) return true;
      try {
        await rest.get(`/channels/${config.channel}/messages/${meeting.announcementId}`);
        return false;
      } catch (error) {
        if (missing(error)) return true;
        throw error;
      }
    },

    async postPoll(meeting, poll, key, attempt) {
      const what = { restaurant: "Restaurant", time: "Meeting dates", combined: "Restaurant and date" }[poll.kind];
      const question = formatSlot(meeting.year, meeting.month) + " · " + what;
      const options = displayPollOptions(poll.kind, poll.options);
      const message = await send(config.channel, key, attempt, {
        content: "[Dewey](<" + page(meeting) + "#poll-" + nonceFor(key) + ">)",
        flags: MessageFlags.SuppressEmbeds,
        poll: {
          question: { text: question }, duration: poll.hours, allow_multiselect: poll.multi, layout_type: 1,
          answers: options.map(option => ({ poll_media: { text: label(option, 55) } })),
        },
      });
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
      const meetingDetails = meeting.confirmed;
      if (!meetingDetails) throw new Error("Meeting details are unavailable.");
      const dateTime = meetingDateTime(meetingDetails.start, meetingDetails.zone);
      if (kind === "change" || kind === "cancel") {
        const announcement = "https://discord.com/channels/" + [config.guild, config.channel, meeting.announcementId].join("/");
        const message = kind === "change" ? "Updated meeting date: " + dateTime +
          "\n[RSVP for the updated meeting](" + announcement + ")" : "Meeting cancelled.";
        const content = mention + "**" + month + " Book Club**\n" + message;
        return (await send(config.channel, key, attempt, {
          content, allowed_mentions: clubMentions, flags: MessageFlags.SuppressEmbeds,
        }, previous => previous.content === content &&
          (!meeting.updatedAt || Date.parse(previous.timestamp ?? "") >= Date.parse(meeting.updatedAt)))).id;
      }

      const content = [
        "**" + month + " Book Club" + (meeting.cancelled ? " · Cancelled" : "") + "**",
        context.title && safe(context.title) + (context.author ? " · " + safe(context.author) : ""),
        context.picker && "Picker: " + safe(context.picker),
        dateTime,
        safe(meetingDetails.restaurant.name), safe(meetingDetails.restaurant.address),
        safe(meetingDetails.notes, 660),
      ].filter(Boolean).join("\n");
      const canonicalKey = "meeting:" + monthKey(meeting) + ":" + (meeting.announcementId ?? "initial");
      const nonce = nonceFor(canonicalKey);
      const matches = (message: Message) => !!message.components?.some(row => row.components?.some(component =>
        component.custom_id?.startsWith("dewey-rsvp:" + monthKey(meeting) + ":") &&
        component.custom_id.endsWith(":" + nonce)));
      const components = meeting.cancelled ? [] : [{
        type: 1, components: (["yes", "no"] as const).map(response => ({
          type: 2, label: response === "yes" ? "Attending" : "Not attending", style: response === "yes" ? 3 : 2,
          custom_id: ["dewey-rsvp", monthKey(meeting), meeting.attendanceRevision, response, nonce].join(":"),
        })),
      }];
      const embed = context.cover ? [{ thumbnail: { url: context.cover } }] : [];
      const body = { content: label(content, 2000), components, embeds: embed, allowed_mentions: allowed };
      const patch = (id: string) => rest.patch(`/channels/${config.channel}/messages/${id}`, {
        body,
      }) as Promise<Message>;
      if (meeting.announcementId) {
        try {
          return (await patch(meeting.announcementId)).id;
        } catch (error) { if (!missing(error)) throw error; }
      }
      if (meeting.announcementStarted || attempt > 1) {
        const recovered = await findMessage(config.channel, canonicalKey, matches);
        if (recovered) return (await patch(recovered.id)).id;
      }
      if (meeting.cancelled) return meeting.announcementId ?? "";
      const first = !meeting.announcementId;
      const message = await send(config.channel, canonicalKey, 1, {
        ...body, content: first ? label(mention + content, 2000) : body.content,
        allowed_mentions: first ? clubMentions : allowed,
      }, matches);
      if (first) return message.id;
      return (await patch(message.id)).id;
    },

    async remindHost(meeting, pickerId, attending, key, attempt) {
      const details = meeting.confirmed;
      if (!details) throw new Error("Meeting details are unavailable.");
      const heading = "**" + formatSlot(meeting.year, meeting.month) + " Book Club reminder**\n" +
        meetingDateTime(details.start, details.zone) + "\n";
      const count = attending === 1 ? "1 person has RSVP’d" : attending + " people have RSVP’d";
      await send(config.channel, key, attempt, {
        content: heading + "<@" + pickerId + ">, " + count + " **Attending**.",
        allowed_mentions: { parse: [], users: [pickerId] },
      }, previous => previous.content?.startsWith(heading) === true);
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
