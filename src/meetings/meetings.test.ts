import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { withDataStore, writeSchedule } from "../data.js";
import { meetingTime, parsePlan, planPolls, pollWinner } from "./planning.js";
import { getMeeting, recordRsvp, saveMeeting, updateMeeting } from "./store.js";
import { calendar } from "./calendar.js";

const month = { year: 2027, month: 1 };
const now = new Date("2026-12-08T20:00:00Z");
const when = { local: "2027-01-10T19:00" };
const later = { local: "2027-01-11T18:00" };
const restaurant = { name: "Club Diner", address: "100 Main Street" };
const plan = { restaurants: [restaurant], times: [when] };
const picker = { id: "111", admin: false };
let directory: string;

function setup(owner = "111") {
  writeSchedule({
    members: [{ discordId: "111", name: "Alice" }, { discordId: "222", name: "Bob" }],
    rotation: [{ ...month, memberId: owner, pin: false }],
    exclusions: [],
  });
}

beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), "dewey-meeting-"));
  vi.stubEnv("DEWEY_DATA_DIR", directory);
  setup();
});

afterEach(() => {
  vi.unstubAllEnvs();
  rmSync(directory, { recursive: true, force: true });
});

it("requires only the necessary polls and supports dependent options", () => {
  expect(planPolls(parsePlan(plan))).toEqual([]);
  expect(planPolls(parsePlan({ ...plan, times: [when, later] })).map(({ kind, multi }) => [kind, multi]))
    .toEqual([["time", true]]);
  const restaurants = [restaurant, { name: "Second Diner" }];
  expect(planPolls(parsePlan({ ...plan, restaurants })).map(({ kind }) => kind)).toEqual(["restaurant"]);
  const paired = planPolls(parsePlan({ restaurants, times: [when, later], pollHours: 36 }));
  expect(paired.map(({ kind, hours }) => [kind, hours])).toEqual([["restaurant", 36], ["time", 36]]);
  expect(planPolls(parsePlan({ combinations: [
    { restaurant, time: when }, { restaurant: restaurants[1], time: later },
  ] })).map(({ kind, options }) => [kind, options.length])).toEqual([["combined", 2]]);
});

it("defaults both separate ballots to multiple choices for three days", () => {
  const restaurants = [restaurant, { name: "Second Diner" }];
  const times = [when, later];
  const defaults = parsePlan({ restaurants, times });
  expect(defaults.duration).toBe(120);
  expect(planPolls(defaults).map(({ hours, multi }) => [hours, multi])).toEqual([[72, true], [72, true]]);
  const advanced = parsePlan({ restaurants, times, pollDays: 7, restaurantMulti: false });
  expect(planPolls(advanced).map(({ hours, multi }) => [hours, multi])).toEqual([[168, false], [168, true]]);
  expect(() => parsePlan({ restaurants, times, pollDays: 5 })).toThrow(/3 or 7 days/);
});

it("uses one local time for all proposed meeting dates", () => {
  const shared = parsePlan({
    restaurants: [restaurant], dates: [{ day: "2027-01-10" }, { day: "2027-01-11" }], time: "18:30",
  });
  expect(shared.times.map(({ local }) => local)).toEqual(["2027-01-10T18:30", "2027-01-11T18:30"]);
  expect(planPolls(shared).map(({ kind }) => kind)).toEqual(["time"]);
  expect(planPolls(shared)[0].options).toEqual(["Sunday, January 10th", "Monday, January 11th"]);
  expect(() => parsePlan({ restaurants: [restaurant], dates: [{ day: "2027-01-10" }], time: "" }))
    .toThrow(/date and time/);
});

it("publishes date options chronologically and keeps overrides aligned with the dates", () => {
  const saved = saveMeeting(month, picker, 0, "publish", { ...plan, times: [later, when] }, now);
  expect(saved.polls[0].options).toEqual(["Sunday, January 10th at 7:00 PM", "Monday, January 11th at 6:00 PM"]);
  const resolved = updateMeeting(month, picker, saved.revision, {
    action: "resolve", pollId: saved.polls[0].id, selected: 0,
  }, now);
  expect(resolved.confirmed?.start).toBe("2027-01-11T00:00:00.000Z");
});

it("publishes dependent options chronologically without separating dates from restaurants", () => {
  const saved = saveMeeting(month, picker, 0, "publish", { combinations: [
    { restaurant: { name: "Later Diner" }, time: later }, { restaurant, time: when },
  ] }, now);
  expect(saved.polls[0].options.map(option => option.split(" · ")[1])).toEqual(["Club Diner", "Later Diner"]);
});

it("sorts an existing poll for display without changing vote counts or override values", async () => {
  const { meetingView } = await import("../web/meetings.js");
  const { readSchedule } = await import("../data.js");
  const saved = saveMeeting(month, picker, 0, "publish", { ...plan, times: [when, later] }, now);
  saved.votingPlan!.times.reverse();
  const poll = saved.polls[0];
  poll.options.reverse();
  poll.counts = [3, 1];
  poll.selected = 0;
  const view = meetingView({ baseUrl: new URL("https://club.example"), port: 3000,
    applicationId: "1", clientSecret: "test" }, readSchedule(), [saved], month, picker.id, true);
  expect(view?.meeting.polls[0]).toMatchObject({
    options: ["Sunday, January 10th at 7:00 PM", "Monday, January 11th at 6:00 PM"],
    counts: [1, 3], candidateIndexes: [1, 0], selected: 0,
  });
});

