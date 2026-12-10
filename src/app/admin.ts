/**
 * Settings and checks shared by the CLI (`trans-bot ...`) and the Discord
 * admin command (`/snitch ...`), so both change the same things the same way.
 */
import { loadConfig, updateConfig, type GoogleConfig } from "./config";
import { Drive, parseFolderId, type DriveFile } from "./google/drive";
import { MeetingSession, type SessionState } from "./meeting/session";
import {
  processMeeting,
  type ProcessOptions,
  type ProcessResult,
} from "./pipeline";

/** Bot permissions: View Channel, Send Messages, Attach Files, Connect */
const INVITE_PERMISSIONS = 1024 + 2048 + 32768 + 1048576;

/** A bot token starts with the base64 of the bot's id, which is also its application id */
export const applicationIdFromToken = (token: string): string | undefined => {
  try {
    const id = Buffer.from(token.split(".")[0], "base64").toString("utf8");
    return /^\d{15,25}$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
};

export const inviteUrlFor = (applicationId: string): string =>
  `https://discord.com/oauth2/authorize?client_id=${applicationId}&scope=bot+applications.commands&permissions=${INVITE_PERMISSIONS}`;

export const inviteUrl = (token: string): string | undefined => {
  const id = applicationIdFromToken(token);
  return id ? inviteUrlFor(id) : undefined;
};

/** Environment variables that win over config.json, so changes to it don't apply */
const ENV_OVERRIDES = [
  "DISCORD_TOKEN",
  "ANTHROPIC_API_KEY",
  "GOOGLE_CLIENT_ID",
  "GOOGLE_CLIENT_SECRET",
  "GOOGLE_REFRESH_TOKEN",
  "GOOGLE_DRIVE_FOLDER_ID",
] as const;

export type EnvOverride = (typeof ENV_OVERRIDES)[number];

export const envOverrides = (): EnvOverride[] =>
  ENV_OVERRIDES.filter((name) => process.env[name]);

export const parseOnOff = (value: string): boolean => {
  if (/^(on|true|1|yes)$/i.test(value.trim())) return true;
  if (/^(off|false|0|no)$/i.test(value.trim())) return false;
  throw new Error("Use on or off");
};

export const isTimeZone = (value: string): boolean => {
  try {
    Intl.DateTimeFormat("en", { timeZone: value }).format();
    return true;
  } catch {
    return false;
  }
};

/** Settings changed by name: `trans-bot config set` and the matching /snitch subcommands */
export const settings = {
  timezone: (value: string) => {
    if (!isTimeZone(value))
      throw new Error(`Unknown time zone ${value}, use e.g. Europe/Kyiv`);
    updateConfig((c) => (c.timezone = value));
  },
  "live-transcript": (value: string) => {
    const on = parseOnOff(value);
    updateConfig((c) => (c.liveTranscript = on));
  },
  "asr-threads": (value: string) => {
    const threads = Number(value);
    if (!Number.isInteger(threads) || threads < 1)
      throw new Error("A whole number, 1 or more");
    updateConfig((c) => (c.asrThreads = threads));
  },
} satisfies Record<string, (value: string) => void>;

export type SettingName = keyof typeof settings;

export const isSettingName = (name: string): name is SettingName =>
  Object.hasOwn(settings, name);

/** Checks that the link or id is a Drive folder the account can open */
export const resolveDriveFolder = async (
  google: GoogleConfig,
  input: string,
): Promise<DriveFile> => {
  const folder = await Drive.fromConfig(google).getFile(parseFolderId(input));
  if (folder.mimeType !== "application/vnd.google-apps.folder") {
    throw new Error(`"${folder.name}" is not a folder`);
  }
  return folder;
};

/** Validates the folder through the Drive API, then saves it */
export const setDriveFolder = async (input: string): Promise<DriveFile> => {
  const folder = await resolveDriveFolder(loadConfig().google, input);
  updateConfig((c) => (c.google.folderId = folder.id));
  return folder;
};

export const folderLink = (folder: DriveFile): string =>
  folder.webViewLink ??
  (folder.id === "root"
    ? "https://drive.google.com/drive/my-drive"
    : `https://drive.google.com/drive/folders/${folder.id}`);

export interface DriveCheck {
  account?: { name?: string; email?: string };
  folder?: DriveFile;
  error?: string;
}

/** Asks Google who the bot is signed in as and whether the folder opens. Undefined when not signed in */
export const checkDrive = async (
  google: GoogleConfig,
): Promise<DriveCheck | undefined> => {
  if (!google.clientId || !google.clientSecret || !google.refreshToken)
    return undefined;
  const check: DriveCheck = {};
  try {
    const drive = Drive.fromConfig(google);
    check.account = await drive.getAccount();
    if (google.folderId) check.folder = await drive.getFile(google.folderId);
  } catch (error) {
    check.error = error instanceof Error ? error.message : String(error);
  }
  return check;
};

export interface MeetingSummary {
  id: string;
  guildId: string;
  title?: string;
  startedAt: number;
  recordedSeconds: number;
  phrases: number;
  state: SessionState;
  driveFolderUrl?: string;
}

/** Saved meetings, oldest first; only one server's when `guildId` is given */
export const listMeetings = (guildId?: string): MeetingSummary[] =>
  MeetingSession.listIds()
    .map((id) => MeetingSession.load(id))
    .filter((session) => !guildId || session.meta.guildId === guildId)
    .map((session) => ({
      id: session.meta.id,
      guildId: session.meta.guildId,
      title: session.meta.title,
      startedAt: session.meta.startedAt,
      recordedSeconds: session.getRecordedSeconds(),
      phrases: session.getSegments().length,
      state: session.meta.state,
      driveFolderUrl: session.meta.driveFolderUrl,
    }));

/** Meeting ids are folder names; anything else must not reach the file system */
export const isMeetingId = (id: string): boolean => /^[\w-]+$/.test(id);

/**
 * Makes the notes again for a saved meeting (after a crash or an error).
 * A meeting the bot didn't get to end is ended where its last phrase ended.
 */
export const reprocessMeeting = async (
  id: string,
  options: ProcessOptions = {},
): Promise<{ session: MeetingSession; result: ProcessResult }> => {
  if (!isMeetingId(id)) throw new Error(`No meeting with id ${id}`);
  const session = MeetingSession.load(id);
  if (session.state !== "ended") {
    const last = session.getSegments().at(-1);
    session.setState("ended");
    if (last) {
      session.meta.endedAt = last.start + last.duration * 1000;
      session.save();
    }
  }
  const result = await processMeeting(session, loadConfig(), options);
  return { session, result };
};
