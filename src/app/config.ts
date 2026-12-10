import {
  chmodSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from "fs";
import { join, resolve } from "path";

/**
 * Everything the bot keeps on disk lives in one folder:
 * config.json, the speech model and the recorded meetings.
 * TRANS_BOT_HOME moves it (the Docker image uses /data).
 */
export const getHome = (): string =>
  resolve(process.env.TRANS_BOT_HOME ?? join(process.cwd(), "data"));

export const getSessionsDir = (): string => join(getHome(), "sessions");

export interface GoogleConfig {
  clientId?: string;
  clientSecret?: string;
  refreshToken?: string;
  /** Drive folder that gets one sub-folder per meeting */
  folderId?: string;
}

export interface AppConfig {
  discordToken?: string;
  anthropicApiKey?: string;
  google: GoogleConfig;
  /** Folder with the Parakeet model files, defaults to <home>/models/parakeet-tdt-0.6b-v3-int8 */
  modelDir?: string;
  /** CPU threads for speech recognition */
  asrThreads: number;
  /** IANA time zone for dates in documents and folder names */
  timezone: string;
  /** Also post every recognized phrase to the text channel while recording */
  liveTranscript: boolean;
}

const defaults = (): AppConfig => ({
  google: {},
  asrThreads: 2,
  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC",
  liveTranscript: false,
});

const configPath = (): string => join(getHome(), "config.json");

/** Config as stored in config.json, without environment overrides */
export const readStoredConfig = (): AppConfig => {
  const path = configPath();
  if (!existsSync(path)) return defaults();
  const stored = JSON.parse(readFileSync(path, "utf8")) as Partial<AppConfig>;
  return {
    ...defaults(),
    ...stored,
    google: { ...stored.google },
  };
};

/** Config the bot runs with: config.json, then environment variables on top */
export const loadConfig = (): AppConfig => {
  const config = readStoredConfig();
  const env = process.env;
  return {
    ...config,
    discordToken: env.DISCORD_TOKEN || config.discordToken,
    anthropicApiKey: env.ANTHROPIC_API_KEY || config.anthropicApiKey,
    google: {
      clientId: env.GOOGLE_CLIENT_ID || config.google.clientId,
      clientSecret: env.GOOGLE_CLIENT_SECRET || config.google.clientSecret,
      refreshToken: env.GOOGLE_REFRESH_TOKEN || config.google.refreshToken,
      folderId: env.GOOGLE_DRIVE_FOLDER_ID || config.google.folderId,
    },
  };
};

export const saveConfig = (config: AppConfig): void => {
  mkdirSync(getHome(), { recursive: true });
  const path = configPath();
  writeFileSync(path, `${JSON.stringify(config, null, 2)}\n`, { mode: 0o600 });
  // writeFileSync keeps the mode of a file that already exists
  try {
    chmodSync(path, 0o600);
  } catch {
    // Windows has no POSIX modes
  }
};

export const updateConfig = (
  change: (config: AppConfig) => void,
): AppConfig => {
  const config = readStoredConfig();
  change(config);
  saveConfig(config);
  return config;
};

export const getModelDir = (config: AppConfig): string =>
  config.modelDir ?? join(getHome(), "models", "parakeet-tdt-0.6b-v3-int8");

/** Shows only the end of a secret */
export const mask = (secret: string | undefined): string => {
  if (!secret) return "— not set";
  if (secret.length <= 8) return "••••";
  return `••••${secret.slice(-4)}`;
};