it("requires an explicit choice for DST folds and rejects nonexistent local times", () => {
  expect(() => meetingTime("2027-03-14T02:15", "America/New_York")).toThrow(/does not exist/i);
  expect(() => meetingTime("2027-11-07T01:30", "America/New_York")).toThrow(/occurs twice/i);
  expect(meetingTime("2027-11-07T01:30", "America/New_York", "earlier")).toBe("2027-11-07T05:30:00.000Z");
  expect(meetingTime("2027-11-07T01:30", "America/New_York", "later")).toBe("2027-11-07T06:30:00.000Z");
});

it("rejects duplicate choices and unsupported directions", () => {
  expect(() => parsePlan({ ...plan, times: [when, when] })).toThrow(/duplicate/i);
  expect(() => parsePlan({ ...plan, restaurants: [{ name: "Test", mapUrl: "javascript:alert(1)" }] })).toThrow(/map/i);
});

it("confirms without a book and keeps the plan attached to the reading month after a swap", () => {
  const saved = saveMeeting(month, picker, 0, "publish", plan, now);
  expect(saved.confirmed).toMatchObject({ start: "2027-01-11T00:00:00.000Z", duration: 120, restaurant });
  setup("222");
  expect(getMeeting(month)?.confirmed).toEqual(saved.confirmed);
  expect(() => saveMeeting(month, picker, saved.revision, "draft", plan, now)).toThrow(/picker/i);
  expect(() => saveMeeting(month, { id: "222", admin: false }, 0, "draft", plan, now)).toThrow(/changed/i);
});

it("keeps earlier confirmed logistics live while the picker saves a replacement draft", () => {
  const first = saveMeeting(month, picker, 0, "publish", plan, now);
  const draft = saveMeeting(month, picker, first.revision, "draft", { ...plan, times: [later] }, now);
  expect(draft.confirmed).toEqual(first.confirmed);
  expect(draft.plan?.times[0].local).toBe(later.local);
});

it("accepts one editable response from a recognized member and invalidates it on reschedule", () => {
  const first = saveMeeting(month, picker, 0, "publish", plan, now);
  expect(() => recordRsvp(month, "333", first.attendanceRevision, "yes")).toThrow(/member/i);
  recordRsvp(month, "222", first.attendanceRevision, "yes");
  recordRsvp(month, "222", first.attendanceRevision, "no");
  expect(getMeeting(month)?.responses).toEqual({ "222": "no" });
  const second = saveMeeting(month, picker, first.revision, "publish", { ...plan, times: [later] }, now);
  expect(second.responses).toEqual({});
  expect(() => recordRsvp(month, "222", first.attendanceRevision, "yes")).toThrow(/changed/i);
});

it("chooses only a unique positive winner from a finalized tally", () => {
  expect(pollWinner([3, 2, 1])).toBe(0);
  expect(pollWinner([2, 0, 2])).toBeUndefined();
  expect(pollWinner([0, 0])).toBeUndefined();
});

it("preserves calendar identity and emits a cancellation revision", () => {
  const meeting = saveMeeting(month, picker, 0, "publish", { ...plan, notes: "Read chapters 2, 3" }, now);
  const entry = { meeting: { ...meeting, announcementId: "3", eventId: "old" }, picker: "Alice", bookTitle: "A Book" };
  const source = { baseUrl: new URL("https://club.example"), guildId: "1", meetingChannelId: "2" };
  const published = calendar([entry], source);
  expect(published).toContain("UID:dewey-2027-01@club.example\r\n");
  expect(published).toContain("DTSTART:20270111T000000Z\r\n");
  expect(published).toContain("Read chapters 2\\, 3");
  expect(published.replaceAll("\r\n ", "")).toContain("https://discord.com/channels/1/2/3");
  expect(published.replaceAll("\r\n ", "")).not.toContain("https://discord.com/events/");
  const cancelled = updateMeeting(month, picker, meeting.revision, { action: "cancel" }, now);
  const removed = calendar([{ ...entry, meeting: cancelled }], source);
  expect(removed).toContain("UID:dewey-2027-01@club.example\r\n");
  expect(removed).toContain("SEQUENCE:2\r\n");
  expect(removed).toContain("STATUS:CANCELLED\r\n");
});

it("waits for both Discord final tallies and posts only one confirmation across worker restarts", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const fake = {
    postPoll: vi.fn(async (_meeting, poll) => ({
      messageId: poll.kind, answerIds: [11, 32],
      closesAt: poll.kind === "restaurant" ? "2026-12-11T20:00:00Z" : "2026-12-11T20:00:02Z",
    })),
    readPoll: vi.fn(async (messageId: string) => ({
      counts: messageId === "restaurant" ? [1, 3] : [2, 1],
      final: messageId === "restaurant",
    })),
    endPoll: vi.fn(),
    announcement: vi.fn(async (_meeting, _context, _kind: string) => "announcement"),
    event: vi.fn(async () => "event"),
    notify: vi.fn(),
  };
  saveMeeting(month, picker, 0, "publish", {
    restaurants: [restaurant, { name: "Second Diner" }], times: [when, later],
  }, now);
  await runMeetingWorker(fake, now);
  expect(fake.postPoll).toHaveBeenCalledTimes(2);
  await runMeetingWorker(fake, new Date("2026-12-11T20:00:03Z"));
  expect(getMeeting(month)?.confirmed).toBeUndefined();
  expect(getMeeting(month)?.polls[0]).toMatchObject({ selected: 1, final: true });
  fake.readPoll.mockResolvedValue({ counts: [2, 1], final: true });
  await runMeetingWorker(fake, new Date("2026-12-11T20:01:00Z"));
  expect(getMeeting(month)?.confirmed?.restaurant.name).toBe("Second Diner");
  await runMeetingWorker(fake, new Date("2026-12-11T20:02:00Z"));
  expect(fake.announcement.mock.calls.filter(args => args[2] === "meeting")).toHaveLength(1);
  expect(fake.event).not.toHaveBeenCalled();
  expect(fake.endPoll).not.toHaveBeenCalled();
});

