import { randomUUID } from "node:crypto";
import type { DatabaseSync } from "node:sqlite";
import { withDataStore, withDataStoreTransaction } from "../data.js";
import { compareSlots, isActiveMonth, type RotationSlot } from "../types.js";
import {
  DEFAULT_ZONE, localTime, MeetingError, monthKey, object, parseMonth, parsePlan, planPolls,
  type Month, type Plan, type PollDefinition, type Restaurant,
} from "./planning.js";

export type Actor = { id: string; admin: boolean };
export type Rsvp = "yes" | "no";
export type Confirmed = { restaurant: Restaurant; start: string; duration: number; zone: string; notes: string };
export type Poll = PollDefinition & {
  id: string;
  state: "posting" | "open" | "closing" | "decision" | "resolved" | "cancelled";
  candidateIndexes: number[];
  messageId?: string;
  answerIds?: number[];
  closesAt?: string;
  counts?: number[];
  final?: boolean;
  selected?: number;
  method?: "vote" | "picker";
};
export type Meeting = Month & {
  revision: number;
  calendarRevision: number;
  attendanceRevision: number;
  generation: number;
  pollRestarts?: number;
  updatedAt?: string;
  historical?: boolean;
  cancelled: boolean;
  plan?: Plan;
  votingPlan?: Plan;
  confirmed?: Confirmed;
  polls: Poll[];
  archivedPolls: Poll[];
  announcementId?: string;
  announcementStarted?: boolean;
  pendingBookPick?: { key: string; memberId: string; url: string };
  deliveryGeneration?: number;
  publicationSignature?: string;
  announcedAttendanceRevision?: number;
  responses: Record<string, Rsvp>;
};

export function emptyMeeting(month: Month): Meeting {
  return {
    ...month, revision: 0, generation: 0, calendarRevision: 0, attendanceRevision: 0,
    cancelled: false, polls: [], archivedPolls: [], responses: {},
  };
}

function responses(db: DatabaseSync, meeting: Meeting): Record<string, Rsvp> {
  return Object.fromEntries((db.prepare(`
    SELECT member_id, response FROM meeting_rsvps JOIN members ON discord_id = member_id
    WHERE month = ? AND attendance_revision = ?
  `).all(monthKey(meeting), meeting.attendanceRevision) as { member_id: string; response: Rsvp }[])
    .map(row => [row.member_id, row.response]));
}

export function loadMeeting(db: DatabaseSync, month: Month): Meeting | undefined {
  const row = db.prepare("SELECT state FROM meetings WHERE month = ?").get(monthKey(month));
  if (!row) return;
  const meeting = JSON.parse(row.state as string) as Meeting;
  meeting.responses = responses(db, meeting);
  return meeting;
}

export function getMeeting(month: Month): Meeting | undefined {
  return withDataStore(db => loadMeeting(db, month));
}

export function listMeetings(): Meeting[] {
  return withDataStore(db => db.prepare("SELECT state FROM meetings ORDER BY month").all()
    .map(row => {
      const meeting = JSON.parse(row.state as string) as Meeting;
      meeting.responses = responses(db, meeting);
      return meeting;
    }));
}

export function persistMeeting(db: DatabaseSync, meeting: Meeting): void {
  db.prepare(`
    INSERT INTO meetings (month, state) VALUES (?, ?)
    ON CONFLICT(month) DO UPDATE SET state = excluded.state
  `).run(monthKey(meeting), JSON.stringify({ ...meeting, responses: {} }));
}

export function queueBookPick(db: DatabaseSync, slot: RotationSlot, url: string): void {
  const meeting = loadMeeting(db, slot) ?? emptyMeeting({ year: slot.year, month: slot.month });
  if (meeting.pendingBookPick) {
    db.prepare("UPDATE meeting_jobs SET finished = 1, last_error = NULL WHERE job_key = ?")
      .run(meeting.pendingBookPick.key);
  }
  meeting.pendingBookPick = { key: monthKey(slot) + ":book-pick:" + randomUUID(), memberId: slot.memberId, url };
  persistMeeting(db, meeting);
}

export function changeMeeting<T>(month: Month, change: (meeting: Meeting, db: DatabaseSync) => T): T | undefined {
  return withDataStoreTransaction(db => {
    const meeting = loadMeeting(db, month);
    if (!meeting) return;
    const result = change(meeting, db);
    persistMeeting(db, meeting);
    return result;
  });
}

function checkedMeeting(db: DatabaseSync, month: Month, actor: Actor, revision: number, now: Date): Meeting {
  const assignment = db.prepare("SELECT member_id FROM rotation WHERE year = ? AND month = ?").get(month.year, month.month);
  if (!assignment) throw new MeetingError("This month has no assignment.", 404);
  const member = db.prepare("SELECT 1 FROM members WHERE discord_id = ?").get(actor.id);
  if (!member || (!actor.admin && actor.id !== assignment.member_id)) {
    throw new MeetingError("Only the assigned picker or an administrator can manage this meeting.", 403);
  }
  const meeting = loadMeeting(db, month) ?? emptyMeeting(month);
  if (!actor.admin && !canPickerManage(meeting, now)) {
    throw new MeetingError("An administrator manages historical meetings.", 403);
  }
  if (meeting.revision !== revision) throw new MeetingError("This meeting changed. Refresh and try again.", 409);
  return meeting;
}

