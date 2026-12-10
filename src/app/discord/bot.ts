import {
  entersState,
  getVoiceConnection,
  joinVoiceChannel,
  VoiceConnectionStatus,
  type VoiceConnection,
} from "@discordjs/voice";
import {
  AttachmentBuilder,
  Client,
  Events,
  GatewayIntentBits,
  GuildMember,
  MessageFlags,
  type ChatInputCommandInteraction,
  type Guild,
  type VoiceBasedChannel,
} from "discord.js";
import { addSpeechEvent, SpeechEvents } from "../../index";
import type VoiceMessage from "../../bot/voiceMessage";
import type { ParakeetRecognizer } from "../asr/parakeet";
import { loadConfig, type AppConfig } from "../config";
import { getRole, getRoles, removeRole, setRole } from "../meeting/roles";
import { MeetingSession } from "../meeting/session";
import { formatDuration, formatSegment } from "../meeting/transcript";
import { processMeeting, type ProcessResult } from "../pipeline";
import {
  formatLive,
  formatStatus,
  isFinished,
  ProgressTracker,
  type LiveMeeting,
} from "../progress";
import { formatMegabytes, MAX_FILE_BYTES, resultFiles } from "./attachments";
import { canControlBot, commandDefinitions, NO_ACCESS } from "./commands";
import {
  getGuildSettings,
  liveChannelFor,
  outputModeFor,
  quietReportsChannel,
  reportsChannelFor,
  usesDrive,
  type OutputMode,
} from "./guildSettings";
import { createSnitch } from "./snitch";

const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Discord message limit is 2000 characters */
const chunkText = (text: string, size = 1900): string[] => {
  const chunks: string[] = [];
  let current = "";
  for (const line of text.split("\n")) {
    if (current && current.length + line.length + 1 > size) {
      chunks.push(current);
      current = "";
    }
    current = current ? `${current}\n${line}` : line.slice(0, size);
  }
  if (current) chunks.push(current);
  return chunks;
};

/**
 * Runs the bot. `config` is only used for the Discord token and the ASR
 * threads (both need a restart); everything else is read from config.json
 * when needed, so /snitch and the CLI change it while the bot runs.
 */