it("posts native polls and maps Discord's returned answer IDs and finalized counts", async () => {
  const { discordMeetings } = await import("./discord.js");
  const rest = {
    post: vi.fn(async (_route: string, _options: unknown) => ({ id: "456", poll: {
      expiry: "2026-12-11T20:01:00Z", answers: [{ answer_id: 8 }, { answer_id: 21 }],
    } })),
    get: vi.fn(async (_route: string): Promise<unknown> => ({ id: "456", poll: {
      results: { is_finalized: true, answer_counts: [{ id: 21, count: 6 }] },
    } })),
    patch: vi.fn(),
  };
  const meeting = saveMeeting(month, picker, 0, "publish", {
    ...plan, times: undefined, dates: [{ day: "2027-01-10", fold: "earlier" }, { day: "2027-01-11", fold: "earlier" }], time: "18:00",
  }, now);
  const discord = discordMeetings(rest, { channel: "123", guild: "321", bot: "1", baseUrl: new URL("https://club.example") });
  const published = await discord.postPoll(meeting, meeting.polls[0], "poll-key", 1);
  expect(published).toEqual({ messageId: "456", answerIds: [8, 21], closesAt: "2026-12-11T20:01:00Z" });
  expect(rest.post).toHaveBeenCalledWith("/channels/123/messages", { body: expect.objectContaining({
    enforce_nonce: true, poll: expect.objectContaining({ duration: 72, allow_multiselect: true,
      question: { text: "January 2027 · Meeting dates" },
      answers: ["Sunday, January 10th", "Monday, January 11th"].map(text => ({ poll_media: { text } })),
    }),
  }) });
  expect(rest.post.mock.calls[0][1]).toEqual({ body: expect.not.objectContaining({ embeds: expect.anything() }) });
  expect(await discord.readPoll("456", [8, 21])).toEqual({ counts: [0, 6], final: true });
  const { body } = rest.post.mock.calls[0][1] as { body: { content: string } };
  rest.get.mockResolvedValueOnce([{
    id: "456", content: body.content, author: { id: "1" },
    poll: { expiry: published.closesAt, answers: [{ answer_id: 8 }, { answer_id: 21 }] },
  }]);
  expect(await discord.postPoll(meeting, meeting.polls[0], "poll-key", 2)).toEqual(published);
  expect(rest.post).toHaveBeenCalledTimes(1);
});

it("fetches the final tally after closing early without waiting for the next scheduled read", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const discord = {
    postPoll: vi.fn(async () => ({ messageId: "poll", answerIds: [1, 2], closesAt: "2026-12-11T20:00:00Z" })),
    readPoll: vi.fn().mockResolvedValueOnce({ counts: [1, 0], final: false })
      .mockResolvedValue({ counts: [1, 2], final: true }),
    endPoll: vi.fn(), notify: vi.fn(), announcement: vi.fn(async () => "announcement"),
  };
  saveMeeting(month, picker, 0, "publish", { ...plan, times: [when, later] }, now);
  await runMeetingWorker(discord, now);
  await runMeetingWorker(discord, new Date(now.getTime() + 5_000));
  expect(discord.readPoll).toHaveBeenCalledTimes(1);
  const meeting = getMeeting(month)!;
  const closed = new Date(now.getTime() + 10_000);
  updateMeeting(month, picker, meeting.revision, { action: "close", pollId: meeting.polls[0].id }, closed);
  await runMeetingWorker(discord, closed);
  expect(discord.endPoll).toHaveBeenCalledWith("poll");
  expect(getMeeting(month)?.polls[0]).toMatchObject({ state: "resolved", selected: 1, counts: [1, 2] });
});

it("does not post the date poll before the restaurant poll has been delivered", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const discord = {
    postPoll: vi.fn<(typeof fakePost)>()
      .mockRejectedValueOnce(new Error("Restaurant poll delayed"))
      .mockImplementation(fakePost),
    readPoll: vi.fn().mockResolvedValue({ final: false }), endPoll: vi.fn(),
    announcement: vi.fn(), notify: vi.fn(),
  };
  async function fakePost(_meeting: unknown, poll: { kind: string }) {
    return { messageId: poll.kind, answerIds: [11, 32], closesAt: "2026-12-11T20:01:00Z" };
  }
  saveMeeting(month, picker, 0, "publish", {
    restaurants: [restaurant, { name: "Second Diner" }], times: [when, later],
  }, now);
  await runMeetingWorker(discord, now);
  expect(discord.postPoll.mock.calls.map(([, poll]) => poll.kind)).toEqual(["restaurant"]);
  await runMeetingWorker(discord, new Date(now.getTime() + 60_000));
  expect(discord.postPoll.mock.calls.map(([, poll]) => poll.kind)).toEqual(["restaurant", "restaurant", "time"]);
});