export function canPickerManage(meeting: Meeting, now = new Date()): boolean {
  if (meeting.historical || !isActiveMonth(meeting.month)) return false;
  const zone = process.env.MEETING_TIMEZONE?.trim() || DEFAULT_ZONE;
  const currentMonth = parseMonth(localTime(now, zone).slice(0, 7));
  if (currentMonth && compareSlots(meeting, currentMonth) >= 0) return true;
  if (meeting.confirmed && Date.parse(meeting.confirmed.start) + meeting.confirmed.duration * 60_000 > now.getTime()) {
    return true;
  }
  const plan = meeting.votingPlan ?? meeting.plan;
  return !!plan && [...plan.times, ...plan.combinations.map(option => option.time)]
    .some(option => Date.parse(option.start) > now.getTime());
}

function sameDetails(a: Confirmed | undefined, b: Confirmed): boolean {
  return a !== undefined && a.start === b.start && a.duration === b.duration &&
    a.notes === b.notes && a.zone === b.zone && JSON.stringify(a.restaurant) === JSON.stringify(b.restaurant);
}

export function confirmIfReady(meeting: Meeting, now: Date): void {
  const plan = meeting.votingPlan;
  if (!plan || meeting.polls.some(p => p.state !== "resolved")) return;
  const pick = (kind: Poll["kind"]) => meeting.polls.find(p => p.kind === kind)?.selected ?? 0;
  const option = plan.combinations[pick("combined")];
  const restaurant = option?.restaurant ?? plan.restaurants[pick("restaurant")];
  const time = option?.time ?? plan.times[pick("time")];
  if (!meeting.historical && Date.parse(time.start) <= now.getTime()) {
    const needed = meeting.polls.find(p => p.kind === "time" || p.kind === "combined") ?? meeting.polls[0];
    if (needed) {
      needed.state = "decision";
      needed.selected = undefined;
    }
    return;
  }
  const confirmed = { restaurant, start: time.start, duration: plan.duration, zone: plan.zone, notes: plan.notes };
  if (meeting.cancelled || meeting.confirmed?.start !== confirmed.start) {
    meeting.attendanceRevision++;
    meeting.responses = {};
  }
  if (meeting.cancelled || !sameDetails(meeting.confirmed, confirmed)) {
    meeting.calendarRevision++;
    meeting.updatedAt = now.toISOString();
  }
  meeting.confirmed = confirmed;
  meeting.cancelled = false;
}

function retirePolls(meeting: Meeting): void {
  for (const poll of meeting.polls) {
    if (poll.state !== "resolved") poll.state = "cancelled";
    meeting.archivedPolls.push(poll);
  }
  meeting.polls = [];
  meeting.votingPlan = undefined;
}

function beginVoting(meeting: Meeting, plan: Plan): void {
  retirePolls(meeting);
  meeting.generation++;
  const votingPlan = {
    ...plan,
    times: [...plan.times].sort((a, b) => a.start.localeCompare(b.start)),
    combinations: [...plan.combinations].sort((a, b) => a.time.start.localeCompare(b.time.start)),
  };
  meeting.votingPlan = votingPlan;
  meeting.polls = planPolls(votingPlan).map(definition => ({
    ...definition, id: meeting.generation + "-" + definition.kind,
    state: "posting", candidateIndexes: definition.options.map((_, i) => i),
  }));
}

export function restartSplitPolls(meeting: Meeting, now: Date): boolean {
  const plan = meeting.votingPlan;
  if (!plan || !meeting.polls.some(poll => poll.state === "open") || meeting.polls.some(poll =>
    !poll.closesAt || (poll.state !== "open" && poll.state !== "resolved"))) {
    return false;
  }
  const expirations = meeting.polls.map(poll => Date.parse(poll.closesAt!));
  const deadline = Math.max(...expirations);
  const times = plan.combinations.length ? plan.combinations.map(option => option.time) : plan.times;
  if (deadline - Math.min(...expirations) < 300_000 && times.every(time => Date.parse(time.start) > deadline)) return false;
  const voteEnds = now.getTime() + plan.pollHours * 3_600_000;
  if (meeting.pollRestarts || times.some(time => Date.parse(time.start) <= voteEnds)) {
    // A second failed attempt or insufficient time requires the picker to decide.
    for (const poll of meeting.polls) poll.state = "decision";
  } else {
    beginVoting(meeting, plan);
    meeting.pollRestarts = 1;
  }
  meeting.revision++;
  return true;
}

