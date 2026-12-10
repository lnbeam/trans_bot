import {
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  writeFileSync,
} from "fs";
import { join } from "path";
import { getHome } from "../config";

/**
 * Servers the bot may stay on (`data/servers.json`). The bot is public, so
 * anyone can invite it; it leaves every server that isn't listed here and
 * tells the owner, who allows it with `/snitch servers allow` or the CLI.
 */
export interface AllowedServer {
  id: string;
  name?: string;
  /** ISO time */
  addedAt: string;
}

/** Someone added the bot to a server that isn't allowed */
export interface ServerRequest {
  id: string;
  name?: string;
  memberCount?: number;
  /** Who added the bot, when Discord tells us (audit log) */
  inviterId?: string;
  /** ISO time of the latest attempt */
  at: string;
  /** ISO time the owner was last told about it, for the 24 h limit */
  notifiedAt?: string;
}

export interface ServersFile {
  allowed: AllowedServer[];
  /** Newest first, one per server */
  requests: ServerRequest[];
}

export const MAX_REQUESTS = 50;
export const NOTIFY_EVERY_MS = 24 * 60 * 60e3;

const path = () => join(getHome(), "servers.json");

/** Discord ids are 17-20 digit snowflakes */
export const isServerId = (value: string): boolean =>
  /^\d{15,25}$/.test(value.trim());

export const serversFileExists = (): boolean => existsSync(path());

/** Throws when the file is broken, so a typo never makes the bot leave everything */
export const readServers = (): ServersFile => {
  if (!existsSync(path())) return { allowed: [], requests: [] };
  const data = JSON.parse(
    readFileSync(path(), "utf8"),
  ) as Partial<ServersFile> | null;
  if (!data || !Array.isArray(data.allowed)) {
    throw new Error(`${path()} has no "allowed" list`);
  }
  return {
    allowed: data.allowed.filter((server) => typeof server?.id === "string"),
    requests: Array.isArray(data.requests) ? data.requests : [],
  };
};

const write = (servers: ServersFile) => {
  mkdirSync(getHome(), { recursive: true });
  // Written next to it and renamed, so the bot never reads half a file
  const temp = `${path()}.tmp`;
  writeFileSync(temp, `${JSON.stringify(servers, null, 2)}\n`);
  renameSync(temp, path());
};

/**
 * Changes go only into an existing file: a new one with a single server in
 * it would make the bot leave every other server it's on.
 */
const update = <T>(change: (servers: ServersFile) => T): T => {
  if (!serversFileExists()) {
    throw new Error(
      "servers.json doesn't exist yet. Start the bot once: it creates the file and allows every server it's on.",
    );
  }
  const servers = readServers();
  const result = change(servers);
  write(servers);
  return result;
};

/**
 * First start with the allowlist: every server the bot is on now is allowed,
 * so a deploy never makes it leave the owner's servers. False when the file
 * was already there.
 */
export const seedServers = (
  guilds: { id: string; name?: string }[],
  now = new Date(),
): boolean => {
  if (serversFileExists()) return false;
  write({
    allowed: guilds.map((guild) => ({
      id: guild.id,
      name: guild.name,
      addedAt: now.toISOString(),
    })),
    requests: [],
  });
  return true;
};

export const isAllowed = (
  id: string,
  servers: ServersFile = readServers(),
): boolean => servers.allowed.some((server) => server.id === id);

/** Adds the server (or renames it) and drops its request; the saved entry */
export const allowServer = (
  id: string,
  name?: string,
  now = new Date(),
): { server: AllowedServer; added: boolean } => {
  if (!isServerId(id)) throw new Error(`${id} is not a Discord server id`);
  return update((servers) => {
    const request = servers.requests.find((r) => r.id === id);
    servers.requests = servers.requests.filter((r) => r.id !== id);
    const existing = servers.allowed.find((server) => server.id === id);
    if (existing) {
      if (name) existing.name = name;
      return { server: existing, added: false };
    }
    const server: AllowedServer = {
      id,
      name: name ?? request?.name,
      addedAt: now.toISOString(),
    };
    servers.allowed.push(server);
    return { server, added: true };
  });
};

/** The removed entry, undefined when it wasn't allowed */
export const removeServer = (id: string): AllowedServer | undefined =>
  update((servers) => {
    const server = servers.allowed.find((s) => s.id === id);
    servers.allowed = servers.allowed.filter((s) => s.id !== id);
    return server;
  });

/** Keeps only the latest request per server, newest first, at most 50 */
export const recordRequest = (
  request: Omit<ServerRequest, "at" | "notifiedAt">,
  now = new Date(),
): ServerRequest =>
  update((servers) => {
    const previous = servers.requests.find((r) => r.id === request.id);
    const entry: ServerRequest = {
      ...request,
      at: now.toISOString(),
      // The 24 h limit survives new attempts and restarts
      ...(previous?.notifiedAt ? { notifiedAt: previous.notifiedAt } : {}),
    };
    servers.requests = [
      entry,
      ...servers.requests.filter((r) => r.id !== request.id),
    ]
      .sort((a, b) => Date.parse(b.at) - Date.parse(a.at))
      .slice(0, MAX_REQUESTS);
    return entry;
  });

/**
 * True (and remembered) when the owner wasn't told about this server in
 * the last 24 h; false means stay quiet.
 */
export const claimNotification = (id: string, now = new Date()): boolean =>
  update((servers) => {
    const request = servers.requests.find((r) => r.id === id);
    if (!request) return false;
    const last = request.notifiedAt ? Date.parse(request.notifiedAt) : NaN;
    if (now.getTime() - last < NOTIFY_EVERY_MS) return false;
    request.notifiedAt = now.toISOString();
    return true;
  });

/** Who owns the application: the user, or every member of the team */
export const ownerIdsOf = (
  owner:
    | { id: string; members?: { values(): Iterable<{ id: string }> } }
    | null
    | undefined,
): string[] => {
  if (!owner) return [];
  if (owner.members)
    return [...owner.members.values()].map((member) => member.id);
  return [owner.id];
};

export const isBotOwner = (userId: string, ownerIds: string[]): boolean =>
  ownerIds.includes(userId);

/** "Name (`id`)" for lists and messages */
export const serverLabel = (server: { id: string; name?: string }): string =>
  server.name ? `${server.name} (\`${server.id}\`)` : `\`${server.id}\``;