it.each([[1, 1], [0, 0]])("DMs the picker for a tally of %s and %s, then announces their decision", async (a, b) => {
  const { runMeetingWorker } = await import("./worker.js");
  const discord = {
    postPoll: vi.fn(async () => ({ messageId: "poll", answerIds: [1, 2], closesAt: "2026-12-11T20:00:00Z" })),
    readPoll: vi.fn().mockResolvedValue({ counts: [a, b], final: true }),
    endPoll: vi.fn(), notify: vi.fn(),
    announcement: vi.fn(async (_meeting, _context, _kind: string) => "announcement"),
  };
  saveMeeting(month, picker, 0, "publish", { ...plan, times: [when, later] }, now);
  await runMeetingWorker(discord, now);
  const closed = new Date("2026-12-11T20:00:01Z");
  await runMeetingWorker(discord, closed);
  const saved = getMeeting(month)!;
  expect(saved.confirmed).toBeUndefined();
  expect(discord.notify).toHaveBeenCalledWith("111", expect.stringContaining("needs your decision"), expect.any(String), 1);
  expect(discord.announcement).not.toHaveBeenCalled();
  expect(() => saveMeeting(month, picker, saved.revision, "publish", plan, closed)).toThrow(/cancel voting/i);
  updateMeeting(month, picker, saved.revision, { action: "resolve", pollId: saved.polls[0].id, selected: 0 }, closed);
  await runMeetingWorker(discord, closed);
  expect(discord.announcement.mock.calls.map(call => call[2])).toEqual(["meeting"]);
});

it("searches Places without saving result text and limits the persistent upstream request budget", async () => {
  const { searchRestaurants } = await import("./restaurants.js");
  const fetcher = vi.fn(async (_url: string | URL | Request, _request?: RequestInit) => Response.json({
    places: [{ id: "place1", displayName: { text: "Club Diner" }, formattedAddress: "100 Main Street" }],
  }));
  const options = { apiKey: "private-test-key", area: "Fredericksburg, Virginia", dailyLimit: 1 };
  const found = await searchRestaurants("Club Diner", options, now, fetcher);
  expect(found.strong).toMatchObject({ id: "place1", address: "100 Main Street" });
  await expect(searchRestaurants("Another", options, now, fetcher)).rejects.toMatchObject({ status: 429 });
  expect(fetcher).toHaveBeenCalledTimes(1);
  expect(JSON.parse(fetcher.mock.calls[0][1]?.body as string).textQuery).toContain("Fredericksburg");
  expect(listStoredGoogleText()).toBe(false);
});

function listStoredGoogleText(): boolean {
  return getMeeting(month) !== undefined;
}

it("validates the guild, channel, and original message before accepting a Discord RSVP", async () => {
  const { applyDiscordRsvp } = await import("./interactions.js");
  const first = saveMeeting(month, picker, 0, "publish", plan, now);
  const { changeMeeting } = await import("./store.js");
  changeMeeting(month, meeting => { meeting.announcementId = "456"; });
  const event = { customId: "dewey-rsvp:2027-01:" + first.attendanceRevision + ":yes",
    guildId: "100", channelId: "200", messageId: "456", userId: "222" };
  const scope = { guild: "100", channel: "200" };
  expect(() => applyDiscordRsvp({ ...event, channelId: "wrong" }, scope)).toThrow(/channel/i);
  expect(() => applyDiscordRsvp({ ...event, messageId: "wrong" }, scope)).toThrow(/changed/i);
  expect(applyDiscordRsvp(event, scope)).toMatch(/yes/i);
  expect(getMeeting(month)?.responses).toEqual({ "222": "yes" });
  expect(applyDiscordRsvp({ ...event, customId: event.customId.replace(":yes", ":no:" + "a".repeat(24)) }, scope))
    .toMatch(/no/i);
  expect(getMeeting(month)?.responses).toEqual({ "222": "no" });
});

it("publishes RSVP buttons without a Dewey link or visible retry marker and links updates to the buttons", async () => {
  const { discordMeetings } = await import("./discord.js");
  const rest = {
    post: vi.fn(async (_route: string, _options: unknown) => ({ id: "456" })),
    get: vi.fn(),
    patch: vi.fn(async () => ({ id: "456" })),
  };
  const discord = discordMeetings(rest, { channel: "123", guild: "321", bot: "1", baseUrl: new URL("https://club.example") });
  const meeting = saveMeeting(month, picker, 0, "publish", plan, now);
  await discord.announcement(meeting, {}, "meeting", "first", 1);
  await discord.announcement({ ...meeting, announcementId: "456" }, {}, "change", "update", 1);
  const [{ body: first }, { body: update }] = rest.post.mock.calls.map(([, options]) =>
    options as { body: { content: string; embeds: unknown[]; components: { components: { label: string }[] }[] } });
  expect(first.content).not.toContain("club.example");
  expect(first.content).toContain("Sunday, January 10, 2027 at 7:00 PM");
  expect(first.content).toContain("100 Main Street");
  expect(first.content).not.toMatch(/maps\.|<t:/);
  expect(first.embeds).toEqual([]);
  expect(first.components[0].components.map(button => button.label)).toEqual(["Attending", "Not attending"]);
  expect(update.content).toContain("[RSVP for the updated meeting](https://discord.com/channels/321/123/456)");
  expect(update.content).not.toMatch(/club\.example|RSVP again/);
  expect(update.content).toContain("Sunday, January 10, 2027 at 7:00 PM");
  expect(update.embeds ?? []).toEqual([]);
  rest.get.mockResolvedValueOnce([{ id: "456", author: { id: "1" }, components: first.components }]);
  expect(await discord.announcement({ ...meeting, announcementStarted: true }, {}, "meeting", "first", 2)).toBe("456");
  expect(rest.patch).toHaveBeenCalledWith("/channels/123/messages/456", { body: expect.objectContaining({ embeds: [] }) });
  expect(rest.post).toHaveBeenCalledTimes(2);
});

