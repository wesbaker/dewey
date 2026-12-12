import { createHash } from "node:crypto";
import { readSchedule, withDataStore, withDataStoreTransaction } from "../data.js";
import { compareSlots, formatSlot, isActiveMonth, type Member, type RotationSlot, type Schedule } from "../types.js";
import { jobFailures, runJob } from "./jobs.js";
import { localTime, monthKey, pollWinner, type Month } from "./planning.js";
import {
  changeMeeting, confirmIfReady, emptyMeeting, getMeeting, listMeetings, loadMeeting, persistMeeting, restartSplitPolls,
  type Meeting, type Poll,
} from "./store.js";

export type MeetingContext = { pickerId?: string; picker?: string; title?: string; author?: string; cover?: string };
export type PostResult = { messageId: string; answerIds: number[]; closesAt: string };
export type PollResult = { counts?: number[]; final: boolean } | "missing";
export type Announcement = "meeting" | "change" | "cancel";

export interface MeetingDiscord {
  bookPick?(slot: RotationSlot, member: Member | undefined, key: string, attempt: number): Promise<void>;
  postPoll(meeting: Meeting, poll: Poll, key: string, attempt: number): Promise<PostResult>;
  findPoll?(key: string): Promise<PostResult | undefined>;
  announcementMissing?(meeting: Meeting): Promise<boolean>;
  readPoll(messageId: string, answerIds: number[]): Promise<PollResult>;
  endPoll(messageId: string): Promise<void>;
  announcement(meeting: Meeting, context: MeetingContext, kind: Announcement, key: string, attempt: number): Promise<string>;
  remindHost?(meeting: Meeting, pickerId: string, attending: number, key: string, attempt: number): Promise<void>;
  notify(userId: string, text: string, key: string, attempt: number): Promise<void>;
}

async function announceBookPick(discord: MeetingDiscord, meeting: Meeting, now: Date): Promise<void> {
  const pending = meeting.pendingBookPick;
  if (!pending || !discord.bookPick) return;
  await runJob(meeting, "Announce book pick", pending.key, now, async attempt => {
    if (getMeeting(meeting)?.pendingBookPick?.key !== pending.key) return;
    const schedule = readSchedule();
    const slot = schedule.rotation.find(candidate => compareSlots(candidate, meeting) === 0);
    if (slot?.memberId === pending.memberId && slot.bookUrl === pending.url) {
      const member = schedule.members.find(candidate => candidate.discordId === slot.memberId);
      await discord.bookPick!(slot, member, pending.key, attempt);
    }
    changeMeeting(meeting, current => {
      if (current.pendingBookPick?.key === pending.key) current.pendingBookPick = undefined;
    });
  });
}

export function meetingContext(schedule: Schedule, meeting: Month): MeetingContext {
  const slot = schedule.rotation.find(slot => compareSlots(slot, meeting) === 0);
  return {
    pickerId: slot?.memberId, picker: schedule.members.find(m => m.discordId === slot?.memberId)?.name,
    title: slot?.bookTitle ?? slot?.bookUrl, author: slot?.bookAuthor, cover: slot?.bookCoverUrl,
  };
}

function expire(date: string | undefined, now: Date): boolean {
  return !!date && Date.parse(date) <= now.getTime();
}

