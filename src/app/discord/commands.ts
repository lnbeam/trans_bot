import { SlashCommandBuilder } from "discord.js";

export const meetingCommand = new SlashCommandBuilder()
  .setName("meeting")
  .setDescription("Record and transcribe a voice meeting")
  .addSubcommand((sub) =>
    sub
      .setName("start")
      .setDescription("Join your voice channel and start recording")
      .addStringOption((option) =>
        option
          .setName("title")
          .setDescription("Meeting title (optional)")
          .setRequired(false),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("stop")
      .setDescription("Stop recording and make the meeting notes"),
  )
  .addSubcommand((sub) =>
    sub
      .setName("pause")
      .setDescription("Pause recording, the meeting continues"),
  )
  .addSubcommand((sub) =>
    sub.setName("resume").setDescription("Continue recording after a pause"),
  )
  .addSubcommand((sub) =>
    sub.setName("status").setDescription("What is being recorded right now"),
  );

export const roleCommand = new SlashCommandBuilder()
  .setName("role")
  .setDescription("Roles of people in meeting notes")
  .addSubcommand((sub) =>
    sub
      .setName("set")
      .setDescription("Set someone's role, e.g. Producer, Lead Programmer")
      .addUserOption((option) =>
        option.setName("user").setDescription("Who").setRequired(true),
      )
      .addStringOption((option) =>
        option
          .setName("role")
          .setDescription("Role")
          .setRequired(true)
          .setMaxLength(60),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("remove")
      .setDescription("Remove someone's role")
      .addUserOption((option) =>
        option.setName("user").setDescription("Who").setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName("list").setDescription("All roles on this server"),
  );

export const commandDefinitions = [
  meetingCommand.toJSON(),
  roleCommand.toJSON(),
];
