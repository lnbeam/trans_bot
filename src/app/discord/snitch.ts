import {
  LabelBuilder,
  MessageFlags,
  ModalBuilder,
  PermissionFlagsBits,
  TextInputBuilder,
  TextInputStyle,
  type AutocompleteInteraction,
  type ChatInputCommandInteraction,
  type Client,
  type ModalSubmitInteraction,
} from "discord.js";
import {
  checkDrive,
  envOverrides,
  folderLink,
  isMeetingId,
  listMeetings,
  reprocessMeeting,
  setDriveFolder,
  settings,
  type EnvOverride,
} from "../admin";
import { isModelPresent } from "../asr/download";
import {
  getHome,
  getModelDir,
  loadConfig,
  mask,
  updateConfig,
} from "../config";
import {
  createAuthRequest,
  exchangeAuthCode,
  parseAuthResponse,
  type AuthRequest,
} from "../google/oauth";
import { getRoles } from "../meeting/roles";
import type { MeetingSession } from "../meeting/session";
import { formatDate, formatDuration } from "../meeting/transcript";
import type { ProcessResult } from "../pipeline";
import type { ProgressTracker } from "../progress";
import { checkClaudeKey, MODEL } from "../report/claude";
import {
  DEFAULT_OUTPUT,
  getGuildSettings,
  outputModeFor,
  parseOutputMode,
  reportsChannelFor,
  updateGuildSettings,
  usesDrive,
  type GuildSettings,
  type OutputMode,
} from "./guildSettings";
import { botInviteLink, type ServerGate } from "./serverGate";
import {
  isServerId,
  readServers,
  serverLabel,
  type ServersFile,
} from "./servers";

/** A Google sign-in link is good for this long; then google-login again */
const LOGIN_TTL_MS = 15 * 60e3;
/** How long a modal (key, client, code) waits for Submit */
const MODAL_TTL_MS = 10 * 60e3;

type Interaction = ChatInputCommandInteraction<"cached">;

interface PendingLogin {
  request: AuthRequest;
  clientId: string;
  clientSecret: string;
  expires: number;
}

export interface SnitchDeps {
  client: Client;
  /** ASR threads the running bot was started with */
  runningAsrThreads: number;
  /** Whether a meeting is being recorded or processed right now */
  isActive: (meetingId: string) => boolean;
  /** Posts a finished meeting the same way /meeting stop does; the channel it went to */
  postResult: (
    session: MeetingSession,
    result: ProcessResult,
    output: OutputMode,
  ) => Promise<string | undefined>;
  /** Processing stages, shown by /status */
  progress: ProgressTracker;
  /** Allowed servers: owner check, allow, remove */
  servers: ServerGate;
}

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** Admin answers are only ever shown to the person who asked */
const say = (
  interaction: Interaction | ModalSubmitInteraction,
  text: string,
) => {
  // Discord's limit; long Google error bodies would break the reply
  const content = text.length > 2000 ? `${text.slice(0, 1997)}…` : text;
  return interaction.deferred || interaction.replied
    ? interaction.editReply({ content, allowedMentions: { parse: [] } })
    : interaction.reply({
        content,
        flags: MessageFlags.Ephemeral,
        allowedMentions: { parse: [] },
      });
};

/** Warns when an environment variable on the server wins over the saved value */
const envNote = (...names: EnvOverride[]) => {
  const set = envOverrides().filter((name) => names.includes(name));
  return set.length
    ? `\n⚠️ ${set.map((name) => `\`${name}\``).join(", ")} is set in the server's environment and wins over this setting.`
    : "";
};

const textField = (options: {
  id: string;
  label: string;
  description?: string;
  placeholder?: string;
  value?: string;
  paragraph?: boolean;
}) => {
  const input = new TextInputBuilder()
    .setCustomId(options.id)
    .setStyle(
      options.paragraph ? TextInputStyle.Paragraph : TextInputStyle.Short,
    )
    .setRequired(true);
  if (options.placeholder) input.setPlaceholder(options.placeholder);
  if (options.value) input.setValue(options.value);
  const label = new LabelBuilder()
    .setLabel(options.label)
    .setTextInputComponent(input);
  if (options.description) label.setDescription(options.description);
  return label;
};

