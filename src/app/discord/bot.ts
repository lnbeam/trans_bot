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
import type { AppConfig } from "../config";
import { getRole, getRoles, removeRole, setRole } from "../meeting/roles";
import { MeetingSession } from "../meeting/session";
import { formatDuration, formatSegment } from "../meeting/transcript";
import { processMeeting } from "../pipeline";
import { commandDefinitions } from "./commands";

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

  const send = async (
    session: MeetingSession,
    content: string,
    files: AttachmentBuilder[] = [],
  ) => {
    try {
      const channel = await client.channels.fetch(session.meta.textChannelId);
      if (channel?.isSendable()) {
        const chunks = chunkText(content);
        for (const [index, chunk] of chunks.entries()) {
          await channel.send({
            content: chunk,
            files: index === chunks.length - 1 ? files : [],
            allowedMentions: { parse: [] },
          });
        }
      }
    } catch (error) {
      console.error("Could not post to Discord:", error);
    }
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
    if (config.liveTranscript) {
      const buffer = liveBuffers.get(session.meta.id) ?? [];
      buffer.push(formatSegment(segment, config.timezone));
      liveBuffers.set(session.meta.id, buffer);
    }
  });

  client.on(SpeechEvents.audioStreamError, (error) => {
    console.error("Voice stream error:", error.message);
  });

  if (config.liveTranscript) {
    setInterval(() => {
      for (const session of sessions.values()) {
        const lines = liveBuffers.get(session.meta.id);
        if (!lines?.length) continue;
        liveBuffers.set(session.meta.id, []);
        void send(session, lines.join("\n"));
      }
    }, 10e3).unref();
  }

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
              "⚠️ Мене відключили від голосового каналу. Мітинг **не завершено**: `/meeting start` — повернути мене у твій канал, `/meeting stop` — завершити й зробити документ.",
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
        `🔀 Мене перенесли в <#${newState.channel.id}>, продовжую запис цього ж мітингу.`,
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

  const finishMeeting = async (session: MeetingSession, guild: Guild) => {
    session.setState("ended");
    getVoiceConnection(guild.id)?.destroy();
    // Phrases that were being said at the moment of /meeting stop are still being recognized
    await sleep(1500);
    await asr.idle();
    await sleep(300);

    const lines = liveBuffers.get(session.meta.id);
    if (lines?.length) await send(session, lines.join("\n"));
    liveBuffers.delete(session.meta.id);

    try {
      const result = await processMeeting(session, config, (line) =>
        console.log(`[${session.meta.id}] ${line}`),
      );
      const title = result.report?.title ?? session.meta.title ?? "Мітинг";
      const parts = [
        `📄 **${title}** — ${formatDuration(session.getRecordedSeconds())}, фраз: ${session.getSegments().length}`,
      ];
      if (result.driveFolderUrl)
        parts.push(`📁 Google Drive: ${result.driveFolderUrl}`);
      if (result.reportError)
        parts.push(`⚠️ Документ не зроблено: ${result.reportError}`);
      if (result.driveError)
        parts.push(`⚠️ Google Drive: ${result.driveError}`);

      // Without Drive the files come to Discord, so nothing is lost
      const files: AttachmentBuilder[] = [];
      if (!result.driveFolderUrl) {
        files.push(
          new AttachmentBuilder(result.files.transcript, {
            name: "transcript.txt",
          }),
        );
        if (result.files.markdown) {
          files.push(
            new AttachmentBuilder(result.files.markdown, { name: "report.md" }),
          );
        }
      }
      await send(session, parts.join("\n"), files);
    } catch (error) {
      console.error("Processing failed:", error);
      await send(
        session,
        `⚠️ Не вдалося обробити мітинг: ${error instanceof Error ? error.message : String(error)}\nЗапис збережено на сервері, id: \`${session.meta.id}\` (trans-bot report ${session.meta.id}).`,
      );
    } finally {
      sessions.delete(session.meta.guildId);
    }
  };

  const handleMeeting = async (interaction: ChatInputCommandInteraction) => {
    const guild = interaction.guild;
    if (!guild)
      return reply(interaction, "Ця команда працює лише на сервері.", true);
    const session = sessions.get(guild.id);
    const sub = interaction.options.getSubcommand();

    if (sub === "start") {
      const member =
        interaction.member instanceof GuildMember
          ? interaction.member
          : await guild.members.fetch(interaction.user.id);
      const channel = member.voice.channel;
      if (!channel)
        return reply(interaction, "Спочатку зайди в голосовий канал.", true);

      if (session?.state === "ended") {
        return reply(
          interaction,
          "Ще обробляю попередній мітинг, спробуй за хвилину.",
          true,
        );
      }
      if (session?.state === "disconnected") {
        await interaction.deferReply();
        await connect(session, channel);
        session.setState("recording");
        return interaction.editReply(
          `🔴 Повернувся в <#${channel.id}>, продовжую той самий мітинг.`,
        );
      }
      if (session) {
        const current = session.meta.voiceChannels.at(-1);
        return reply(
          interaction,
          `Мітинг уже йде в <#${current?.id}>. Перетягни мене або \`/meeting stop\`.`,
          true,
        );
      }

      await interaction.deferReply();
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
          "Не вдалося зайти в голосовий канал. Перевір, що в бота є права Connect і View Channel.",
        );
      }
      return interaction.editReply(
        `🔴 **Іде запис і транскрипція** в <#${channel.id}>. Усе, що тут кажуть, потрапить у документ мітингу.\n\`/meeting pause\` · \`/meeting resume\` · \`/meeting stop\``,
      );
    }

    if (!session || session.state === "ended") {
      return reply(
        interaction,
        "Зараз мітинг не записується. `/meeting start` — почати.",
        true,
      );
    }

    if (sub === "pause") {
      if (session.state === "paused")
        return reply(interaction, "Вже на паузі.", true);
      if (session.state === "disconnected") {
        return reply(
          interaction,
          "Мене відключили від каналу, запис і так не йде.",
          true,
        );
      }
      session.setState("paused");
      return reply(
        interaction,
        "⏸ Пауза: голос не записується. `/meeting resume` — продовжити.",
      );
    }

    if (sub === "resume") {
      if (session.state === "recording")
        return reply(interaction, "Запис і так іде.", true);
      if (session.state === "disconnected") {
        return reply(
          interaction,
          "Мене відключили від каналу. `/meeting start` — повернути мене.",
          true,
        );
      }
      session.setState("recording");
      return reply(interaction, "🔴 Продовжую запис.");
    }

    if (sub === "status") {
      const states = {
        recording: "🔴 запис",
        paused: "⏸ пауза",
        disconnected: "⚠️ бота відключили",
        ended: "обробка",
      };
      const channel = session.meta.voiceChannels.at(-1);
      return reply(
        interaction,
        `${states[session.state]} · <#${channel?.id}> · ${formatDuration(session.getRecordedSeconds())} · фраз: ${session.getSegments().length}`,
        true,
      );
    }

    if (sub === "stop") {
      await reply(
        interaction,
        "⏹ Мітинг завершено. Роблю документ, це займе хвилину-дві…",
      );
      await finishMeeting(session, guild);
    }
    return undefined;
  };

  const handleRole = async (interaction: ChatInputCommandInteraction) => {
    const guild = interaction.guild;
    if (!guild)
      return reply(interaction, "Ця команда працює лише на сервері.", true);
    const sub = interaction.options.getSubcommand();
    if (sub === "set") {
      const user = interaction.options.getUser("user", true);
      const role = interaction.options.getString("role", true).trim();
      setRole(guild.id, user.id, role);
      return reply(interaction, `<@${user.id}> — **${role}**`);
    }
    if (sub === "remove") {
      const user = interaction.options.getUser("user", true);
      removeRole(guild.id, user.id);
      return reply(interaction, `Роль <@${user.id}> прибрано.`);
    }
    const roles = Object.entries(getRoles(guild.id));
    return reply(
      interaction,
      roles.length
        ? roles.map(([userId, role]) => `<@${userId}> — ${role}`).join("\n")
        : "Ролей ще немає. `/role set` — задати.",
      true,
    );
  };

  client.on(Events.InteractionCreate, (interaction) => {
    if (!interaction.isChatInputCommand()) return;
    const handler =
      interaction.commandName === "meeting"
        ? handleMeeting
        : interaction.commandName === "role"
          ? handleRole
          : undefined;
    handler?.(interaction).catch(async (error: unknown) => {
      console.error(`/${interaction.commandName} failed:`, error);
      const content = "⚠️ Щось пішло не так, деталі в логах бота.";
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
