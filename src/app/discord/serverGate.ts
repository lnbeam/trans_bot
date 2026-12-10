import {
  AuditLogEvent,
  ChannelType,
  PermissionFlagsBits,
  type Client,
  type Guild,
  type GuildBasedChannel,
  type TextChannel,
} from "discord.js";
import { inviteUrlFor } from "../admin";
import {
  allowServer,
  claimNotification,
  isAllowed,
  isBotOwner,
  ownerIdsOf,
  readServers,
  recordRequest,
  removeServer,
  seedServers,
  serversFileExists,
  type AllowedServer,
  type ServerRequest,
  type ServersFile,
} from "./servers";

/** How often the running bot re-reads servers.json (CLI changes) */
export const CHECK_EVERY_MS = 60e3;

const errorText = (error: unknown) =>
  error instanceof Error ? error.message : String(error);

/** The link that adds this bot to a server, once Discord told us its id */
export const botInviteLink = (client: Client): string | undefined => {
  const id = client.application?.id ?? client.user?.id;
  return id ? inviteUrlFor(id) : undefined;
};

export interface ServerGateDeps {
  client: Client;
  /** Sets the bot up on an allowed server (registers the commands) */
  onAllowed: (guild: Guild) => Promise<void>;
}

/**
 * Keeps the bot only on allowed servers: seeds servers.json on the first
 * start, leaves every other server (after recording a request and telling
 * the owner by DM), and re-reads the file every minute for CLI changes.
 */