export const runBot = async (
  config: AppConfig,
  asr: ParakeetRecognizer,
): Promise<Client> => {
  if (!config.discordToken) {
    throw new Error(
      "Discord bot token is not set. Run: trans-bot discord token",
    );
  }

  const client = new Client({
    intents: [GatewayIntentBits.Guilds, GatewayIntentBits.GuildVoiceStates],
  });

  /** One meeting per server. Stays here until its notes are posted */
  const sessions = new Map<string, MeetingSession>();
  /** Phrases waiting to be posted when live transcript is on */
  const liveBuffers = new Map<string, string[]>();
  /** Where each meeting is after /meeting stop, for /status */
  const progress = new ProgressTracker();

  /** False when the channel is gone or closed to the bot */
  const post = async (
    channelId: string,
    content: string,
    files: AttachmentBuilder[] = [],
  ): Promise<boolean> => {
    try {
      const channel = await client.channels.fetch(channelId);
      if (!channel?.isSendable()) return false;
      const chunks = chunkText(content);
      for (const [index, chunk] of chunks.entries()) {
        const last = index === chunks.length - 1;
        try {
          await channel.send({
            content: chunk,
            files: last ? files : [],
            allowedMentions: { parse: [] },
          });
        } catch (error) {
          if (!last || !files.length) throw error;
          // Too big for this server's upload limit, most likely: post the text anyway
          console.error(
            `Discord didn't accept the files in ${channelId}:`,
            error,
          );
          await channel.send({
            content: `${chunk}\n⚠️ Discord didn't accept the attached files; they're saved on the server.`,
            allowedMentions: { parse: [] },
          });
        }
      }
      return true;
    } catch (error) {
      console.error(`Could not post to channel ${channelId}:`, error);
      return false;
    }
  };

  /**
   * Posts about a meeting: to the server's reports channel (live phrases to
   * the live channel) when one is set, else where the meeting was started.
   * Returns the channel it was posted in, undefined when it couldn't post.
   */
  const send = async (
    session: MeetingSession,
    content: string,
    files: AttachmentBuilder[] = [],
    kind: "report" | "live" = "report",
  ): Promise<string | undefined> => {
    const settings = getGuildSettings(session.meta.guildId);
    const fallback = session.meta.textChannelId;
    const target =
      kind === "live"
        ? liveChannelFor(settings, fallback)
        : reportsChannelFor(settings, fallback);
    if (await post(target, content, files)) return target;
    // The configured channel is gone or closed to the bot: don't lose the message
    if (target !== fallback && (await post(fallback, content, files)))
      return fallback;
    return undefined;
  };

  /** The meeting as /status shows it while it's still going */
  const liveMeeting = (session: MeetingSession): LiveMeeting | undefined => {
    const { state } = session;
    if (state === "ended") return undefined;
    return {
      state,
      title: session.meta.title,
      channelId: session.meta.voiceChannels.at(-1)?.id,
      recordedSeconds: session.getRecordedSeconds(),
      phrases: session.getSegments().length,
    };
  };

  /** The /status answer: the running meeting and the processing ones (or the last result) */
  const statusText = (guildId: string): string => {
    const session = sessions.get(guildId);
    // Phrases still being recognized after /meeting stop keep coming in
    if (session?.state === "ended") {
      progress.update(session.meta.id, {
        recordedSeconds: session.getRecordedSeconds(),
        phrases: session.getSegments().length,
      });
    }
    return formatStatus({
      live: session ? liveMeeting(session) : undefined,
      processing: progress.forGuild(guildId),
      queued: asr.pendingCount,
    });
  };

  addSpeechEvent(client, {
    speechRecognition: (pcm: Buffer) => asr.recognizeDiscordPcm(pcm),
    // Nothing is recorded or recognized unless a meeting is recording on that server
    shouldProcessSpeech: (_user, connection) =>
      sessions.get(connection.joinConfig.guildId)?.state === "recording",
    ignoreBots: true,
    minimalVoiceMessageDuration: 0.5,
    // Parakeet handles long audio; a longer limit keeps sentences whole
    maximalVoiceMessageDuration: 30,
    silenceDuration: 800,
  });

  client.on(SpeechEvents.speech, (message: VoiceMessage) => {
    const session = sessions.get(message.guild.id);
    if (!session || !session.accepts(message.startTimestamp)) return;
    if (message.error) {
      console.error("Speech recognition failed:", message.error);
      return;
    }
    const text = message.content?.trim();
    if (!text) return;
    const segment = {
      userId: message.author.id,
      speaker:
        message.member?.displayName ??
        message.author.globalName ??
        message.author.username,
      role: getRole(message.guild.id, message.author.id),
      start: message.startTimestamp,
      duration: message.duration,
      text,
    };
    session.addSegment(segment);
    const { liveTranscript, timezone } = loadConfig();
    if (liveTranscript) {
      const buffer = liveBuffers.get(session.meta.id) ?? [];
      buffer.push(formatSegment(segment, timezone));
      liveBuffers.set(session.meta.id, buffer);
    }
  });

  client.on(SpeechEvents.audioStreamError, (error) => {
    console.error("Voice stream error:", error.message);
  });

  // Live transcript can be switched on and off while the bot runs
  setInterval(() => {
    for (const session of sessions.values()) {
      const lines = liveBuffers.get(session.meta.id);
      if (!lines?.length) continue;
      liveBuffers.set(session.meta.id, []);
      void send(session, lines.join("\n"), [], "live");
    }
  }, 10e3).unref();

  /**
   * Joins the channel. When the connection is lost for good (someone kicked
   * the bot), the meeting is kept: /meeting start brings the bot back,
   * only /meeting stop ends it. Being dragged to another channel is a
   * short reconnect, the meeting goes on there.
   */
  const connect = async (
    session: MeetingSession,
    channel: VoiceBasedChannel,
  ): Promise<VoiceConnection> => {
    const connection = joinVoiceChannel({
      channelId: channel.id,
      guildId: channel.guild.id,
      adapterCreator: channel.guild.voiceAdapterCreator,
      selfDeaf: false,
      selfMute: true,
    });
    connection.on(VoiceConnectionStatus.Disconnected, () => {
      void (async () => {
        try {
          await Promise.race([
            entersState(connection, VoiceConnectionStatus.Signalling, 5e3),
            entersState(connection, VoiceConnectionStatus.Connecting, 5e3),
          ]);
        } catch {
          if (connection.state.status !== VoiceConnectionStatus.Destroyed) {
            connection.destroy();
          }
          if (sessions.get(session.meta.guildId) !== session) return;
          if (session.state === "recording" || session.state === "paused") {
            session.setState("disconnected");
            await send(
              session,
              "⚠️ I was disconnected from the voice channel. The meeting is **not over**: `/meeting start` brings me back to your channel, `/meeting stop` ends it and makes the document.",
            );
          }
        }
      })();
    });
    await entersState(connection, VoiceConnectionStatus.Ready, 20e3);
    session.enterVoiceChannel(channel.id, channel.name);
    return connection;
  };

  // Someone dragged the bot to another channel: recording continues there
  client.on(Events.VoiceStateUpdate, (oldState, newState) => {
    if (newState.id !== client.user?.id) return;
    const session = sessions.get(newState.guild.id);
    if (!session || session.state === "ended") return;
    if (
      newState.channel &&
      newState.channelId !== oldState.channelId &&
      oldState.channelId
    ) {
      session.enterVoiceChannel(newState.channel.id, newState.channel.name);
      void send(
        session,
        `🔀 Moved to <#${newState.channel.id}>, still recording the same meeting.`,
      );
    }
  });

  const reply = (
    interaction: ChatInputCommandInteraction,
    content: string,
    ephemeral = false,
  ) =>
    interaction.reply({
      content,
      allowedMentions: { parse: [] },
      ...(ephemeral ? { flags: MessageFlags.Ephemeral } : {}),
    });

  /**
   * Answers a /meeting command. With a reports channel set (other than this
   * one) the answer is only shown to the person and the notice goes there,
   * so the channel where people type commands stays clean.
   */
  const announce = async (
    interaction: ChatInputCommandInteraction,
    session: MeetingSession,
    content: string,
  ) => {
    const target = quietReportsChannel(
      getGuildSettings(session.meta.guildId),
      interaction.channelId,
    );
    if (target) {
      await send(
        session,
        `${content}\n-# <@${interaction.user.id}> used \`/meeting ${interaction.options.getSubcommand()}\``,
      );
    }
    const text = target ? `${content}\n-# Posted in <#${target}>.` : content;
    if (interaction.deferred || interaction.replied) {
      await interaction.editReply({
        content: text,
        allowedMentions: { parse: [] },
      });
      return;
    }
    await reply(interaction, text, Boolean(target));
  };

  /**
   * The end-of-meeting message: Drive link and/or the files themselves,
   * depending on the server's output mode. Returns the channel it went to.
   */
  const postResult = async (
    session: MeetingSession,
    result: ProcessResult,
    output: OutputMode,
  ): Promise<string | undefined> => {
    const title = result.report?.title ?? session.meta.title ?? "Meeting";
    const parts = [
      `📄 **${title}** — ${formatDuration(session.getRecordedSeconds())}, ${session.getSegments().length} phrases`,
    ];
    if (result.driveFolderUrl)
      parts.push(`📁 Google Drive: ${result.driveFolderUrl}`);
    if (result.reportError)
      parts.push(`⚠️ Document not created: ${result.reportError}`);
    if (result.driveError) parts.push(`⚠️ Google Drive: ${result.driveError}`);

    // Without Drive (or with output discord/both) the files come to Discord
    const { attach, tooBig } = resultFiles(result, output);
    if (tooBig.length) {
      const list = tooBig
        .map((file) => `${file.name} (${formatMegabytes(file.bytes)})`)
        .join(", ");
      parts.push(
        `⚠️ Too big for Discord (${formatMegabytes(MAX_FILE_BYTES)} per file), not attached: ${list}. Saved on the server, meeting id \`${session.meta.id}\`.`,
      );
    }
    return send(
      session,
      parts.join("\n"),
      attach.map(
        (file) => new AttachmentBuilder(file.path, { name: file.name }),
      ),
    );
  };

  const finishMeeting = async (session: MeetingSession, guild: Guild) => {
    session.setState("ended");
    getVoiceConnection(guild.id)?.destroy();
    const id = session.meta.id;
    const counts = () => ({
      recordedSeconds: session.getRecordedSeconds(),
      phrases: session.getSegments().length,
    });
    // Read now: keys, folder and output may have changed during the meeting
    const output = outputModeFor(getGuildSettings(session.meta.guildId));
    progress.start(guild.id, {
      meetingId: id,
      title: session.meta.title,
      ...counts(),
      skip: usesDrive(output) ? [] : ["uploading"],
    });

    try {
      // Phrases that were being said at the moment of /meeting stop are still being recognized
      await sleep(1500);
      await asr.idle();
      await sleep(300);

      const lines = liveBuffers.get(id);
      if (lines?.length) await send(session, lines.join("\n"), [], "live");
      liveBuffers.delete(id);

      const result = await processMeeting(session, loadConfig(), {
        log: (line) => console.log(`[${id}] ${line}`),
        drive: usesDrive(output),
        onStage: (stage) => {
          progress.update(id, counts());
          progress.enter(id, stage);
        },
      });
      progress.update(id, counts());
      progress.enter(id, "posting");
      const postedIn = await postResult(session, result, output);
      if (!postedIn) {
        throw new Error(
          "Could not post the result in Discord: the channel is gone or closed to the bot",
        );
      }
      progress.finish(id, result, postedIn);
    } catch (error) {
      console.error("Processing failed:", error);
      const message = error instanceof Error ? error.message : String(error);
      progress.fail(id, message);
      await send(
        session,
        `⚠️ Could not process the meeting: ${message}\nThe recording is saved on the server, id: \`${id}\`. Try again with \`/snitch report\`.`,
      );
    } finally {
      sessions.delete(session.meta.guildId);
    }
  };

  const handleMeeting = async (interaction: ChatInputCommandInteraction) => {
    const guild = interaction.guild;
    if (!guild)
      return reply(interaction, "This command only works in a server.", true);
    const session = sessions.get(guild.id);
    const sub = interaction.options.getSubcommand();

    if (sub === "start") {
      const member =
        interaction.member instanceof GuildMember
          ? interaction.member
          : await guild.members.fetch(interaction.user.id);
      const channel = member.voice.channel;
      if (!channel)
        return reply(interaction, "Join a voice channel first.", true);

      if (session?.state === "ended") {
        return reply(
          interaction,
          "Still processing the previous meeting, try again in a minute. `/status` shows how far along it is.",
          true,
        );
      }
      const quiet = quietReportsChannel(
        getGuildSettings(guild.id),
        interaction.channelId,
      )
        ? { flags: MessageFlags.Ephemeral as const }
        : {};
      if (session?.state === "disconnected") {
        await interaction.deferReply(quiet);
        await connect(session, channel);
        session.setState("recording");
        return announce(
          interaction,
          session,
          `🔴 Back in <#${channel.id}>, continuing the same meeting.`,
        );
      }
      if (session) {
        const current = session.meta.voiceChannels.at(-1);
        return reply(
          interaction,
          `A meeting is already running in <#${current?.id}>. Drag me over or use \`/meeting stop\`.`,
          true,
        );
      }

      await interaction.deferReply(quiet);
      const textChannelId = interaction.channelId;
      const newSession = MeetingSession.create({
        guildId: guild.id,
        guildName: guild.name,
        textChannelId,
        voiceChannels: [],
        title: interaction.options.getString("title") ?? undefined,
        startedBy: interaction.user.id,
      });
      sessions.set(guild.id, newSession);
      try {
        await connect(newSession, channel);
      } catch (error) {
        sessions.delete(guild.id);
        getVoiceConnection(guild.id)?.destroy();
        console.error("Could not join the voice channel:", error);
        return interaction.editReply(
          "Could not join the voice channel. Check that the bot has the Connect and View Channel permissions.",
        );
      }
      return announce(
        interaction,
        newSession,
        `🔴 **Recording and transcribing** in <#${channel.id}>. Everything said there goes into the meeting document.\n\`/meeting pause\` · \`/meeting resume\` · \`/meeting stop\``,
      );
    }

    if (sub === "status") {
      const live = session ? liveMeeting(session) : undefined;
      if (live) return reply(interaction, formatLive(live), true);
      // After /meeting stop: how far the document is
      const processing = progress
        .forGuild(guild.id)
        .some((meeting) => !isFinished(meeting));
      if (processing) return reply(interaction, statusText(guild.id), true);
    }

    if (!session || session.state === "ended") {
      return reply(
        interaction,
        "No meeting is being recorded. Use `/meeting start` to begin.",
        true,
      );
    }

    if (sub === "pause") {
      if (session.state === "paused")
        return reply(interaction, "Already paused.", true);
      if (session.state === "disconnected") {
        return reply(
          interaction,
          "I was disconnected from the channel, nothing is being recorded anyway.",
          true,
        );
      }
      session.setState("paused");
      return announce(
        interaction,
        session,
        "⏸ Paused: voice is not recorded. Use `/meeting resume` to continue.",
      );
    }

    if (sub === "resume") {
      if (session.state === "recording")
        return reply(interaction, "Already recording.", true);
      if (session.state === "disconnected") {
        return reply(
          interaction,
          "I was disconnected from the channel. Use `/meeting start` to bring me back.",
          true,
        );
      }
      session.setState("recording");
      return announce(interaction, session, "🔴 Recording again.");
    }

    if (sub === "stop") {
      await announce(
        interaction,
        session,
        "⏹ Meeting ended. Making the document, this takes a minute or two… `/status` shows the progress.",
      );
      await finishMeeting(session, guild);
    }
    return undefined;
  };

  const handleRole = async (interaction: ChatInputCommandInteraction) => {
    const guild = interaction.guild;
    if (!guild)
      return reply(interaction, "This command only works in a server.", true);
    const sub = interaction.options.getSubcommand();
    // With a reports channel the command channel stays clean
    const quiet = Boolean(getGuildSettings(guild.id).reportsChannelId);
    if (sub === "set") {
      const user = interaction.options.getUser("user", true);
      const role = interaction.options.getString("role", true).trim();
      setRole(guild.id, user.id, role);
      return reply(interaction, `<@${user.id}> — **${role}**`, quiet);
    }
    if (sub === "remove") {
      const user = interaction.options.getUser("user", true);
      removeRole(guild.id, user.id);
      return reply(interaction, `Removed the role of <@${user.id}>.`, quiet);
    }
    const roles = Object.entries(getRoles(guild.id));
    return reply(
      interaction,
      roles.length
        ? roles.map(([userId, role]) => `<@${userId}> — ${role}`).join("\n")
        : "No roles yet. Use `/role set` to add one.",
      true,
    );
  };

  /** /status: for everyone, only shown to the person who asked */
  const handleStatus = (interaction: ChatInputCommandInteraction) => {
    const guild = interaction.guild;
    if (!guild)
      return reply(interaction, "This command only works in a server.", true);
    return reply(interaction, statusText(guild.id), true);
  };

  const snitch = createSnitch({
    client,
    runningAsrThreads: config.asrThreads,
    isActive: (meetingId) =>
      [...sessions.values()].some((session) => session.meta.id === meetingId),
    postResult,
    progress,
  });

  client.on(Events.InteractionCreate, (interaction) => {
    // Only the server owner and members with Manage Server may use the bot.
    // Commands are hidden from everyone else by default; this also blocks
    // anyone a server admin re-enabled them for in Integrations.
    if (
      (interaction.isAutocomplete() || interaction.isChatInputCommand()) &&
      !canControlBot(interaction.memberPermissions)
    ) {
      if (interaction.isAutocomplete()) {
        interaction.respond([]).catch(() => undefined);
      } else {
        reply(interaction, NO_ACCESS, true).catch(() => undefined);
      }
      return;
    }
    if (interaction.isAutocomplete()) {
      if (interaction.commandName === "snitch") {
        snitch.autocomplete(interaction).catch((error: unknown) => {
          console.error("/snitch autocomplete failed:", error);
        });
      }
      return;
    }
    if (!interaction.isChatInputCommand()) return;
    const handlers: Partial<
      Record<
        string,
        (interaction: ChatInputCommandInteraction) => Promise<unknown>
      >
    > = {
      help: snitch.help,
      meeting: handleMeeting,
      role: handleRole,
      snitch: snitch.handle,
      status: handleStatus,
    };
    const handler = handlers[interaction.commandName];
    handler?.(interaction).catch(async (error: unknown) => {
      console.error(`/${interaction.commandName} failed:`, error);
      const content = "⚠️ Something went wrong, details are in the bot logs.";
      if (interaction.deferred || interaction.replied) {
        await interaction
          .followUp({ content, flags: MessageFlags.Ephemeral })
          .catch(() => undefined);
      } else {
        await reply(interaction, content, true).catch(() => undefined);
      }
    });
  });

  // Per-server commands appear instantly, global ones can take a while
  const registerCommands = async (guild: Guild) => {
    try {
      await guild.commands.set(commandDefinitions);
    } catch (error) {
      console.error(`Could not register commands on ${guild.name}:`, error);
    }
  };
  client.once(
    Events.ClientReady,
    (ready) =>
      void (async () => {
        console.log(
          `Logged in as ${ready.user.tag}, servers: ${ready.guilds.cache.size}`,
        );
        for (const guild of ready.guilds.cache.values())
          await registerCommands(guild);
      })(),
  );
  client.on(Events.GuildCreate, (guild) => void registerCommands(guild));

  await client.login(config.discordToken);
  return client;
};
