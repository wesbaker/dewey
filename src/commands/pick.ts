import { SlashCommandBuilder } from "discord.js";
import type { Command } from "../types.js";
import { MONTH_CHOICES, formatSlot } from "../types.js";
import { readSchedule, updateBookPick } from "../data.js";
import { currentYearMonth, getUpcomingMemberSlots } from "../rotation.js";
import { config } from "../config.js";
import { getGoodreadsBook, goodreadsBookUrl } from "../goodreads.js";
import { buildBookEmbed } from "../book-embed.js";

export default {
  data: new SlashCommandBuilder()
    .setName("pick")
    .setDescription("Set your book pick (Goodreads URL)")
    .addStringOption((opt) =>
      opt
        .setName("url")
        .setDescription("Goodreads URL for the book")
        .setRequired(true)
    )
    .addStringOption((opt) =>
      opt
        .setName("month")
        .setDescription("Month (admin only — defaults to your assigned month)")
        .addChoices(...MONTH_CHOICES)
    )
    .addIntegerOption((opt) =>
      opt
        .setName("year")
        .setDescription("Year (admin only — defaults to your assigned month)")
        .setMinValue(2025)
        .setMaxValue(2035)
    ),

  async execute(interaction) {
    const url = goodreadsBookUrl(interaction.options.getString("url", true));
    const monthStr = interaction.options.getString("month");
    const yearOpt = interaction.options.getInteger("year");
    const userId = interaction.user.id;
    const isAdmin = userId === config.adminDiscordId;

    if (!url) {
      await interaction.reply({
        content: "Use a Goodreads book page URL.",
        ephemeral: true,
      });
      return;
    }

    // Defer since Goodreads scraping may take a moment
    await interaction.deferReply();

    const schedule = readSchedule();
    const { year: nowYear, month: nowMonth } = currentYearMonth();

    let targetSlot;

    if (monthStr && yearOpt) {
      // Explicit month+year — admin only
      if (!isAdmin) {
        await interaction.editReply(
          "Only an admin can specify a month and year. Just use `/pick <url>` to set the book for your assigned month."
        );
        return;
      }
      const month = parseInt(monthStr, 10);
      targetSlot = schedule.rotation.find(
        (s) => s.year === yearOpt && s.month === month
      );
      if (!targetSlot) {
        await interaction.editReply(
          `No one is assigned to ${formatSlot(yearOpt, month)}.`
        );
        return;
      }
    } else if (monthStr || yearOpt) {
      await interaction.editReply(
        "Please provide both month and year, or neither (to use your assigned month)."
      );
      return;
    } else {
      [targetSlot] = getUpcomingMemberSlots(schedule.rotation, userId, { year: nowYear, month: nowMonth });
      if (!targetSlot) {
        await interaction.editReply(
          "You don't have an upcoming slot in the rotation. Ask an admin to assign you one."
        );
        return;
      }
    }

    const book = await getGoodreadsBook(url);
    if (!updateBookPick(targetSlot, url, book?.title, book?.cover, book?.author)) {
      await interaction.editReply("That assignment changed while checking Goodreads. Please try again.");
      return;
    }

    const slot = { ...targetSlot, bookUrl: url, bookTitle: book?.title };
    const member = schedule.members.find(
      (m) => m.discordId === slot.memberId
    );
    const label = formatSlot(slot.year, slot.month);
    const embed = buildBookEmbed({
      slot,
      member,
      label,
      embedTitle: `📚 Book Picked: ${label}`,
    });

    await interaction.editReply({ embeds: [embed] });
  },
} satisfies Command;