export const createServerGate = ({ client, onAllowed }: ServerGateDeps) => {
  let ownerIds: string[] = [];
  /** Servers being left right now, so the minute check doesn't repeat it */
  const leaving = new Set<string>();
  /** The last servers.json read error, logged once instead of every minute */
  let lastError: string | undefined;
  let markStarted: () => void = () => undefined;
  const started = new Promise<void>((resolve) => (markStarted = resolve));

  const fetchOwners = async (): Promise<string[]> => {
    try {
      const application = await client.application?.fetch();
      ownerIds = ownerIdsOf(application?.owner);
    } catch (error) {
      console.error("Could not fetch the bot's owner:", error);
    }
    return ownerIds;
  };

  const owners = async () => (ownerIds.length ? ownerIds : fetchOwners());

  /** Only the bot's owner (or its team) manages the allowed servers */
  const isOwner = async (userId: string) => isBotOwner(userId, await owners());

  /**
   * The allowlist; created from the servers the bot is on when the file is
   * missing (`exclude` = a server that just added the bot). Undefined when it
   * can't be read: then the bot turns nobody away until it's fixed.
   */
  const load = (exclude?: string): ServersFile | undefined => {
    try {
      if (!serversFileExists()) {
        const guilds = [...client.guilds.cache.values()].filter(
          (guild) => guild.id !== exclude,
        );
        seedServers(
          guilds.map((guild) => ({ id: guild.id, name: guild.name })),
        );
        console.log(
          `Created servers.json and allowed the ${guilds.length} server(s) the bot is on: ${guilds.map((guild) => `${guild.name} (${guild.id})`).join(", ") || "none"}`,
        );
      }
      const servers = readServers();
      lastError = undefined;
      return servers;
    } catch (error) {
      const message = errorText(error);
      if (message !== lastError) {
        console.error(
          `servers.json can't be read or written, so no server is turned away until it's fixed: ${message}`,
        );
      }
      lastError = message;
      return undefined;
    }
  };

  /** The system channel, else the first text channel the bot can write in */
  const noticeChannel = (guild: Guild): TextChannel | undefined => {
    const me = guild.members.me;
    if (!me) return undefined;
    const canSend = (channel: GuildBasedChannel) =>
      channel
        .permissionsFor(me)
        .has([
          PermissionFlagsBits.ViewChannel,
          PermissionFlagsBits.SendMessages,
        ]);
    const system = guild.systemChannel;
    if (system && canSend(system)) return system;
    return [...guild.channels.cache.values()]
      .filter(
        (channel): channel is TextChannel =>
          channel.type === ChannelType.GuildText && canSend(channel),
      )
      .sort((a, b) => a.rawPosition - b.rawPosition)[0];
  };

  /** Who added the bot; needs View Audit Log, which the invite doesn't ask for */
  const findInviter = async (guild: Guild) => {
    try {
      const logs = await guild.fetchAuditLogs({
        type: AuditLogEvent.BotAdd,
        limit: 5,
      });
      const entry = logs.entries.find(
        (item) => item.targetId === client.user?.id,
      );
      if (!entry?.executorId) return undefined;
      return {
        id: entry.executorId,
        name: entry.executor?.username ?? undefined,
      };
    } catch {
      return undefined;
    }
  };

  /** DMs the owner(s) about a request, at most once per server per 24 h */
  const notifyOwners = async (request: ServerRequest, inviterName?: string) => {
    if (!claimNotification(request.id)) return;
    const ids = await owners();
    if (!ids.length) {
      console.error(
        `Could not tell the bot owner about server ${request.id}: the owner is unknown`,
      );
      return;
    }
    const invite = botInviteLink(client);
    let inviter = "unknown";
    if (request.inviterId) {
      inviter = `<@${request.inviterId}>${inviterName ? ` (${inviterName})` : ""}`;
    }
    const content = [
      "🚪 Someone added Snitch to a server that isn't allowed, so it's leaving it.",
      `**Server:** ${request.name ?? "unknown"} (\`${request.id}\`)${request.memberCount ? `, ${request.memberCount} members` : ""}`,
      `**Added by:** ${inviter}`,
      `**To allow it:** \`/snitch servers allow id:${request.id}\` (or \`trans-bot servers allow ${request.id}\` on the server), then ask them to invite the bot again${invite ? `: <${invite}>` : "."}`,
      "-# At most one message a day per server.",
    ].join("\n");
    for (const id of ids) {
      try {
        const user = await client.users.fetch(id);
        await user.send({ content, allowedMentions: { parse: [] } });
      } catch (error) {
        console.error(`Could not DM the bot owner ${id}:`, error);
      }
    }
  };

  /**
   * Leaves a server that isn't allowed, after one short message there.
   * `new`: someone just added the bot, so it's recorded as a request and the
   * owner is told. `removed`: the owner took it off the list.
   */
  const turnAway = async (guild: Guild, why: "new" | "removed") => {
    if (leaving.has(guild.id)) return;
    leaving.add(guild.id);
    try {
      let request: ServerRequest | undefined;
      let inviter: { id: string; name?: string } | undefined;
      if (why === "new") {
        inviter = await findInviter(guild);
        try {
          request = recordRequest({
            id: guild.id,
            name: guild.name,
            memberCount: guild.memberCount,
            ...(inviter ? { inviterId: inviter.id } : {}),
          });
        } catch (error) {
          console.error(`Could not save the request from ${guild.id}:`, error);
        }
      }
      // Before leaving: a bot can only DM people it shares a server with,
      // and on a first install the owner shares only this one
      if (request) {
        await notifyOwners(request, inviter?.name).catch((error: unknown) =>
          console.error("Could not tell the bot owner:", error),
        );
      }
      const text =
        why === "new"
          ? `Snitch is private: this server isn't allowed yet. Ask the bot owner to allow server ${guild.id}.`
          : `Snitch is private: this server is no longer allowed. Ask the bot owner to allow server ${guild.id}.`;
      await noticeChannel(guild)
        ?.send({ content: text, allowedMentions: { parse: [] } })
        .catch(() => undefined);
      await guild.leave();
      console.log(
        `Left server ${guild.name} (${guild.id}): ${why === "new" ? "not in the allowed list" : "removed from the allowed list"}`,
      );
    } catch (error) {
      console.error(
        `Could not leave server ${guild.name} (${guild.id}):`,
        error,
      );
    } finally {
      leaving.delete(guild.id);
    }
  };

  /** Leaves servers that were taken off the list (CLI, /snitch servers remove) */
  const check = async () => {
    const servers = load();
    if (!servers) return;
    for (const guild of client.guilds.cache.values()) {
      if (guild.available && !isAllowed(guild.id, servers))
        await turnAway(guild, "removed");
    }
  };

  /** On ready: seed the file if needed, set up allowed servers, leave the rest */
  const start = async () => {
    try {
      await fetchOwners();
      if (!ownerIds.length) {
        console.error(
          "Could not find the bot's owner: /snitch servers won't work and requests won't be sent by DM.",
        );
      }
      const servers = load();
      for (const guild of client.guilds.cache.values()) {
        if (!servers || isAllowed(guild.id, servers)) await onAllowed(guild);
        else if (guild.available) await turnAway(guild, "new");
      }
    } finally {
      markStarted();
      setInterval(() => void check(), CHECK_EVERY_MS).unref();
    }
  };

  /** The bot was added to a server (or one came back) */
  const onGuildCreate = async (guild: Guild) => {
    await started;
    const servers = load(guild.id);
    if (!servers || isAllowed(guild.id, servers)) return onAllowed(guild);
    return turnAway(guild, "new");
  };

  /** Allows a server; sets it up right away if the bot is still on it */
  const allow = async (id: string, name?: string) => {
    const guild = client.guilds.cache.get(id);
    const result = allowServer(id, name ?? guild?.name);
    if (guild) await onAllowed(guild);
    return result;
  };

  /**
   * Takes a server off the list. `leave` is set when the bot is on it, so the
   * caller can answer first (the command may come from that very server).
   */
  const remove = (
    id: string,
  ): { server?: AllowedServer; leave?: () => Promise<void> } => {
    const server = removeServer(id);
    const guild = client.guilds.cache.get(id);
    return {
      server,
      leave: guild ? () => turnAway(guild, "removed") : undefined,
    };
  };

  return { start, onGuildCreate, isOwner, allow, remove };
};

export type ServerGate = ReturnType<typeof createServerGate>;