it("retries a transient poll read on the same job and clears the failure after recovery", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const { jobFailures } = await import("./jobs.js");
  const fake = {
    postPoll: vi.fn(async () => ({ messageId: "poll", answerIds: [1, 2], closesAt: "2026-12-11T20:00:00Z" })),
    readPoll: vi.fn().mockRejectedValueOnce(new Error("Discord unavailable"))
      .mockResolvedValue({ counts: [1, 3], final: true }),
    endPoll: vi.fn(),
    announcement: vi.fn(async () => "announcement"),
    notify: vi.fn(),
  };
  saveMeeting(month, picker, 0, "publish", { ...plan, times: [when, later] }, now);
  await runMeetingWorker(fake, now);
  await runMeetingWorker(fake, new Date("2026-12-11T20:00:00Z"));
  expect(jobFailures(month)).toContainEqual(expect.objectContaining({ task: "Read poll", attempts: 1 }));
  await runMeetingWorker(fake, new Date("2026-12-11T20:00:30Z"));
  expect(fake.readPoll).toHaveBeenCalledTimes(1);
  await runMeetingWorker(fake, new Date("2026-12-11T20:01:00Z"));
  expect(jobFailures(month)).toEqual([]);
  expect(getMeeting(month)?.confirmed?.start).toBe("2027-01-11T23:00:00.000Z");
});

it("lets an administrator backfill a historical month with no existing assignment without posting to Discord", async () => {
  const historical = { year: 2024, month: 12 };
  const details = { ...plan, times: [{ local: "2024-12-12T19:00" }] };
  expect(() => saveMeeting(historical, picker, 0, "backfill", details, now, "222")).toThrow();
  const admin = { ...picker, admin: true };
  expect(() => saveMeeting(historical, admin, 0, "backfill", {
    ...details, restaurants: [restaurant, { name: "Second Diner" }],
  }, now, "222")).toThrow(/one past meeting/);
  expect(() => saveMeeting(historical, admin, 0, "backfill", {
    ...details, times: [...details.times, { local: "2024-12-13T19:00" }],
  }, now, "222")).toThrow(/one past meeting/);
  const saved = saveMeeting(historical, admin, 0, "backfill", details, now, "222");
  expect(saved).toMatchObject({ historical: true, confirmed: { restaurant } });
  const { runMeetingWorker } = await import("./worker.js");
  const discord = { postPoll: vi.fn(), readPoll: vi.fn(), endPoll: vi.fn(), announcement: vi.fn(),
    notify: vi.fn() };
  await runMeetingWorker(discord, now);
  expect(discord.announcement).not.toHaveBeenCalled();
});

it("restarts a pair when a recovered poll was posted five minutes after its partner", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const fake = {
    postPoll: vi.fn(async (_meeting, poll) => ({
      messageId: poll.kind, answerIds: [11, 32],
      closesAt: poll.kind === "restaurant" ? "2026-12-11T20:00:00Z" : "2026-12-11T20:06:00Z",
    })),
    readPoll: vi.fn(),
    endPoll: vi.fn(),
    announcement: vi.fn(),
    notify: vi.fn(),
  };
  saveMeeting(month, picker, 0, "publish", {
    restaurants: [restaurant, { name: "Second Diner" }], times: [when, later],
  }, now);
  await runMeetingWorker(fake, now);
  expect(getMeeting(month)?.polls.map(poll => poll.id)).toEqual(["2-restaurant", "2-time"]);
  expect(getMeeting(month)?.archivedPolls.map(poll => poll.state)).toEqual(["cancelled", "cancelled"]);
  expect(fake.announcement).not.toHaveBeenCalled();
});

it("revises the calendar immediately when the book or picker changes, without a Discord worker", async () => {
  const { readSchedule, updateBookPick } = await import("../data.js");
  const initial = saveMeeting(month, picker, 0, "publish", plan, now);
  const slot = readSchedule().rotation[0];
  updateBookPick(slot, "https://www.goodreads.com/book/show/123", "A Book", undefined, "J. Doe");
  expect(getMeeting(month)?.calendarRevision).toBe(initial.calendarRevision + 1);
  const current = readSchedule();
  expect(current.rotation[0].bookAuthor).toBe("J. Doe");
  writeSchedule({ ...current, rotation: [{ ...current.rotation[0], memberId: "222" }] });
  expect(getMeeting(month)?.calendarRevision).toBe(initial.calendarRevision + 2);
});

it("recovers and closes a retired poll after Discord accepted it without acknowledging the request", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const discord = {
    postPoll: vi.fn().mockRejectedValue(new Error("Request timed out")),
    findPoll: vi.fn(async () => ({ messageId: "orphan-poll", answerIds: [1, 2], closesAt: "2026-12-11T20:00:00Z" })),
    readPoll: vi.fn().mockResolvedValue({ counts: [2, 1], final: true }),
    endPoll: vi.fn(),
    announcement: vi.fn(),
    notify: vi.fn(),
  };
  const meeting = saveMeeting(month, picker, 0, "publish", { ...plan, times: [when, later] }, now);
  await runMeetingWorker(discord, now);
  updateMeeting(month, picker, meeting.revision, { action: "cancel-polls" }, now);
  await runMeetingWorker(discord, new Date(now.getTime() + 60_000));
  expect(discord.postPoll).toHaveBeenCalledTimes(1);
  expect(discord.endPoll).toHaveBeenCalledWith("orphan-poll");
  expect(getMeeting(month)?.archivedPolls[0]).toMatchObject({ state: "cancelled", messageId: "orphan-poll" });
});

