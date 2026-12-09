import { compareSlots, type Schedule } from "../types.js";
import { currentYearMonth, getUpcomingMemberSlots } from "../rotation.js";
import { goodreadsBookUrl } from "../goodreads.js";
import { directions, displayPollOptions, monthKey, type Month, type Restaurant } from "../meetings/planning.js";
import { jobFailures } from "../meetings/jobs.js";
import { canPickerManage, emptyMeeting, selectedRestaurants, type Meeting } from "../meetings/store.js";
import type { WebConfig } from "./auth.js";

function meetingDirections(restaurant: Restaurant) {
  if (restaurant.address || restaurant.mapUrl || restaurant.placeId) return directions(restaurant);
}

export function status(meeting: Meeting): string {
  if (meeting.polls.some(poll => poll.state === "decision")) return "Awaiting picker decision";
  if (meeting.polls.some(poll => poll.state === "posting")) return "Opening voting";
  if (meeting.polls.some(poll => poll.state === "open" || poll.state === "closing")) return "Voting open";
  if (meeting.cancelled) return "Cancelled";
  return meeting.confirmed ? "Confirmed" : "Not scheduled";
}

function discordLink(config: WebConfig, messageId: string | undefined): string | undefined {
  if (messageId && config.guildId && config.meetingChannelId) {
    return "https://discord.com/channels/" + config.guildId + "/" + config.meetingChannelId + "/" + messageId;
  }
}

export function meetingSummary(meeting: Meeting) {
  return {
    status: status(meeting), start: meeting.cancelled ? undefined : meeting.confirmed?.start,
    zone: meeting.confirmed?.zone, restaurant: meeting.confirmed?.restaurant.name,
    directions: meeting.confirmed && meetingDirections(meeting.confirmed.restaurant)?.preferred,
    yes: meeting.historical ? undefined : Object.values(meeting.responses).filter(response => response === "yes").length,
  };
}

export function meetingView(config: WebConfig, schedule: Schedule, meetings: Meeting[], month: Month, memberId: string, admin: boolean) {
  const slot = schedule.rotation.find(slot => compareSlots(slot, month) === 0);
  if (!slot) return;
  const meeting = meetings.find(row => compareSlots(row, month) === 0) ?? emptyMeeting(month);
  const canManage = admin || (slot.memberId === memberId && canPickerManage(meeting));
  const canPickBook = getUpcomingMemberSlots([slot], memberId).length === 1;
  const rsvpEnabled = !!meeting.confirmed && !meeting.cancelled && !meeting.historical;
  const awaiting = !rsvpEnabled ? [] : schedule.members.filter(member => !meeting.responses[member.discordId]).map(member => member.name);
  const attending = !rsvpEnabled ? [] : schedule.members.filter(member => meeting.responses[member.discordId] === "yes").map(member => member.name);
  const no = !rsvpEnabled ? 0 : Object.values(meeting.responses).filter(response => response === "no").length;
  const zone = process.env.MEETING_TIMEZONE?.trim() || "America/New_York";
  const decoratePoll = (poll: Meeting["polls"][number], active: boolean) => {
    const options = displayPollOptions(poll.kind, poll.options);
    const plan = active ? meeting.votingPlan : undefined;
    const times = poll.kind === "time" ? plan?.times
      : poll.kind === "combined" ? plan?.combinations.map(option => option.time) : undefined;
    const order = options.map((_, index) => index);
    if (times) {
      order.sort((a, b) => times[poll.candidateIndexes[a]].start.localeCompare(times[poll.candidateIndexes[b]].start));
    }
    const inDisplayOrder = <T>(values: T[]) => order.map(index => values[index]);
    return {
      ...poll, options: inDisplayOrder(options), candidateIndexes: inDisplayOrder(poll.candidateIndexes),
      counts: poll.counts && inDisplayOrder(poll.counts), answerIds: poll.answerIds && inDisplayOrder(poll.answerIds),
      link: discordLink(config, poll.messageId),
    };
  };
  return {
    year: month.year, month: month.month, canManage, canPickBook,
    historicalOnly: admin && (meeting.historical || (!meeting.confirmed && compareSlots(month, currentYearMonth()) < 0)),
    pollZone: meeting.votingPlan?.zone ?? zone,
    picker: schedule.members.find(member => member.discordId === slot.memberId)?.name,
    book: slot.bookTitle || slot.bookUrl ? { title: slot.bookTitle, author: slot.bookAuthor,
      url: slot.bookUrl && goodreadsBookUrl(slot.bookUrl), cover: slot.bookCoverUrl } : undefined,
    status: status(meeting),
    meeting: {
      revision: meeting.revision, confirmed: meeting.confirmed, cancelled: meeting.cancelled, historical: meeting.historical,
      polls: meeting.polls.map(poll => decoratePoll(poll, true)),
      archivedPolls: meeting.archivedPolls.map(poll => decoratePoll(poll, false)),
      ...(canManage && { plan: meeting.plan }),
    },
    location: meeting.confirmed && meetingDirections(meeting.confirmed.restaurant),
    announcement: discordLink(config, meeting.announcementId),
    rsvp: rsvpEnabled ? { attending, awaiting, no, yes: attending.length } : undefined,
    ...(canManage && { restaurants: selectedRestaurants(meetings), defaultTime: "18:00",
      defaultZone: zone, lookup: !!process.env.GOOGLE_PLACES_API_KEY?.trim(), pollsEnabled: !!config.meetingChannelId }),
    ...(admin && { delivery: jobFailures(month) }),
  };
}