export function saveMeeting(
  month: Month, actor: Actor, revision: number, intent: unknown, raw: unknown, now = new Date(),
  historicalPickerId?: string,
): Meeting {
  const plan = parsePlan(raw);
  if (intent !== "draft" && intent !== "publish" && intent !== "backfill") throw new MeetingError("Choose a supported action.");
  return withDataStoreTransaction(db => {
    if (intent === "backfill" && actor.admin && historicalPickerId &&
        !db.prepare("SELECT 1 FROM rotation WHERE year = ? AND month = ?").get(month.year, month.month)) {
      if (!db.prepare("SELECT 1 FROM members WHERE discord_id = ?").get(historicalPickerId)) {
        throw new MeetingError("Choose a registered picker for the historical month.");
      }
      db.prepare(`
        INSERT INTO rotation(year, month, member_id, pin, position)
        SELECT ?, ?, ?, 0, COALESCE(MAX(position) + 1, 0) FROM rotation
      `).run(month.year, month.month, historicalPickerId);
    }
    const meeting = checkedMeeting(db, month, actor, revision, now);
    if (meeting.polls.some(poll => poll.state !== "resolved")) {
      throw new MeetingError("Cancel voting before editing the meeting plan.", 409);
    }
    meeting.plan = plan;
    meeting.revision++;
    if (intent !== "draft") {
      const times = plan.combinations.length ? plan.combinations.map(option => option.time) : plan.times;
      if (!times.length || (!plan.combinations.length && !plan.restaurants.length)) {
        throw new MeetingError("Add at least one restaurant and one date and time.");
      }
      const historical = intent === "backfill";
      if (historical && (!actor.admin || (meeting.confirmed && !meeting.historical) ||
          times.some(t => t.start >= now.toISOString()) || planPolls(plan).length)) {
        throw new MeetingError("Backfill requires an administrator and one past meeting.", 403);
      }
      if (!historical && (!isActiveMonth(month.month) || times.some(t => t.start <= now.toISOString()))) {
        throw new MeetingError("Choose a future date and time for an active month.");
      }
      const definitions = planPolls(plan);
      if (!historical && definitions.some(poll => times.some(time =>
        Date.parse(time.start) <= now.getTime() + poll.hours * 3_600_000))) {
        throw new MeetingError("Each proposed meeting time must fall after voting closes.");
      }
      meeting.historical = historical;
      meeting.pollRestarts = 0;
      beginVoting(meeting, plan);
      confirmIfReady(meeting, now);
    }
    persistMeeting(db, meeting);
    return meeting;
  });
}

export function updateMeeting(month: Month, actor: Actor, revision: number, input: unknown, now = new Date()): Meeting {
  const row = object(input);
  return withDataStoreTransaction(db => {
    const meeting = checkedMeeting(db, month, actor, revision, now);
    if (row.action === "cancel") {
      retirePolls(meeting);
      if (meeting.confirmed && !meeting.cancelled) {
        meeting.calendarRevision++;
        meeting.attendanceRevision++;
        meeting.responses = {};
      }
      meeting.cancelled = true;
      meeting.updatedAt = now.toISOString();
    } else if (row.action === "cancel-polls") {
      retirePolls(meeting);
    } else if (row.action === "close" || row.action === "resolve") {
      const poll = meeting.polls.find(candidate => candidate.id === row.pollId);
      if (!poll) throw new MeetingError("This poll has been replaced.", 409);
      if (row.action === "close") {
        if (poll.state !== "open") throw new MeetingError("This poll is already closing or closed.", 409);
        poll.state = "closing";
      } else {
        const selected = row.selected;
        if (typeof selected !== "number" || !poll.candidateIndexes.includes(selected)) {
          throw new MeetingError("Choose a valid poll option.");
        }
        poll.selected = selected;
        poll.method = "picker";
        poll.state = "resolved";
        confirmIfReady(meeting, now);
      }
    } else throw new MeetingError("Choose a supported action.");
    meeting.revision++;
    persistMeeting(db, meeting);
    return meeting;
  });
}

export function recordRsvp(month: Month, memberId: string, revision: number, response: Rsvp, messageId?: string): void {
  withDataStoreTransaction(db => {
    const meeting = loadMeeting(db, month);
    if (!meeting?.confirmed || meeting.cancelled || meeting.historical ||
        meeting.attendanceRevision !== revision || (messageId && messageId !== meeting.announcementId)) {
      throw new MeetingError("This meeting changed. Please use the latest RSVP buttons.", 409);
    }
    if (!db.prepare("SELECT 1 FROM members WHERE discord_id = ?").get(memberId)) {
      throw new MeetingError("Only registered book club members can RSVP.", 403);
    }
    db.prepare(`
      INSERT INTO meeting_rsvps (month, attendance_revision, member_id, response) VALUES (?, ?, ?, ?)
      ON CONFLICT(month, attendance_revision, member_id) DO UPDATE SET response = excluded.response
    `).run(monthKey(month), revision, memberId, response);
  });
}

export function selectedRestaurants(meetings: Meeting[]): Restaurant[] {
  const names = new Set<string>();
  return [...meetings].reverse().flatMap(meeting => {
    const restaurant = meeting.confirmed?.restaurant;
    if (!restaurant || meeting.cancelled) return [];
    const key = (restaurant.name + "|" + (restaurant.address ?? "")).toLowerCase();
    if (names.has(key)) return [];
    names.add(key);
    return [restaurant];
  });
}