it("reconciles an initial announcement when a meeting changes between send and recording delivery", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const first = saveMeeting(month, picker, 0, "publish", plan, now);
  const discord = {
    postPoll: vi.fn(), readPoll: vi.fn(), endPoll: vi.fn(), notify: vi.fn(),
    announcement: vi.fn(async (current, _context, kind, _key, _attempt) => {
      if (kind === "meeting" && current.calendarRevision === first.calendarRevision) {
        saveMeeting(month, picker, first.revision, "publish", { ...plan, times: [later] }, now);
      }
      return "canonical";
    }),
  };
  await runMeetingWorker(discord, now);
  await runMeetingWorker(discord, new Date(now.getTime() + 60_000));
  const calls = discord.announcement.mock.calls.filter(args => args[2] === "meeting");
  expect(calls.map(args => args[0].announcementId)).toEqual([undefined, "canonical"]);
  expect(getMeeting(month)?.announcementId).toBe("canonical");
});

it("repairs a deleted upcoming Discord announcement and updates its calendar revision", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const fake = {
    postPoll: vi.fn(), readPoll: vi.fn(), endPoll: vi.fn(), notify: vi.fn(),
    announcementMissing: vi.fn().mockResolvedValueOnce(true).mockResolvedValue(false),
    announcement: vi.fn().mockResolvedValueOnce("old-announcement").mockResolvedValue("new-announcement"),
  };
  saveMeeting(month, picker, 0, "publish", plan, now);
  await runMeetingWorker(fake, now);
  const original = getMeeting(month)!;
  await runMeetingWorker(fake, new Date(now.getTime() + 15_000));
  await runMeetingWorker(fake, new Date(now.getTime() + 30_000));
  expect(getMeeting(month)).toMatchObject({
    announcementId: "new-announcement", calendarRevision: original.calendarRevision + 1,
  });
  expect(fake.announcement.mock.calls.map(args => args[2])).toEqual(["meeting", "meeting"]);
});

it("directs planning reminders to the current picker and suppresses the unscheduled reminder during voting", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const fake = {
    postPoll: vi.fn(async () => ({ messageId: "poll", answerIds: [1, 2], closesAt: "2026-12-22T20:00:00Z" })),
    readPoll: vi.fn().mockResolvedValue({ counts: [0, 0], final: false }),
    endPoll: vi.fn(), announcement: vi.fn(), notify: vi.fn(),
  };
  await runMeetingWorker(fake, now);
  expect(fake.notify).toHaveBeenCalledTimes(1);
  expect(fake.notify.mock.calls[0][0]).toBe("111");
  setup("222");
  const current = getMeeting(month)!;
  const laterNow = new Date("2026-12-19T20:00:00Z");
  saveMeeting(month, { id: "222", admin: false }, current.revision, "publish", { ...plan, times: [when, later] }, laterNow);
  await runMeetingWorker(fake, laterNow);
  expect(fake.notify).toHaveBeenCalledTimes(1);
  await runMeetingWorker(fake, new Date("2026-12-21T21:00:00Z"));
  expect(fake.notify).toHaveBeenCalledTimes(2);
  expect(fake.notify.mock.calls[1][0]).toBe("222");
  expect(fake.notify.mock.calls[1][1]).toContain("Voting closes");
});

it("reminds the current picker once within 24 hours with the latest attending count", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const discord = {
    postPoll: vi.fn(), readPoll: vi.fn(), endPoll: vi.fn(), notify: vi.fn(),
    announcement: vi.fn(async () => "announcement"), remindHost: vi.fn(),
  };
  const saved = saveMeeting(month, picker, 0, "publish", plan, now);
  recordRsvp(month, "111", saved.attendanceRevision, "yes");
  recordRsvp(month, "222", saved.attendanceRevision, "no");
  await runMeetingWorker(discord, new Date("2027-01-09T23:59:59Z"));
  expect(discord.remindHost).not.toHaveBeenCalled();

  setup("222");
  await runMeetingWorker(discord, new Date("2027-01-10T00:00:00Z"));
  expect(discord.remindHost).toHaveBeenCalledWith(expect.objectContaining(month), "222", 1, expect.any(String), 1);
  await runMeetingWorker(discord, new Date("2027-01-10T20:00:00Z"));
  expect(discord.remindHost).toHaveBeenCalledTimes(1);
});

it("skips day-before reminders for cancelled meetings and meetings that have started", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const discord = {
    postPoll: vi.fn(), readPoll: vi.fn(), endPoll: vi.fn(), notify: vi.fn(),
    announcement: vi.fn(async () => "announcement"), remindHost: vi.fn(),
  };
  const saved = saveMeeting(month, picker, 0, "publish", plan, now);
  await runMeetingWorker(discord, new Date(saved.confirmed!.start));
  expect(discord.remindHost).not.toHaveBeenCalled();
  updateMeeting(month, picker, saved.revision, { action: "cancel" }, now);
  await runMeetingWorker(discord, new Date("2027-01-10T23:00:00Z"));
  expect(discord.remindHost).not.toHaveBeenCalled();
});