async function syncPoll(discord: MeetingDiscord, meeting: Meeting, poll: Poll, now: Date): Promise<void> {
  const key = monthKey(meeting) + ":" + poll.id;
  if (poll.state === "posting") {
    await runJob(meeting, "Publish poll", key + ":post", now, async attempt => {
      if (!getMeeting(meeting)?.polls.some(current => current.id === poll.id && current.state === "posting")) return;
      const result = await discord.postPoll(meeting, poll, key, attempt);
      await changeMeeting(meeting, current => {
        const active = current.polls.find(p => p.id === poll.id && p.state === "posting");
        const target = active ?? current.archivedPolls.find(p => p.id === poll.id);
        if (!target) return;
        Object.assign(target, result);
        if (active) active.state = "open";
      });
    });
    return;
  }
  if (!poll.messageId && poll.state === "cancelled" && discord.findPoll && withDataStore(db =>
    !!db.prepare("SELECT 1 FROM meeting_jobs WHERE job_key = ? AND attempts > 0").get(key + ":post"))) {
    await runJob(meeting, "Recover retired poll", key + ":recover", now, async () => {
      const result = await discord.findPoll!(key);
      if (result) {
        await discord.endPoll(result.messageId);
        changeMeeting(meeting, current => {
          const retired = current.archivedPolls.find(candidate => candidate.id === poll.id);
          if (retired) Object.assign(retired, result);
        });
      }
      withDataStore(db => db.prepare("UPDATE meeting_jobs SET finished = 1, last_error = NULL WHERE job_key = ?")
        .run(key + ":post"));
    });
    return;
  }
  if (!poll.messageId || !poll.answerIds) return;
  const id = poll.messageId;
  const readKey = key + ":read";
  const endRequested = ["closing", "cancelled", "decision"].includes(poll.state) || poll.method === "picker";
  if (endRequested && !expire(poll.closesAt, now) && !poll.final) {
    await runJob(meeting, "Close poll", key + ":end", now, async () => {
      await discord.endPoll(id);
      withDataStore(db => db.prepare(
        "UPDATE meeting_jobs SET due_at = ? WHERE job_key = ? AND finished = 0 AND due_at > ?"
      ).run(now.toISOString(), readKey, now.toISOString()));
    });
  }
  if (poll.final || (poll.state === "decision" && !poll.counts)) return;
  const apply = async () => {
    const result = await discord.readPoll(id, poll.answerIds!);
    changeMeeting(meeting, current => {
      const target = [...current.polls, ...current.archivedPolls].find(candidate => candidate.id === poll.id);
      if (!target || target.final || target.messageId !== id) return;
      if (result === "missing") {
        if (target.state === "open" || target.state === "closing") {
          target.state = "decision";
          target.counts = undefined;
          current.revision++;
        }
        return;
      }
      if (result.counts) target.counts = result.counts;
      if (!result.final || !result.counts) return;
      target.final = true;
      if (target.state !== "open" && target.state !== "closing") return;
      const winner = pollWinner(result.counts);
      target.selected = winner;
      target.method = winner === undefined ? undefined : "vote";
      target.state = winner === undefined ? "decision" : "resolved";
      current.revision++;
      confirmIfReady(current, now);
    });
    if (result !== "missing" && !result.final) {
      const remaining = Date.parse(poll.closesAt ?? "") - now.getTime();
      return remaining > 0 && !endRequested ? Math.min(60_000, remaining) : 15_000;
    }
  };
  await runJob(meeting, "Read poll", readKey, now, apply);
}

function pollInProgress(meeting: Meeting): boolean {
  return meeting.polls.some(p => ["posting", "open", "closing"].includes(p.state));
}

function dayNumber(timestamp: Date, zone: string): number {
  return Date.parse(localTime(timestamp, zone).slice(0, 10)) / 86_400_000;
}

async function pickerNotices(discord: MeetingDiscord, meeting: Meeting, context: MeetingContext, now: Date): Promise<void> {
  if (!context.pickerId || meeting.historical || meeting.cancelled) return;
  const today = dayNumber(now, meeting.plan?.zone ?? process.env.MEETING_TIMEZONE?.trim() ?? "America/New_York");
  const startOfMonth = Date.parse(monthKey(meeting) + "-01") / 86_400_000;
  const tasks: { key: string; text: string }[] = [];
  const prefix = monthKey(meeting);
  if (!meeting.confirmed && !pollInProgress(meeting) && !meeting.polls.some(p => p.state === "decision")) {
    const days = startOfMonth - today;
    if (days > 0 && days <= 30) {
      tasks.push({ key: "unscheduled-" + (days <= 14 ? "14" : "30"), text: "Choose a restaurant and meeting time." });
    }
  }
  if (meeting.polls.some(p => p.state === "decision")) {
    tasks.push({ key: "decision-" + meeting.generation, text: "A poll needs your decision." });
  }
  if (meeting.polls.some(p => p.state === "open" && p.closesAt &&
      Date.parse(p.closesAt) - now.getTime() <= 86_400_000 && !expire(p.closesAt, now))) {
    tasks.push({ key: "poll-24-" + meeting.generation, text: "Voting closes within 24 hours." });
  }
  if (!tasks.length) return;
  // The individual keys prevent a later pass from repeating a previously
  // delivered item when another reminder becomes due.
  const keys = tasks.map(task => prefix + ":notice:" + context.pickerId + ":" + task.key);
  const pending = withDataStore(db => tasks.filter((_, i) => !db.prepare(
    "SELECT 1 FROM meeting_jobs WHERE job_key = ? AND finished = 1"
  ).get(keys[i])));
  if (!pending.length) return;
  const activeKeys = pending.map(task => keys[tasks.indexOf(task)]);
  const job = activeKeys[0];
  await runJob(meeting, "Remind picker", job, now, async attempt => {
    if (meetingContext(readSchedule(), meeting).pickerId !== context.pickerId) return;
    await discord.notify(context.pickerId!, formatSlot(meeting.year, meeting.month) + "\n" +
      pending.map(item => item.text).join("\n"), job, attempt);
    withDataStoreTransaction(db => {
      for (const key of activeKeys.slice(1)) {
        db.prepare(`INSERT INTO meeting_jobs (job_key, month, task, due_at, finished)
          VALUES (?, ?, 'Remind picker', ?, 1) ON CONFLICT(job_key) DO UPDATE SET finished = 1`)
          .run(key, prefix, now.toISOString());
      }
    });
  });
}

