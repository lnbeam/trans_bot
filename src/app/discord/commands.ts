import {
  ChannelType,
  InteractionContextType,
  PermissionFlagsBits,
  SlashCommandBuilder,
  type SlashCommandChannelOption,
} from "discord.js";

/**
 * Every command is hidden from members without Manage Server (the owner and
 * Administrator always have it). Server admins can open commands to more roles
 * in Server Settings → Integrations → Snitch; the bot itself does not re-check.
 */
export const helpCommand = new SlashCommandBuilder()
  .setName("help")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setDescription("How to use Snitch (and what's left to set up)")
  .setContexts(InteractionContextType.Guild);

/** The running meeting and how far its notes are */
export const statusCommand = new SlashCommandBuilder()
  .setName("status")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setDescription(
    "The current meeting and how far its notes are (transcribing, Claude, Drive, posting)",
  )
  .setContexts(InteractionContextType.Guild);

export const meetingCommand = new SlashCommandBuilder()
  .setName("meeting")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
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
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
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

/** Channels the bot can post text to */
const TEXT_CHANNELS = [
  ChannelType.GuildText,
  ChannelType.GuildAnnouncement,
  ChannelType.GuildVoice,
] as const;

const channelOption =
  (description: string) => (option: SlashCommandChannelOption) =>
    option
      .setName("channel")
      .setDescription(description)
      .addChannelTypes(...TEXT_CHANNELS)
      .setRequired(false);

/**
 * Bot settings from Discord. Only people with Manage Server see it by
 * default; server admins can change that in Server Settings → Integrations.
 */
export const snitchCommand = new SlashCommandBuilder()
  .setName("snitch")
  .setDescription("Manage the bot: settings, Google Drive, Claude, meetings")
  .setDefaultMemberPermissions(PermissionFlagsBits.ManageGuild)
  .setContexts(InteractionContextType.Guild)
  .addSubcommand((sub) =>
    sub.setName("show").setDescription("Everything the bot knows and uses"),
  )
  .addSubcommand((sub) =>
    sub
      .setName("reports-channel")
      .setDescription(
        "Where meeting notices and results go (empty = where /meeting was used)",
      )
      .addChannelOption(channelOption("Reports channel; leave empty to reset")),
  )
  .addSubcommand((sub) =>
    sub
      .setName("admin-channel")
      .setDescription("Allow /snitch only in one channel (empty = any channel)")
      .addChannelOption(channelOption("Admin channel; leave empty to reset")),
  )
  .addSubcommand((sub) =>
    sub
      .setName("live-channel")
      .setDescription(
        "Where live transcript goes (empty = the reports channel)",
      )
      .addChannelOption(channelOption("Live channel; leave empty to reset")),
  )
  .addSubcommand((sub) =>
    sub
      .setName("output")
      .setDescription(
        "Where meeting results go: Discord (default), Google Drive, or both",
      )
      .addStringOption((option) =>
        option
          .setName("mode")
          .setDescription("discord (default, files attached), drive, or both")
          .setRequired(true)
          .addChoices(
            { name: "discord", value: "discord" },
            { name: "drive", value: "drive" },
            { name: "both", value: "both" },
          ),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("drive-folder")
      .setDescription("Google Drive folder for meetings")
      .addStringOption((option) =>
        option
          .setName("folder")
          .setDescription("Folder link, folder id, or root (top of My Drive)")
          .setRequired(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("google-client")
      .setDescription("Set the Google OAuth client ID and secret"),
  )
  .addSubcommand((sub) =>
    sub
      .setName("google-login")
      .setDescription("Connect a Google account: get the sign-in link"),
  )
  .addSubcommand((sub) =>
    sub
      .setName("google-code")
      .setDescription("Finish the Google sign-in: paste the address you got"),
  )
  .addSubcommand((sub) =>
    sub.setName("google-logout").setDescription("Forget the Google sign-in"),
  )
  .addSubcommand((sub) =>
    sub.setName("claude-key").setDescription("Set the Claude API key"),
  )
  .addSubcommand((sub) =>
    sub
      .setName("timezone")
      .setDescription("Time zone for dates in documents")
      .addStringOption((option) =>
        option
          .setName("zone")
          .setDescription("IANA time zone, e.g. Europe/Kyiv")
          .setRequired(true)
          .setAutocomplete(true),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("live-transcript")
      .setDescription("Post recognized phrases during the meeting")
      .addStringOption((option) =>
        option
          .setName("state")
          .setDescription("on or off")
          .setRequired(true)
          .addChoices(
            { name: "on", value: "on" },
            { name: "off", value: "off" },
          ),
      ),
  )
  .addSubcommand((sub) =>
    sub
      .setName("asr-threads")
      .setDescription("CPU threads for speech recognition (needs a restart)")
      .addIntegerOption((option) =>
        option
          .setName("threads")
          .setDescription("1 to 8")
          .setRequired(true)
          .setMinValue(1)
          .setMaxValue(8),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName("meetings").setDescription("The last 10 meetings"),
  )
  .addSubcommand((sub) =>
    sub
      .setName("report")
      .setDescription("Make the document again for a saved meeting")
      .addStringOption((option) =>
        option
          .setName("id")
          .setDescription("Meeting id (see /snitch meetings)")
          .setRequired(true)
          .setAutocomplete(true),
      ),
  )
  .addSubcommand((sub) =>
    sub.setName("invite").setDescription("Link that adds the bot to a server"),
  )
  .addSubcommandGroup((group) =>
    group
      .setName("servers")
      .setDescription("Bot owner only: servers allowed to use the bot")
      .addSubcommand((sub) =>
        sub
          .setName("list")
          .setDescription("Allowed servers and recent requests"),
      )
      .addSubcommand((sub) =>
        sub
          .setName("allow")
          .setDescription("Allow a server; then it can invite the bot again")
          .addStringOption((option) =>
            option
              .setName("id")
              .setDescription("Server id (from the DM or the requests list)")
              .setRequired(true)
              .setAutocomplete(true),
          ),
      )
      .addSubcommand((sub) =>
        sub
          .setName("remove")
          .setDescription("Take a server off the list; the bot leaves it")
          .addStringOption((option) =>
            option
              .setName("id")
              .setDescription("Server id")
              .setRequired(true)
              .setAutocomplete(true),
          ),
      ),
  );

export const commandDefinitions = [
  helpCommand.toJSON(),
  statusCommand.toJSON(),
  meetingCommand.toJSON(),
  roleCommand.toJSON(),
  snitchCommand.toJSON(),
];
