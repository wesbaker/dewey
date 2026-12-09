import "dotenv/config";
import {
  Client,
  Collection,
  GatewayIntentBits,
  MessageFlags,
  REST,
  Routes,
} from "discord.js";
import { readdirSync } from "node:fs";
import { resolve, dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import type { Command } from "./types.js";
import { config } from "./config.js";
import { startWebServer } from "./web/server.js";
import { webConfig } from "./web/auth.js";
import { discordMeetings } from "./meetings/discord.js";
import { applyDiscordRsvp } from "./meetings/interactions.js";
import { MeetingError } from "./meetings/planning.js";
import { runMeetingWorker } from "./meetings/worker.js";
import { initializeDataStore } from "./data.js";
import { initScheduler, runDueNotifications } from "./scheduler.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

initializeDataStore();

// Load all command files dynamically
const commands = new Collection<string, Command>();
const commandData: unknown[] = [];
const commandsDir = resolve(__dirname, "commands");

for (const file of readdirSync(commandsDir).filter(
  (f) => f.endsWith(".ts") || f.endsWith(".js")
)) {
  const filePath = resolve(commandsDir, file);
  const mod = await import(pathToFileURL(filePath).href);
  const command: Command = mod.default;
  commands.set(command.data.name, command);
  commandData.push(command.data.toJSON());
}

// Register slash commands with Discord (guild-scoped = instant)
const rest = new REST().setToken(config.discordToken);
await rest.put(
  Routes.applicationGuildCommands(config.applicationId, config.serverId),
  {
  body: commandData,
  }
);
console.log(`[dewey] Registered ${commandData.length} slash commands`);

// Create the bot client (only needs Guilds intent for slash commands)
const client = new Client({ intents: [GatewayIntentBits.Guilds] });

const meetingChannel = process.env.MEETING_CHANNEL_ID?.trim();
const memberRole = process.env.MEETING_MEMBER_ROLE_ID?.trim();
const calendarToken = process.env.MEETING_CALENDAR_TOKEN?.trim();

client.once("clientReady", () => {
  console.log(`[dewey] Online as ${client.user?.tag}`);
  initScheduler(client);
  startWebServer(config.applicationId, {
    guildId: config.serverId, meetingChannelId: meetingChannel,
    calendarToken: calendarToken && /^[\w-]{32,128}$/.test(calendarToken) ? calendarToken : undefined,
    isAdmin: async (id) => {
      try {
        const guild = await client.guilds.fetch(config.serverId);
        return (await guild.members.fetch({ user: id, force: true })).permissions.has("Administrator");
      } catch (error) {
        if (!(typeof error === "object" && error && "status" in error && error.status === 404)) {
          console.error("[dewey meeting] Could not verify Discord permissions:", error);
        }
        return false;
      }
    },
  });
  if (calendarToken && !/^[\w-]{32,128}$/.test(calendarToken)) {
    console.error("[dewey meeting] MEETING_CALENDAR_TOKEN must contain 32–128 URL-safe characters.");
  }
  if (meetingChannel) {
    try {
      const web = webConfig(config.applicationId);
      if (!web) throw new Error("The meeting worker requires WEB_PUBLIC_URL.");
      const discord = discordMeetings(rest, {
        guild: config.serverId, channel: meetingChannel, role: memberRole,
        bot: client.user!.id, baseUrl: web.baseUrl,
      });
      let running = false;
      const tick = async () => {
        if (running) return;
        running = true;
        try { await runMeetingWorker(discord); }
        catch (error) { console.error("[dewey meeting] Worker failed:", error); }
        finally { running = false; }
      };
      void tick();
      setInterval(() => void tick(), 15_000).unref();
    } catch (error) {
      console.error("[dewey meeting] Could not start worker:", error);
    }
  }
  void runDueNotifications(client).catch((error) => {
    console.error("[scheduler] startup worker failed:", error);
  });
});

client.on("interactionCreate", async (interaction) => {
  if (interaction.isButton() && interaction.customId.startsWith("dewey-rsvp:")) {
    let content: string;
    try {
      content = applyDiscordRsvp({
        customId: interaction.customId, guildId: interaction.guildId, channelId: interaction.channelId,
        messageId: interaction.message.id, userId: interaction.user.id,
      }, { guild: config.serverId, channel: meetingChannel });
    } catch (error) {
      if (!(error instanceof MeetingError)) console.error("[dewey meeting] RSVP failed:", error);
      content = error instanceof MeetingError ? error.message : "Dewey could not save your RSVP. Try again.";
    }
    await interaction.reply({ content, flags: MessageFlags.Ephemeral }).catch(error => {
      console.error("[dewey meeting] RSVP reply failed:", error);
    });
    return;
  }
  if (!interaction.isChatInputCommand()) return;

  const command = commands.get(interaction.commandName);
  if (!command) return;

  // Admin gate
  if (command.adminOnly) {
    const member = interaction.member;
    const hasAdmin =
      member &&
      "permissions" in member &&
      typeof member.permissions !== "string" &&
      member.permissions.has("Administrator");

    if (!hasAdmin) {
      await interaction.reply({
        content: "This command requires the Administrator permission.",
        ephemeral: true,
      });
      return;
    }
  }

  try {
    await command.execute(interaction);
  } catch (err) {
    console.error(`[dewey] Error in /${interaction.commandName}:`, err);
    try {
      const msg = {
        content: "Something went wrong. Check the bot logs.",
        ephemeral: true,
      };
      if (interaction.replied || interaction.deferred) {
        await interaction.followUp(msg);
      } else {
        await interaction.reply(msg);
      }
    } catch {
      // Interaction expired before we could reply — nothing to do
    }
  }
});

client.on("error", (err) => {
  console.error("[dewey] Client error:", err);
});

await client.login(config.discordToken);