async function remindMeetingHost(discord: MeetingDiscord, meeting: Meeting, now: Date): Promise<void> {
  const start = meeting.confirmed?.start;
  const remaining = Date.parse(start ?? "") - now.getTime();
  const remind = discord.remindHost;
  if (!remind || !start || meeting.historical || meeting.cancelled || remaining <= 0 || remaining > 86_400_000) return;

  const key = monthKey(meeting) + ":host-reminder:" + start;
  await runJob(meeting, "Send day-before RSVP count", key, now, async attempt => {
    const latest = getMeeting(meeting);
    if (!latest || latest.historical || latest.cancelled || latest.confirmed?.start !== start) return;
    const pickerId = meetingContext(readSchedule(), latest).pickerId;
    if (!pickerId) return 60_000;
    const attending = Object.values(latest.responses).filter(response => response === "yes").length;
    await remind(latest, pickerId, attending, key, attempt);
  });
}

async function synchronize(discord: MeetingDiscord, meeting: Meeting, context: MeetingContext, now: Date): Promise<void> {
  const key = monthKey(meeting);
  if (!meeting.confirmed || meeting.historical) return;
  const visible = JSON.stringify([meeting.confirmed, meeting.cancelled, context]);
  const signature = createHash("sha256").update(visible).digest("hex").slice(0, 24);
  if (meeting.publicationSignature === signature && meeting.announcedAttendanceRevision === meeting.attendanceRevision) {
    if (!meeting.cancelled && !expire(meeting.confirmed.start, now) && discord.announcementMissing) {
      await runJob(meeting, "Check Discord announcement", key + ":health", now, async () => {
        if (await discord.announcementMissing!(meeting)) changeMeeting(meeting, current => {
          if (current.publicationSignature === signature) {
            current.publicationSignature = undefined;
            current.deliveryGeneration = (current.deliveryGeneration ?? 0) + 1;
          }
        });
        return 5 * 60_000;
      });
    }
    return;
  }
  if (!meeting.cancelled && expire(meeting.confirmed.start, now) && !meeting.announcementId) return;

  let revision = meeting.calendarRevision;
  const prefix = key + ":" + revision + ":" + signature + ":" + (meeting.deliveryGeneration ?? 0);
  const announcementKey = prefix + ":announce";
  await runJob(meeting, "Sync announcement", announcementKey, now, async attempt => {
    const canonical = changeMeeting(meeting, current => {
      const projection = { ...current };
      if (current.calendarRevision === revision) current.announcementStarted = true;
      return projection;
    });
    if (!canonical || canonical.calendarRevision !== revision) return;
    const id = await discord.announcement(canonical, context, "meeting", prefix, attempt);
    changeMeeting(meeting, latest => {
      if (!id || latest.announcementId !== canonical.announcementId) return;
      latest.announcementStarted = false;
      if (id === latest.announcementId) return;
      latest.announcementId = id;
      latest.calendarRevision++;
      latest.updatedAt = now.toISOString();
      // Account only for our link update. Concurrent web edits still invalidate this pass.
      revision++;
      if (!canonical.announcementId) latest.announcedAttendanceRevision = canonical.attendanceRevision;
    });
  });
  const finished = withDataStore(db => !!db.prepare("SELECT 1 FROM meeting_jobs WHERE job_key = ? AND finished = 1")
    .get(announcementKey));
  if (!finished) return;
  if (meeting.announcementId && meeting.attendanceRevision !== meeting.announcedAttendanceRevision) {
    const kind = meeting.cancelled ? "cancel" : "change";
    await runJob(meeting, "Announce meeting change", key + ":change:" + meeting.attendanceRevision, now, async attempt => {
      const latest = getMeeting(meeting);
      if (latest?.calendarRevision !== revision) return 15_000;
      await discord.announcement(latest, context, kind, prefix + ":change", attempt);
    });
  }
  const changeFinished = !meeting.announcementId || meeting.attendanceRevision === meeting.announcedAttendanceRevision ||
    withDataStore(db => !!db.prepare("SELECT 1 FROM meeting_jobs WHERE job_key = ? AND finished = 1")
      .get(key + ":change:" + meeting.attendanceRevision));
  if (changeFinished) changeMeeting(meeting, current => {
    if (current.calendarRevision !== revision) return;
    current.publicationSignature = signature;
    current.announcedAttendanceRevision = meeting.attendanceRevision;
  });
}

