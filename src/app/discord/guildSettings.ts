import { existsSync, mkdirSync, readFileSync, writeFileSync } from "fs";
import { join } from "path";
import { getHome } from "../config";

/**
 * Where a meeting's result goes: `discord` (default) skips Drive and attaches
 * the files, `drive` uploads to Google Drive and posts the link (files in
 * Discord only when Drive fails), `both` does both.
 */
export const OUTPUT_MODES = ["drive", "discord", "both"] as const;
export type OutputMode = (typeof OUTPUT_MODES)[number];
export const DEFAULT_OUTPUT: OutputMode = "discord";

export const isOutputMode = (value: unknown): value is OutputMode =>
  typeof value === "string" && OUTPUT_MODES.includes(value as OutputMode);

export const parseOutputMode = (value: string): OutputMode => {
  const mode = value.trim().toLowerCase();
  if (isOutputMode(mode)) return mode;
  throw new Error(`Use one of: ${OUTPUT_MODES.join(", ")}`);
};

/** Per-server settings, changed with /snitch */
export interface GuildSettings {
  /** Meeting notices and the final result; unset = where /meeting start was used */
  reportsChannelId?: string;
  /** When set, /snitch only works in this channel */
  adminChannelId?: string;
  /** Live transcript phrases; unset = the reports channel */
  liveChannelId?: string;
  /** Where the meeting result goes; unset = discord */
  output?: OutputMode;
}

/** guildId -> settings */
type GuildsFile = Record<string, GuildSettings>;

const path = () => join(getHome(), "guilds.json");

const read = (): GuildsFile =>
  existsSync(path())
    ? (JSON.parse(readFileSync(path(), "utf8")) as GuildsFile)
    : {};

const write = (guilds: GuildsFile) => {
  mkdirSync(getHome(), { recursive: true });
  writeFileSync(path(), `${JSON.stringify(guilds, null, 2)}\n`);
};

export const getGuildSettings = (guildId: string): GuildSettings => ({
  ...read()[guildId],
});

export const updateGuildSettings = (
  guildId: string,
  change: (settings: GuildSettings) => void,
): GuildSettings => {
  const guilds = read();
  const settings: GuildSettings = { ...guilds[guildId] };
  change(settings);
  // Unset values are left out, so a reset server disappears from the file
  const kept = Object.fromEntries(
    Object.entries(settings).filter(([, value]) => value !== undefined),
  ) as GuildSettings;
  if (Object.keys(kept).length) guilds[guildId] = kept;
  else delete guilds[guildId];
  write(guilds);
  return kept;
};

/** Where meeting notices and results go */
export const reportsChannelFor = (
  settings: GuildSettings,
  meetingChannelId: string,
): string => settings.reportsChannelId ?? meetingChannelId;

/** Where live transcript phrases go */
export const liveChannelFor = (
  settings: GuildSettings,
  meetingChannelId: string,
): string =>
  settings.liveChannelId ?? reportsChannelFor(settings, meetingChannelId);

/**
 * The channel a /meeting answer is moved to, or undefined when the answer
 * stays public in the channel where the command was used.
 */
export const quietReportsChannel = (
  settings: GuildSettings,
  commandChannelId: string,
): string | undefined =>
  settings.reportsChannelId && settings.reportsChannelId !== commandChannelId
    ? settings.reportsChannelId
    : undefined;

/** The server's output mode; unset or unknown values mean the default */
export const outputModeFor = (settings: GuildSettings): OutputMode =>
  isOutputMode(settings.output) ? settings.output : DEFAULT_OUTPUT;

/** Whether results are uploaded to Google Drive in this mode */
export const usesDrive = (mode: OutputMode): boolean => mode !== "discord";