it("mentions only the picker in the meeting channel and recovers a reminder even if the count changed", async () => {
  const { discordMeetings } = await import("./discord.js");
  const rest = {
    get: vi.fn(), patch: vi.fn(),
    post: vi.fn(async (_route: string, _options: unknown) => ({ id: "456" })),
  };
  const discord = discordMeetings(rest, {
    guild: "321", channel: "123", bot: "1", role: "9", baseUrl: new URL("https://club.example"),
  });
  const saved = saveMeeting(month, picker, 0, "publish", plan, now);
  await discord.remindHost!(saved, "111", 1, "host-reminder", 1);
  const [route, request] = rest.post.mock.calls[0];
  const { body } = request as { body: { content: string; allowed_mentions: unknown } };
  expect(route).toBe("/channels/123/messages");
  expect(body.content).toContain("<@111>, 1 person has RSVP’d **Attending**.");
  expect(body.allowed_mentions).toEqual({ parse: [], users: ["111"] });
  expect(body).not.toHaveProperty("embeds");
  rest.get.mockResolvedValueOnce([{ id: "456", author: { id: "1" }, content: body.content }]);
  await discord.remindHost!(saved, "111", 2, "host-reminder", 2);
  expect(rest.post).toHaveBeenCalledTimes(1);
});

it("keeps picker controls available when the actual meeting is in a later month than the assignment", () => {
  const first = saveMeeting(month, picker, 0, "publish", { ...plan, times: [{ local: "2027-02-05T19:00" }] }, now);
  const updated = saveMeeting(month, picker, first.revision, "publish", {
    ...plan, times: [{ local: "2027-02-05T19:00" }], notes: "Bring your book.",
  }, new Date("2027-02-02T15:00:00Z"));
  expect(updated.confirmed?.notes).toBe("Bring your book.");
});

it("imports only Alan's November 2026 meeting and keeps an existing entry on reruns", async () => {
  const { recordNovember2026Meeting } = await import("../scripts/record-november-2026-meeting.js");
  const november = { year: 2026, month: 11 };
  expect(recordNovember2026Meeting(now)).toBe("assignment-mismatch");
  writeSchedule({
    members: [{ discordId: "111", name: "Alan" }],
    rotation: [{ ...november, memberId: "111", pin: false, bookTitle: "Alan's Book" }],
    exclusions: [],
  });
  expect(recordNovember2026Meeting(now)).toBe("added");
  const saved = getMeeting(november);
  expect(saved).toMatchObject({
    historical: true, responses: {}, polls: [],
    confirmed: { start: "2026-12-03T23:00:00.000Z", zone: "America/New_York",
      restaurant: { name: "Harry's Alehouse" } },
  });
  expect(recordNovember2026Meeting(now)).toBe("existing-meeting");
  expect(getMeeting(november)).toEqual(saved);
});

it("refreshes the RSVP buttons when the date changes back between worker passes", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const { discordMeetings } = await import("./discord.js");
  const { applyDiscordRsvp } = await import("./interactions.js");
  const config = { guild: "g", channel: "c", bot: "bot", baseUrl: new URL("https://example.org") };
  let customId = "";
  const publish = async (_route: string, request?: { body?: unknown }) => {
    const body = request?.body as { components?: { components: { custom_id: string }[] }[] };
    if (body.components) customId = body.components[0].components[0].custom_id;
    return { id: "announcement" };
  };
  const discord = discordMeetings({ get: async () => ({}), post: publish, patch: publish }, config);
  saveMeeting(month, picker, 0, "publish", plan, now);
  await runMeetingWorker(discord, now);
  saveMeeting(month, picker, 1, "publish", { ...plan, times: [later] }, now);
  saveMeeting(month, picker, 2, "publish", plan, now);
  await runMeetingWorker(discord, new Date(+now + 15_000));
  applyDiscordRsvp({ customId, guildId: "g", channelId: "c", messageId: "announcement", userId: "222" }, config);
  expect(getMeeting(month)?.responses).toEqual({ "222": "yes" });
});

it("keeps picker decisions after both pairs of polls expired six minutes apart", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const discord = {
    postPoll: async (_meeting: unknown, poll: { kind: string }) => ({
      messageId: poll.kind, answerIds: [1, 2],
      closesAt: poll.kind === "restaurant" ? "2026-12-11T20:00:00Z" : "2026-12-11T20:06:00Z",
    }),
    readPoll: async () => ({ final: false }), endPoll: vi.fn(), notify: vi.fn(),
    announcement: async () => "announcement",
  };
  saveMeeting(month, picker, 0, "publish", {
    restaurants: [restaurant, { name: "Second Diner" }], times: [when, later],
  }, now);
  await runMeetingWorker(discord, now);
  await runMeetingWorker(discord, new Date(+now + 15_000));
  const polls = getMeeting(month)!.polls;
  expect(polls.map(p => p.state)).toEqual(["decision", "decision"]);
  for (const poll of polls) {
    updateMeeting(month, picker, getMeeting(month)!.revision,
      { action: "resolve", pollId: poll.id, selected: 1 }, now);
  }
  await runMeetingWorker(discord, new Date(+now + 30_000));
  expect(getMeeting(month)?.polls.map(p => p.state)).toEqual(["resolved", "resolved"]);
  expect(getMeeting(month)?.confirmed?.restaurant.name).toBe("Second Diner");
});