export async function runMeetingWorker(discord: MeetingDiscord, now = new Date()): Promise<void> {
  let meetings = listMeetings();
  const schedule = readSchedule();
  const zone = process.env.MEETING_TIMEZONE?.trim() || "America/New_York";
  const today = dayNumber(now, zone);
  const existing = new Set(meetings.map(monthKey));
  const due = schedule.rotation.filter(slot => {
    const days = Date.parse(monthKey(slot) + "-01") / 86_400_000 - today;
    return isActiveMonth(slot.month) && days > 0 && days <= 30 && !existing.has(monthKey(slot));
  });
  if (due.length) {
    withDataStoreTransaction(db => {
      for (const slot of due) {
        if (!db.prepare("SELECT 1 FROM meetings WHERE month = ?").get(monthKey(slot))) {
          persistMeeting(db, emptyMeeting(slot));
        }
      }
    });
    meetings = listMeetings();
  }
  for (const meeting of meetings) {
    const context = meetingContext(schedule, meeting);
    await announceBookPick(discord, meeting, now);
    // Both ballots open during this worker pass. Wait for the first Discord
    // post so a retry can't put the date poll ahead of the restaurant poll.
    for (const poll of meeting.polls.filter(poll => poll.state === "posting")) {
      await syncPoll(discord, meeting, poll, now);
      if (!getMeeting(meeting)?.polls.find(current => current.id === poll.id)?.messageId) break;
    }
    const existingPolls = [...meeting.polls.filter(poll => poll.state !== "posting"), ...meeting.archivedPolls];
    await Promise.all(existingPolls.map(poll => syncPoll(discord, meeting, poll, now)));
    if (meeting.historical) continue;
    const latest = withDataStoreTransaction(db => {
      const current = loadMeeting(db, meeting);
      if (current && restartSplitPolls(current, now)) persistMeeting(db, current);
      return current;
    });
    if (!latest) continue;
    await synchronize(discord, latest, context, now);
    await pickerNotices(discord, latest, context, now);
    await remindMeetingHost(discord, latest, now);
  }
  const admin = process.env.ADMIN_DISCORD_ID?.trim();
  if (admin) {
    const failures = jobFailures().filter(failure => failure.attempts >= 3 && failure.task !== "Notify administrator");
    for (const month of meetings) {
      const items = failures.filter(failure => failure.month === monthKey(month));
      for (const task of new Set(items.map(item => item.task))) {
        const key = monthKey(month) + ":alert:" + task;
        await runJob(month, "Notify administrator", key, now, attempt =>
          discord.notify(admin, formatSlot(month.year, month.month) + ": " + task +
            " has failed repeatedly. Check the meeting's delivery status in Dewey.", key, attempt));
      }
    }
  }
}