type ChannelSetting = keyof Pick<
  GuildSettings,
  "reportsChannelId" | "adminChannelId" | "liveChannelId"
>;

const channelText = (id: string | undefined, unset: string) =>
  id ? `<#${id}>` : unset;

/** What each output mode does, for /snitch show and /snitch output */
const OUTPUT_TEXT: Record<OutputMode, string> = {
  discord:
    "Discord only (the default): report.md, action-points.csv and transcript.txt attached, Google Drive not used",
  drive:
    "Google Drive, link posted in Discord (files attached in Discord only if Drive fails or isn't set up)",
  both: "Google Drive and Discord: the Drive link plus the files attached",
};

/**
 * `/snitch`: the CLI's settings, from Discord. Writes go through the same
 * functions as the CLI (updateConfig, setDriveFolder, settings...).
 */
export const createSnitch = (deps: SnitchDeps) => {
  const { client } = deps;
  /** Google sign-ins started with google-login, per server, until google-code */
  const pendingLogins = new Map<string, PendingLogin>();
  /** Meetings being re-made with /snitch report */
  const reprocessing = new Set<string>();

  /** Shows a modal and waits for it; undefined when it was closed */
  const askModal = async (
    interaction: Interaction,
    modal: ModalBuilder,
    customId: string,
  ): Promise<ModalSubmitInteraction | undefined> => {
    await interaction.showModal(modal.setCustomId(customId));
    try {
      return await interaction.awaitModalSubmit({
        time: MODAL_TTL_MS,
        filter: (submit) =>
          submit.customId === customId &&
          submit.user.id === interaction.user.id,
      });
    } catch {
      return undefined;
    }
  };

  /** Warns when the bot can't post to a channel it is told to use */
  const permissionNote = (interaction: Interaction, channelId: string) => {
    const channel = interaction.guild.channels.cache.get(channelId);
    const me = interaction.guild.members.me;
    if (!channel || !me) return "";
    const missing = channel
      .permissionsFor(me)
      .missing([
        PermissionFlagsBits.ViewChannel,
        PermissionFlagsBits.SendMessages,
        PermissionFlagsBits.AttachFiles,
      ]);
    return missing.length
      ? `\n⚠️ I'm missing permissions there: ${missing.join(", ")}. Until that's fixed, messages go to the channel where the meeting was started.`
      : "";
  };

  const inviteLink = () => botInviteLink(client);

  /** Allowed servers, or undefined when servers.json is broken */
  const allowedCount = () => {
    try {
      return readServers().allowed.length;
    } catch {
      return undefined;
    }
  };

  // ---------- show ----------

  const show = async (interaction: Interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const config = loadConfig();
    const { google } = config;
    const guild = getGuildSettings(interaction.guildId);
    const drive = await checkDrive(google);
    const modelDir = getModelDir(config);
    const meetings = listMeetings(interaction.guildId);
    const unfinished = meetings.filter((m) => m.state !== "ended").length;
    const invite = inviteLink();
    const output = outputModeFor(guild);

    let account =
      "✘ not connected — `/snitch google-client`, then `/snitch google-login`";
    if (drive?.error) account = `✘ ${drive.error}`;
    else if (drive) {
      const who = [drive.account?.name, drive.account?.email]
        .filter(Boolean)
        .join(", ");
      account = `✔ connected${who ? ` as ${who}` : ""}`;
    }
    let folder = "✘ not set — `/snitch drive-folder <link>`";
    if (drive?.folder)
      folder = `✔ [${drive.folder.name}](<${folderLink(drive.folder)}>)`;
    else if (google.folderId)
      folder = `\`${google.folderId}\`${drive ? " (could not open it)" : " (not checked: Google is not connected)"}`;

    const threads =
      config.asrThreads === deps.runningAsrThreads
        ? String(config.asrThreads)
        : `${config.asrThreads} (running with ${deps.runningAsrThreads} until the bot restarts)`;

    const lines = [
      "**Snitch settings**",
      `**Invite link:** ${invite ? `[add to a server](<${invite}>)` : "unknown"}`,
      "**Discord token:** set; change it only on the server (`trans-bot discord token`)",
      `**Claude key:** ${mask(config.anthropicApiKey)} · model \`${MODEL}\``,
      `**Google client:** ${google.clientId && google.clientSecret ? `set (${mask(google.clientId)})` : "✘ not set — `/snitch google-client`"}`,
      `**Google account:** ${account}`,
      `**Drive folder:** ${folder}`,
      `**Time zone:** ${config.timezone}`,
      `**Live transcript:** ${config.liveTranscript ? "on" : "off"}`,
      `**ASR threads:** ${threads}`,
      `**Speech model:** ${isModelPresent(modelDir) ? "✔ in place" : `✘ missing in \`${modelDir}\` (\`trans-bot model download\`)`}`,
      `**Reports channel:** ${channelText(guild.reportsChannelId, "where `/meeting` is used")}`,
      `**Live channel:** ${channelText(guild.liveChannelId, "same as reports")}`,
      `**Meeting output:** \`${output}\` — ${OUTPUT_TEXT[output]} (\`/snitch output\`)`,
      `**Admin channel:** ${channelText(guild.adminChannelId, "any channel")}`,
      `**Allowed servers:** ${allowedCount() ?? "✘ servers.json can't be read"} (bot owner: \`/snitch servers list\`)`,
      `**Roles:** ${Object.keys(getRoles(interaction.guildId)).length} people (\`/role list\`)`,
      `**Meetings on this server:** ${meetings.length}${unfinished ? `, ${unfinished} not finished` : ""} (\`/snitch meetings\`)`,
      `**Data folder on the server:** \`${getHome()}\``,
    ];
    const overrides = envOverrides();
    if (overrides.length) {
      lines.push(
        `⚠️ Set by environment variables on the server, so changes from Discord don't apply to them: ${overrides.map((name) => `\`${name}\``).join(", ")}`,
      );
    }
    return say(interaction, lines.join("\n"));
  };

  // ---------- channels ----------

  const setChannel = (
    interaction: Interaction,
    key: ChannelSetting,
  ): Promise<unknown> => {
    const channel = interaction.options.getChannel("channel");
    updateGuildSettings(interaction.guildId, (s) => {
      s[key] = channel?.id;
    });
    if (key === "reportsChannelId") {
      return say(
        interaction,
        channel
          ? `Meeting notices and results now go to <#${channel.id}>. \`/meeting\` answers elsewhere are only shown to the person who used the command.${permissionNote(interaction, channel.id)}`
          : "Reset: meeting notices and results go to the channel where `/meeting start` was used.",
      );
    }
    if (key === "liveChannelId") {
      return say(
        interaction,
        channel
          ? `Live transcript now goes to <#${channel.id}>.${permissionNote(interaction, channel.id)}`
          : "Reset: live transcript goes to the reports channel.",
      );
    }
    return say(
      interaction,
      channel
        ? `\`/snitch\` now only works in <#${channel.id}>. \`/snitch admin-channel\` works everywhere, so you can't lock yourself out.`
        : "Reset: `/snitch` works in any channel.",
    );
  };

  // ---------- output ----------

  const setOutput = (interaction: Interaction) => {
    let mode: OutputMode;
    try {
      mode = parseOutputMode(interaction.options.getString("mode", true));
    } catch (error) {
      return say(interaction, `✘ ${errorText(error)}`);
    }
    updateGuildSettings(interaction.guildId, (s) => {
      // The default isn't stored, so a reset server drops out of guilds.json
      s.output = mode === DEFAULT_OUTPUT ? undefined : mode;
    });
    const { google } = loadConfig();
    const driveReady = Boolean(google.refreshToken && google.folderId);
    const warning =
      usesDrive(mode) && !driveReady
        ? "\n⚠️ Google Drive isn't set up yet (`/snitch google-client` → `/snitch google-login` → `/snitch drive-folder`), so for now the files are attached in Discord."
        : "";
    return say(
      interaction,
      `✔ Meeting output: \`${mode}\` — ${OUTPUT_TEXT[mode]}. Applies to the next meeting that ends, also one in progress.${warning}`,
    );
  };

  // ---------- Google ----------

  const driveFolder = async (interaction: Interaction) => {
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    const input = interaction.options.getString("folder", true);
    try {
      const folder = await setDriveFolder(input);
      return await say(
        interaction,
        `✔ Meetings will go to [${folder.name}](<${folderLink(folder)}>).${envNote("GOOGLE_DRIVE_FOLDER_ID")}`,
      );
    } catch (error) {
      return say(interaction, `✘ ${errorText(error)}\nNothing was changed.`);
    }
  };

  const googleClient = async (interaction: Interaction) => {
    const current = loadConfig().google;
    const submit = await askModal(
      interaction,
      new ModalBuilder().setTitle("Google OAuth client").addLabelComponents(
        textField({
          id: "clientId",
          label: "Client ID",
          description:
            "Google Cloud → APIs & Services → Credentials → OAuth client (Desktop app)",
          placeholder: "1234-abc.apps.googleusercontent.com",
          value: current.clientId,
        }),
        textField({
          id: "clientSecret",
          label: "Client secret",
          placeholder: "GOCSPX-...",
        }),
      ),
      `snitch:google-client:${interaction.id}`,
    );
    if (!submit) return undefined;
    const clientId = submit.fields.getTextInputValue("clientId").trim();
    const clientSecret = submit.fields.getTextInputValue("clientSecret").trim();
    let signedOut = false;
    updateConfig((c) => {
      // A refresh token only works with the client it was issued to
      if (c.google.clientId !== clientId && c.google.refreshToken) {
        delete c.google.refreshToken;
        signedOut = true;
      }
      c.google.clientId = clientId;
      c.google.clientSecret = clientSecret;
    });
    pendingLogins.delete(interaction.guildId);
    const warning = clientId.endsWith(".apps.googleusercontent.com")
      ? ""
      : "\n⚠️ That doesn't look like a Google client ID (they end in `.apps.googleusercontent.com`).";
    return say(
      submit,
      `✔ Saved the Google client ${mask(clientId)} (secret ${mask(clientSecret)}).${signedOut ? "\nThe old Google sign-in belonged to another client and was removed." : ""}\nNext: \`/snitch google-login\`.${warning}${envNote("GOOGLE_CLIENT_ID", "GOOGLE_CLIENT_SECRET")}`,
    );
  };

  const googleLogin = (interaction: Interaction) => {
    const { clientId, clientSecret } = loadConfig().google;
    if (!clientId || !clientSecret) {
      return say(
        interaction,
        "Set the Google OAuth client first: `/snitch google-client`.",
      );
    }
    const request = createAuthRequest(clientId);
    pendingLogins.set(interaction.guildId, {
      request,
      clientId,
      clientSecret,
      expires: Date.now() + LOGIN_TTL_MS,
    });
    return say(
      interaction,
      [
        "**Connect Google Drive**",
        `1. Open [this sign-in link](<${request.url}>) and sign in with the Google account whose Drive should get the meetings. Allow access (on the "unverified app" screen: **Advanced → Go to …**).`,
        "2. After you allow it, the page fails to load (`127.0.0.1 refused to connect`). That's expected.",
        "3. Copy the whole address from the browser's address bar (it starts with `http://127.0.0.1:53682/?`) and run `/snitch google-code`.",
        "-# The link works for 15 minutes. Don't share the address: it grants access to the Drive until it's used.",
      ].join("\n"),
    );
  };

  const pendingLogin = (guildId: string) => {
    const pending = pendingLogins.get(guildId);
    if (pending && pending.expires < Date.now()) {
      pendingLogins.delete(guildId);
      return undefined;
    }
    return pending;
  };

  const googleCode = async (interaction: Interaction) => {
    if (!pendingLogin(interaction.guildId)) {
      return say(
        interaction,
        "Start with `/snitch google-login` (a sign-in link works for 15 minutes, and a bot restart forgets it).",
      );
    }
    const submit = await askModal(
      interaction,
      new ModalBuilder()
        .setTitle("Finish the Google sign-in")
        .addLabelComponents(
          textField({
            id: "address",
            label: "Address from the browser",
            description:
              "The page that failed to load after you allowed access (or just the code)",
            placeholder: "http://127.0.0.1:53682/?state=...&code=...",
            paragraph: true,
          }),
        ),
      `snitch:google-code:${interaction.id}`,
    );
    if (!submit) return undefined;
    await submit.deferReply({ flags: MessageFlags.Ephemeral });
    const pending = pendingLogin(interaction.guildId);
    if (!pending) {
      return say(
        submit,
        "That sign-in expired or was already used. Start again with `/snitch google-login`.",
      );
    }
    let refreshToken: string;
    try {
      const code = parseAuthResponse(
        submit.fields.getTextInputValue("address"),
        pending.request.state,
      );
      refreshToken = await exchangeAuthCode({
        clientId: pending.clientId,
        clientSecret: pending.clientSecret,
        code,
        verifier: pending.request.verifier,
      });
    } catch (error) {
      return say(
        submit,
        `✘ ${errorText(error)}\nTry \`/snitch google-code\` again with the full address, or get a new link with \`/snitch google-login\`.`,
      );
    }
    pendingLogins.delete(interaction.guildId);
    updateConfig((c) => {
      c.google.clientId = pending.clientId;
      c.google.clientSecret = pending.clientSecret;
      c.google.refreshToken = refreshToken;
    });
    const config = loadConfig();
    const check = await checkDrive(config.google);
    const who = [check?.account?.name, check?.account?.email]
      .filter(Boolean)
      .join(", ");
    const lines = [`✔ Google Drive connected${who ? ` as ${who}` : ""}.`];
    if (check?.error) lines.push(`⚠️ Drive check failed: ${check.error}`);
    else if (check?.folder)
      lines.push(
        `Meetings go to [${check.folder.name}](<${folderLink(check.folder)}>).`,
      );
    else if (config.google.folderId)
      lines.push(
        "⚠️ The saved Drive folder can't be opened with this account: `/snitch drive-folder <link>`.",
      );
    else
      lines.push(
        "Now pick the folder for meetings: `/snitch drive-folder <link>` (or `root`).",
      );
    return say(
      submit,
      lines.join("\n") + envNote("GOOGLE_REFRESH_TOKEN", "GOOGLE_CLIENT_ID"),
    );
  };

  const googleLogout = (interaction: Interaction) => {
    updateConfig((c) => delete c.google.refreshToken);
    pendingLogins.delete(interaction.guildId);
    return say(
      interaction,
      `Signed out of Google. Also remove the access at <https://myaccount.google.com/permissions> if you no longer need it.${envNote("GOOGLE_REFRESH_TOKEN")}`,
    );
  };

  // ---------- Claude ----------

  const claudeKey = async (interaction: Interaction) => {
    const submit = await askModal(
      interaction,
      new ModalBuilder().setTitle("Claude API key").addLabelComponents(
        textField({
          id: "key",
          label: "API key",
          description: "console.anthropic.com → Settings → API Keys",
          placeholder: "sk-ant-...",
        }),
      ),
      `snitch:claude-key:${interaction.id}`,
    );
    if (!submit) return undefined;
    await submit.deferReply({ flags: MessageFlags.Ephemeral });
    const key = submit.fields.getTextInputValue("key").trim();
    try {
      await checkClaudeKey(key);
    } catch (error) {
      return say(
        submit,
        `✘ That key doesn't work with \`${MODEL}\`: ${errorText(error)}\nNothing was saved.`,
      );
    }
    updateConfig((c) => (c.anthropicApiKey = key));
    return say(
      submit,
      `✔ Saved the Claude key ${mask(key)}; it works with \`${MODEL}\`. Used from the next document.${envNote("ANTHROPIC_API_KEY")}`,
    );
  };

  // ---------- other settings ----------

  const setSetting = (
    interaction: Interaction,
    name: keyof typeof settings,
    value: string,
    done: string,
  ) => {
    try {
      settings[name](value);
    } catch (error) {
      return say(interaction, `✘ ${errorText(error)}`);
    }
    return say(interaction, done);
  };

  const liveTarget = (guildId: string) => {
    const guild = getGuildSettings(guildId);
    const id = guild.liveChannelId ?? guild.reportsChannelId;
    return id ? `<#${id}>` : "the channel where the meeting was started";
  };

  // ---------- meetings ----------

  const meetingsList = (interaction: Interaction) => {
    const { timezone } = loadConfig();
    const meetings = listMeetings(interaction.guildId).slice(-10).reverse();
    if (!meetings.length)
      return say(interaction, "No meetings on this server yet.");
    const lines = meetings.map((m) =>
      [
        formatDate(m.startedAt, timezone),
        `**${m.title ?? "Untitled"}**`,
        formatDuration(m.recordedSeconds),
        m.state === "ended" ? undefined : `_${m.state}_`,
        m.driveFolderUrl ? `[Drive](<${m.driveFolderUrl}>)` : undefined,
        `\`${m.id}\``,
      ]
        .filter(Boolean)
        .join(" · "),
    );
    return say(
      interaction,
      `**Last ${meetings.length} meetings**\n${lines.join("\n")}`.slice(
        0,
        1990,
      ),
    );
  };

  const report = async (interaction: Interaction) => {
    const id = interaction.options.getString("id", true).trim();
    const meeting = isMeetingId(id)
      ? listMeetings(interaction.guildId).find((m) => m.id === id)
      : undefined;
    if (!meeting)
      return say(
        interaction,
        `No meeting \`${id}\` on this server. See \`/snitch meetings\`.`,
      );
    if (deps.isActive(id) || reprocessing.has(id)) {
      return say(
        interaction,
        "That meeting is being recorded or processed right now.",
      );
    }
    await interaction.deferReply({ flags: MessageFlags.Ephemeral });
    await say(
      interaction,
      `Making the document again for **${meeting.title ?? id}**, this takes a minute or two… \`/status\` shows the progress.`,
    );
    reprocessing.add(id);
    const { progress } = deps;
    try {
      const output = outputModeFor(getGuildSettings(interaction.guildId));
      progress.start(interaction.guildId, {
        meetingId: id,
        title: meeting.title,
        recordedSeconds: meeting.recordedSeconds,
        phrases: meeting.phrases,
        skip: usesDrive(output) ? [] : ["uploading"],
      });
      const { session, result } = await reprocessMeeting(id, {
        log: (line) => console.log(`[${id}] ${line}`),
        drive: usesDrive(output),
        onStage: (stage) => progress.enter(id, stage),
      });
      progress.enter(id, "posting");
      const postedIn = await deps.postResult(session, result, output);
      if (!postedIn) {
        throw new Error(
          `Could not post the result in <#${reportsChannelFor(getGuildSettings(interaction.guildId), session.meta.textChannelId)}>: the channel is gone or closed to the bot`,
        );
      }
      progress.finish(id, result, postedIn);
      const problems = [result.reportError, result.driveError].filter(Boolean);
      return await say(
        interaction,
        `${problems.length ? "⚠️ Done with problems" : "✔ Done"}: the result is posted in <#${postedIn}>.`,
      );
    } catch (error) {
      progress.fail(id, errorText(error));
      return say(interaction, `✘ ${errorText(error)}`);
    } finally {
      reprocessing.delete(id);
    }
  };

  // ---------- servers (bot owner only) ----------

  const serversList = (interaction: Interaction) => {
    let servers: ServersFile;
    try {
      servers = readServers();
    } catch (error) {
      return say(
        interaction,
        `✘ servers.json can't be read: ${errorText(error)}`,
      );
    }
    const { timezone } = loadConfig();
    const when = (iso: string) => {
      const ms = Date.parse(iso);
      return Number.isNaN(ms) ? "?" : formatDate(ms, timezone);
    };
    const allowed = servers.allowed.map(
      (server) =>
        `• ${serverLabel(server)}${client.guilds.cache.has(server.id) ? "" : " · bot not on it"} · since ${when(server.addedAt)}`,
    );
    const requests = servers.requests
      .slice(0, 10)
      .map(
        (request) =>
          `• ${serverLabel(request)}${request.memberCount ? ` · ${request.memberCount} members` : ""}${request.inviterId ? ` · added by <@${request.inviterId}>` : ""} · ${when(request.at)}`,
      );
    return say(
      interaction,
      [
        `**Allowed servers (${allowed.length})**`,
        ...(allowed.length ? allowed : ["none"]),
        "",
        `**Recent requests (${servers.requests.length})**`,
        ...(requests.length ? requests : ["none"]),
        "-# `/snitch servers allow <id>` · `/snitch servers remove <id>`",
      ].join("\n"),
    );
  };

  const serversCommand = async (
    interaction: Interaction,
    sub: string,
  ): Promise<unknown> => {
    // A bot-owner check, not a server permission: these change every server
    if (!(await deps.servers.isOwner(interaction.user.id))) {
      return say(interaction, "Only the bot's owner can manage servers.");
    }
    if (sub === "list") return serversList(interaction);
    const id = interaction.options.getString("id", true).trim();
    if (!isServerId(id)) {
      return say(interaction, `\`${id}\` is not a server id (a long number).`);
    }
    if (sub === "allow") {
      const { server, added } = await deps.servers.allow(id);
      const invite = inviteLink();
      return say(
        interaction,
        `${added ? "✔ Allowed" : "Already allowed:"} ${serverLabel(server)}. Ask them to invite the bot again${invite ? `: <${invite}>` : " (link: `/snitch invite`)."}`,
      );
    }
    if (sub === "remove") {
      const { server, leave } = deps.servers.remove(id);
      if (!server && !leave) {
        return say(interaction, `\`${id}\` is not in the allowed list.`);
      }
      let leaving = "The bot isn't on it.";
      if (leave)
        leaving =
          id === interaction.guildId
            ? "Leaving this server now."
            : "Leaving it now.";
      await say(
        interaction,
        `${server ? `✔ Removed ${serverLabel(server)} from the allowed servers.` : `\`${id}\` wasn't in the allowed list.`} ${leaving}`,
      );
      await leave?.();
      return undefined;
    }
    return say(interaction, `Unknown subcommand ${sub}.`);
  };

  // ---------- dispatch ----------

  const handle = async (
    interaction: ChatInputCommandInteraction,
  ): Promise<unknown> => {
    if (!interaction.inCachedGuild()) {
      return interaction.reply({
        content: "This command only works in a server.",
        flags: MessageFlags.Ephemeral,
      });
    }
    const sub = interaction.options.getSubcommand();
    const { adminChannelId } = getGuildSettings(interaction.guildId);
    if (
      adminChannelId &&
      adminChannelId !== interaction.channelId &&
      sub !== "admin-channel"
    ) {
      return say(
        interaction,
        `\`/snitch\` only works in <#${adminChannelId}> on this server.`,
      );
    }
    if (interaction.options.getSubcommandGroup(false) === "servers")
      return serversCommand(interaction, sub);

    switch (sub) {
      case "show":
        return show(interaction);
      case "reports-channel":
        return setChannel(interaction, "reportsChannelId");
      case "admin-channel":
        return setChannel(interaction, "adminChannelId");
      case "live-channel":
        return setChannel(interaction, "liveChannelId");
      case "output":
        return setOutput(interaction);
      case "drive-folder":
        return driveFolder(interaction);
      case "google-client":
        return googleClient(interaction);
      case "google-login":
        return googleLogin(interaction);
      case "google-code":
        return googleCode(interaction);
      case "google-logout":
        return googleLogout(interaction);
      case "claude-key":
        return claudeKey(interaction);
      case "timezone": {
        const zone = interaction.options.getString("zone", true).trim();
        return setSetting(
          interaction,
          "timezone",
          zone,
          `✔ Time zone: ${zone}. Used for dates in the next documents.`,
        );
      }
      case "live-transcript": {
        const state = interaction.options.getString("state", true);
        return setSetting(
          interaction,
          "live-transcript",
          state,
          state === "on"
            ? `✔ Live transcript on: recognized phrases are posted to ${liveTarget(interaction.guildId)} every 10 s, also in a meeting that is already running.`
            : "✔ Live transcript off.",
        );
      }
      case "asr-threads": {
        const threads = interaction.options.getInteger("threads", true);
        return setSetting(
          interaction,
          "asr-threads",
          String(threads),
          `✔ Saved ${threads} threads. This one needs a restart of the bot on the server (running with ${deps.runningAsrThreads} now).`,
        );
      }
      case "meetings":
        return meetingsList(interaction);
      case "report":
        return report(interaction);
      case "invite": {
        const url = inviteLink();
        return say(
          interaction,
          url ? `Add the bot to a server: <${url}>` : "Unknown yet, try again.",
        );
      }
      default:
        return say(interaction, `Unknown subcommand ${sub}.`);
    }
  };

  const autocomplete = async (interaction: AutocompleteInteraction) => {
    const focused = interaction.options.getFocused(true);
    const query = focused.value.toLowerCase();
    if (interaction.options.getSubcommandGroup(false) === "servers") {
      // Server names and ids are for the bot owner only
      if (!(await deps.servers.isOwner(interaction.user.id)))
        return interaction.respond([]);
      let servers: ServersFile;
      try {
        servers = readServers();
      } catch {
        return interaction.respond([]);
      }
      const list =
        interaction.options.getSubcommand(false) === "allow"
          ? servers.requests
          : servers.allowed;
      return interaction.respond(
        list
          .map((server) => ({
            name: (server.name
              ? `${server.name} · ${server.id}`
              : server.id
            ).slice(0, 100),
            value: server.id,
          }))
          .filter((choice) => choice.name.toLowerCase().includes(query))
          .slice(0, 25),
      );
    }
    if (focused.name === "zone") {
      const zones = ["UTC", ...Intl.supportedValuesOf("timeZone")];
      return interaction.respond(
        zones
          .filter((zone) => zone.toLowerCase().includes(query))
          .slice(0, 25)
          .map((zone) => ({ name: zone, value: zone })),
      );
    }
    if (focused.name === "id" && interaction.guildId) {
      const { timezone } = loadConfig();
      const meetings = listMeetings(interaction.guildId).reverse();
      return interaction.respond(
        meetings
          .map((m) => ({
            name: `${formatDate(m.startedAt, timezone)} · ${m.title ?? "Untitled"} · ${formatDuration(m.recordedSeconds)}`.slice(
              0,
              100,
            ),
            value: m.id,
          }))
          .filter(
            (choice) =>
              choice.name.toLowerCase().includes(query) ||
              choice.value.includes(query),
          )
          .slice(0, 25),
      );
    }
    return interaction.respond([]);
  };

  // ---------- /help ----------

  /** Short how-to for everyone; admins also get a setup checklist */
  const help = async (interaction: ChatInputCommandInteraction) => {
    const guild = interaction.inCachedGuild()
      ? getGuildSettings(interaction.guildId)
      : undefined;
    const output = outputModeFor(guild ?? {});
    const notesWhere = guild?.reportsChannelId
      ? `in <#${guild.reportsChannelId}>`
      : "in the channel where you started";
    const notesOn = {
      drive: "notes on Google Drive",
      discord: "notes posted in Discord",
      both: "notes on Google Drive and in Discord",
    }[output];
    const lines = [
      `**Snitch** records voice meetings, transcribes everyone separately and turns it into ${notesOn}: summary, decisions, action points, full transcript.`,
      "",
      "**Record a meeting**",
      "1. Join a voice channel.",
      "2. `/meeting start` (optional `title`) — I join and start recording.",
      "3. `/meeting pause` / `/meeting resume` when needed. Dragging me to another channel keeps the same meeting.",
      `4. \`/meeting stop\` — notes arrive ${notesWhere} in a minute or two.`,
      "",
      "`/role set @user Producer` — roles show up in the notes and help assign action points. `/meeting status` — what's being recorded.",
      "`/status` — the current meeting and how far its notes are after `/meeting stop`.",
    ];
    if (interaction.memberPermissions?.has(PermissionFlagsBits.ManageGuild)) {
      const { anthropicApiKey, google } = loadConfig();
      const mark = (done: boolean) => (done ? "✔" : "✘");
      lines.push(
        "",
        "**Setup (admins)**",
        `${mark(Boolean(anthropicApiKey))} Claude key — \`/snitch claude-key\``,
        `Output: \`${output}\` — \`/snitch output discord|drive|both\` (default \`${DEFAULT_OUTPUT}\`)`,
        ...(usesDrive(output)
          ? [
              `${mark(Boolean(google.refreshToken))} Google — \`/snitch google-client\` → \`/snitch google-login\` → \`/snitch google-code\``,
              `${mark(Boolean(google.folderId))} Drive folder — \`/snitch drive-folder\``,
            ]
          : [
              "Google and Drive folder are not needed with output `discord`; for Google Drive use `/snitch output drive` or `both`.",
            ]),
        `${mark(Boolean(guild?.reportsChannelId))} Reports channel (optional, keeps chats clean) — \`/snitch reports-channel\``,
        "`/snitch show` — every setting and link.",
      );
    }
    return interaction.reply({
      content: lines.join("\n"),
      flags: MessageFlags.Ephemeral,
    });
  };

  return { handle, autocomplete, help };
};
