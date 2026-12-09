import { MeetingError, parseMonth } from "./planning.js";
import { recordRsvp } from "./store.js";

type RsvpInteraction = {
  customId: string; guildId: string | null; channelId: string; messageId: string; userId: string;
};

export function applyDiscordRsvp(interaction: RsvpInteraction, scope: { guild: string; channel?: string }): string {
  if (interaction.guildId !== scope.guild || !scope.channel || interaction.channelId !== scope.channel) {
    throw new MeetingError("Use the RSVP buttons in the club's announcement channel.", 403);
  }
  const match = /^dewey-rsvp:(20\d\d-\d\d):(\d{1,10}):(yes|no)(?::[a-f0-9]{24})?$/.exec(interaction.customId);
  const month = match && parseMonth(match[1]);
  if (!match || !month) throw new MeetingError("This RSVP button is invalid.");
  const response = match[3] === "yes" ? "yes" : "no";
  recordRsvp(month, interaction.userId, Number(match[2]), response, interaction.messageId);
  return "RSVP saved: " + (response === "yes" ? "Yes." : "No.");
}