it("sends the rescheduling notice even when notes change during the Discord edit", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const notices: string[] = [];
  const discord = {
    postPoll: vi.fn(), readPoll: vi.fn(), endPoll: vi.fn(), notify: vi.fn(),
    announcement: async (_meeting: unknown, _context: unknown, kind: string) => {
      notices.push(kind);
      if (notices.length === 2) {
        saveMeeting(month, picker, 2, "publish", { ...plan, times: [later], notes: "Upstairs" }, now);
      }
      return "announcement";
    },
  };
  saveMeeting(month, picker, 0, "publish", plan, now);
  await runMeetingWorker(discord, now);
  saveMeeting(month, picker, 1, "publish", { ...plan, times: [later] }, now);
  for (const seconds of [15, 30, 45]) await runMeetingWorker(discord, new Date(+now + seconds * 1000));
  expect(notices.filter(kind => kind === "change")).toHaveLength(1);
});

it("revises the calendar link even if the worker stops before recording the publication signature", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const discord = {
    postPoll: vi.fn(), readPoll: vi.fn(), endPoll: vi.fn(), notify: vi.fn(),
    announcement: async () => "announcement",
  };
  saveMeeting(month, picker, 0, "publish", plan, now);
  withDataStore(db => db.exec(`CREATE TRIGGER interrupt BEFORE UPDATE ON meetings
    WHEN json_extract(NEW.state, '$.publicationSignature') IS NOT NULL
    BEGIN SELECT RAISE(ABORT, 'interrupted'); END`));
  await expect(runMeetingWorker(discord, new Date(+now + 15_000))).rejects.toThrow("interrupted");
  withDataStore(db => db.exec("DROP TRIGGER interrupt"));
  await runMeetingWorker(discord, new Date(+now + 360_000));
  expect(getMeeting(month)).toMatchObject({ announcementId: "announcement", calendarRevision: 2 });
});

it("leaves idle historical rows untouched during a worker pass", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  saveMeeting(month, { ...picker, admin: true }, 0, "backfill", plan, new Date("2027-02-01"));
  withDataStore(db => db.exec(`CREATE TRIGGER readonly_history BEFORE UPDATE ON meetings
    BEGIN SELECT RAISE(ABORT, 'unexpected history write'); END`));
  await runMeetingWorker({
    postPoll: vi.fn(), readPoll: vi.fn(), endPoll: vi.fn(), notify: vi.fn(), announcement: vi.fn(),
  }, new Date("2027-02-01"));
});

it("does not rewrite an unchanged confirmed meeting on every tick", async () => {
  const { runMeetingWorker } = await import("./worker.js");
  const discord = {
    postPoll: vi.fn(), readPoll: vi.fn(), endPoll: vi.fn(), notify: vi.fn(),
    announcement: async () => "announcement",
  };
  saveMeeting(month, picker, 0, "publish", plan, now);
  await runMeetingWorker(discord, now);
  withDataStore(db => db.exec(`CREATE TRIGGER readonly_idle BEFORE UPDATE ON meetings
    BEGIN SELECT RAISE(ABORT, 'unexpected idle write'); END`));
  await runMeetingWorker(discord, new Date(+now + 15_000));
});

it("retries after restart only when history reaches before the first attempted send", async () => {
  const { discordMeetings } = await import("./discord.js");
  const config = { channel: "123", guild: "321", bot: "1", baseUrl: new URL("https://club.example") };
  const meeting = saveMeeting(month, picker, 0, "publish", plan, now);
  const post = vi.fn().mockRejectedValueOnce(new Error("offline")).mockResolvedValue({ id: "456" });
  let timestamp = "2099-01-01T00:00:00Z";
  let id = 10000;
  const rest = { post, patch: vi.fn(), get: async () => Array.from({ length: 100 }, () => ({
    id: String(id--), author: { id: "other" }, timestamp,
  })) };
  await expect(discordMeetings(rest, config).announcement(meeting, {}, "meeting", "key", 1)).rejects.toThrow("offline");
  await expect(discordMeetings(rest, config).announcement(meeting, {}, "meeting", "key", 2)).rejects.toThrow("reconcile");
  expect(post).toHaveBeenCalledTimes(1);
  timestamp = "2020-01-01T00:00:00Z";
  expect(await discordMeetings(rest, config).announcement(meeting, {}, "meeting", "key", 3)).toBe("456");
  expect(post).toHaveBeenCalledTimes(2);
});

it("replaces a deleted announcement in a busy channel after a successful initial post", async () => {
  const { discordMeetings } = await import("./discord.js");
  const { runMeetingWorker } = await import("./worker.js");
  const config = { channel: "123", guild: "321", bot: "1", baseUrl: new URL("https://club.example") };
  const missing = { status: 404 };
  const rest = {
    post: vi.fn().mockResolvedValueOnce({ id: "original" }).mockResolvedValueOnce({ id: "replacement" }),
    patch: vi.fn().mockRejectedValueOnce(missing).mockResolvedValueOnce({ id: "replacement" }),
    get: async (route: string) => {
      if (route.endsWith("/original")) throw missing;
      return Array.from({ length: 100 }, (_, i) => ({ id: String(i), timestamp: "2020-01-01T00:00:00Z" }));
    },
  };
  saveMeeting(month, picker, 0, "publish", plan, now);
  for (const seconds of [0, 15, 30]) {
    await runMeetingWorker(discordMeetings(rest, config), new Date(+now + seconds * 1000));
  }
  expect(getMeeting(month)?.announcementId).toBe("replacement");
});
