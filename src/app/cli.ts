#!/usr/bin/env node
import { Command } from "commander";
import { downloadParakeet, isModelPresent } from "./asr/download";
import { ParakeetRecognizer, resampleTo16k } from "./asr/parakeet";
import { ask, confirm } from "./cli/prompt";
import {
  getHome,
  getModelDir,
  loadConfig,
  mask,
  readStoredConfig,
  updateConfig,
} from "./config";
import { runBot } from "./discord/bot";
import { Drive, parseFolderId } from "./google/drive";
import { signInWithGoogle } from "./google/oauth";
import { MeetingSession } from "./meeting/session";
import { formatDate, formatDuration } from "./meeting/transcript";
import { processMeeting } from "./pipeline";

/** Bot permissions: View Channel, Send Messages, Attach Files, Connect */
const INVITE_PERMISSIONS = 1024 + 2048 + 32768 + 1048576;

/** A bot token starts with the base64 of the bot's id, which is also its application id */
const applicationIdFromToken = (token: string): string | undefined => {
  try {
    const id = Buffer.from(token.split(".")[0], "base64").toString("utf8");
    return /^\d{15,25}$/.test(id) ? id : undefined;
  } catch {
    return undefined;
  }
};

const inviteUrl = (token: string) => {
  const id = applicationIdFromToken(token);
  return id
    ? `https://discord.com/oauth2/authorize?client_id=${id}&scope=bot+applications.commands&permissions=${INVITE_PERMISSIONS}`
    : undefined;
};

const secretArg = async (value: string | undefined, question: string) =>
  value?.trim() || (await ask(question, { secret: true }));

const program = new Command()
  .name("trans-bot")
  .description(
    "Discord meeting transcription bot: Parakeet speech recognition, Claude notes, Google Drive",
  );

// ---------- run ----------

program
  .command("start")
  .description("Run the bot")
  .action(async () => {
    const config = loadConfig();
    const modelDir = getModelDir(config);
    console.log(`Data folder: ${getHome()}`);
    console.log(`Loading Parakeet from ${modelDir}...`);
    const asr = await ParakeetRecognizer.load(modelDir, config.asrThreads);
    const unfinished = MeetingSession.listIds()
      .map((id) => MeetingSession.load(id))
      .filter((session) => session.state !== "ended");
    for (const session of unfinished) {
      console.log(
        `Unfinished meeting from a previous run: ${session.meta.id} — process it with: trans-bot report ${session.meta.id}`,
      );
    }
    const client = await runBot(config, asr);
    const shutdown = () => {
      console.log(
        "Shutting down. Meetings in progress are saved; finish them with trans-bot report <id>.",
      );
      void client.destroy().finally(() => process.exit(0));
    };
    process.once("SIGINT", shutdown);
    process.once("SIGTERM", shutdown);
  });

program
  .command("setup")
  .description("Step-by-step first setup")
  .action(async () => {
    console.log(`Settings are stored in ${getHome()}\n`);
    let config = readStoredConfig();

    console.log(
      "1/4 Discord bot token (Developer Portal → your app → Bot → Reset Token)",
    );
    if (
      !config.discordToken ||
      (await confirm("A token is already set. Replace it?"))
    ) {
      const token = await ask("Token: ", { secret: true });
      if (token) config = updateConfig((c) => (c.discordToken = token));
    }

    console.log("\n2/4 Claude API key (console.anthropic.com → API keys)");
    if (
      !config.anthropicApiKey ||
      (await confirm("A key is already set. Replace it?"))
    ) {
      const key = await ask("Key: ", { secret: true });
      if (key) config = updateConfig((c) => (c.anthropicApiKey = key));
    }

    console.log("\n3/4 Google Drive");
    if (
      await confirm(
        config.google.refreshToken
          ? "Connected already. Sign in again?"
          : "Connect Google Drive now?",
      )
    ) {
      await googleLogin();
      const folder = await ask(
        "Drive folder link for meetings (empty = top of My Drive): ",
      );
      await setFolder(folder || "root");
    }

    console.log("\n4/4 Speech model");
    await downloadParakeet(getModelDir(loadConfig()), console.log);

    const token = loadConfig().discordToken;
    const url = token && inviteUrl(token);
    if (url) console.log(`\nAdd the bot to your server:\n${url}`);
    console.log("\nDone. Start the bot with: trans-bot start");
  });

// ---------- status ----------

program
  .command("status")
  .description("Show settings and check that everything is in place")
  .action(async () => {
    const config = loadConfig();
    const modelDir = getModelDir(config);
    const ok = (value: boolean) => (value ? "✔" : "✘");
    console.log(`Data folder:      ${getHome()}`);
    console.log(`Discord token:    ${mask(config.discordToken)}`);
    console.log(
      `Claude API key:   ${mask(config.anthropicApiKey)}  (model claude-sonnet-5-5)`,
    );
    console.log(`Google client:    ${config.google.clientId ?? "— not set"}`);
    console.log(
      `Google sign-in:   ${config.google.refreshToken ? "connected" : "— not connected"}`,
    );
    console.log(`Drive folder:     ${config.google.folderId ?? "— not set"}`);
    console.log(
      `Speech model:     ${ok(isModelPresent(modelDir))} ${modelDir}`,
    );
    console.log(`ASR threads:      ${config.asrThreads}`);
    console.log(`Time zone:        ${config.timezone}`);
    console.log(`Live transcript:  ${config.liveTranscript ? "on" : "off"}`);
    if (config.google.refreshToken && config.google.folderId) {
      try {
        const folder = await Drive.fromConfig(config.google).getFile(
          config.google.folderId,
        );
        console.log(`Drive check:      ✔ "${folder.name}"`);
      } catch (error) {
        console.log(
          `Drive check:      ✘ ${error instanceof Error ? error.message : String(error)}`,
        );
      }
    }
    const url = config.discordToken && inviteUrl(config.discordToken);
    if (url) console.log(`\nInvite link: ${url}`);
  });

// ---------- discord ----------

const discord = program.command("discord").description("Discord bot settings");
discord
  .command("token [token]")
  .description(
    "Set the bot token (asks for it when not given, so it stays out of shell history)",
  )
  .action(async (token?: string) => {
    const value = await secretArg(token, "Discord bot token: ");
    if (!value) return;
    updateConfig((c) => (c.discordToken = value));
    console.log("Saved. Restart the bot to use it.");
    const url = inviteUrl(value);
    if (url) console.log(`Invite link: ${url}`);
  });
discord
  .command("invite")
  .description("Print the link that adds the bot to a server")
  .action(() => {
    const token = loadConfig().discordToken;
    console.log(
      (token && inviteUrl(token)) ||
        "Set the token first: trans-bot discord token",
    );
  });

// ---------- claude ----------

const claude = program.command("claude").description("Claude API settings");
claude
  .command("key [key]")
  .description("Set the Claude API key")
  .action(async (key?: string) => {
    const value = await secretArg(key, "Claude API key: ");
    if (!value) return;
    updateConfig((c) => (c.anthropicApiKey = value));
    console.log("Saved. Restart the bot to use it.");
  });

// ---------- google ----------

const googleLogin = async () => {
  let { clientId, clientSecret } = readStoredConfig().google;
  if (
    !clientId ||
    !clientSecret ||
    (await confirm("Use a different OAuth client?"))
  ) {
    console.log(
      "OAuth client (Google Cloud Console → APIs & Services → Credentials → OAuth client ID, type Desktop app). See README.",
    );
    clientId = await ask("Client ID: ");
    clientSecret = await ask("Client secret: ", { secret: true });
  }
  if (!clientId || !clientSecret)
    throw new Error("Client ID and secret are required");
  const refreshToken = await signInWithGoogle({
    clientId,
    clientSecret,
    showUrl: (url) =>
      console.log(
        `\nOpen this link and allow access:\n${url}\n\nOn this computer the browser finishes by itself. On a server the last page won't load — copy its address from the browser and paste it here.`,
      ),
    askForPastedUrl: (signal) => ask("Address after sign-in: ", { signal }),
  });
  updateConfig((c) => {
    c.google.clientId = clientId;
    c.google.clientSecret = clientSecret;
    c.google.refreshToken = refreshToken;
  });
  console.log("Google Drive connected.");
};

const setFolder = async (input: string) => {
  const folderId = parseFolderId(input);
  const drive = Drive.fromConfig(loadConfig().google);
  const folder = await drive.getFile(folderId);
  if (folder.mimeType !== "application/vnd.google-apps.folder") {
    throw new Error(`"${folder.name}" is not a folder`);
  }
  updateConfig((c) => (c.google.folderId = folder.id));
  console.log(
    `Meetings will go to "${folder.name}"${folder.webViewLink ? ` (${folder.webViewLink})` : ""}`,
  );
};

const google = program.command("google").description("Google Drive settings");
google
  .command("login")
  .description("Connect a Google account")
  .action(googleLogin);
google
  .command("folder <link>")
  .description("Drive folder for meetings: a folder link, its id, or root")
  .action(setFolder);
google
  .command("logout")
  .description("Forget the Google sign-in")
  .action(() => {
    updateConfig((c) => delete c.google.refreshToken);
    console.log(
      "Signed out. Also remove the access at myaccount.google.com/permissions if you no longer need it.",
    );
  });

// ---------- model ----------

const model = program.command("model").description("Speech recognition model");
model
  .command("download")
  .description("Download Parakeet TDT 0.6B v3 (about 465 MB)")
  .action(() => downloadParakeet(getModelDir(loadConfig()), console.log));
model
  .command("path <dir>")
  .description("Use model files from another folder")
  .action((dir: string) => {
    updateConfig((c) => (c.modelDir = dir));
    console.log(
      isModelPresent(dir)
        ? "Saved."
        : `Saved, but no model files were found in ${dir}`,
    );
  });

// ---------- config ----------

const settings: Record<string, (value: string) => void> = {
  timezone: (value) => {
    // Throws on an unknown zone
    Intl.DateTimeFormat("en", { timeZone: value }).format();
    updateConfig((c) => (c.timezone = value));
  },
  "live-transcript": (value) =>
    updateConfig((c) => (c.liveTranscript = /^(on|true|1|yes)$/i.test(value))),
  "asr-threads": (value) => {
    const threads = Number(value);
    if (!Number.isInteger(threads) || threads < 1)
      throw new Error("A whole number, 1 or more");
    updateConfig((c) => (c.asrThreads = threads));
  },
};

const configCommand = program.command("config").description("Other settings");
configCommand
  .command("show")
  .description("Same as status, without the checks")
  .action(() => {
    const config = loadConfig();
    console.log(
      JSON.stringify(
        {
          ...config,
          discordToken: mask(config.discordToken),
          anthropicApiKey: mask(config.anthropicApiKey),
          google: {
            ...config.google,
            clientSecret: mask(config.google.clientSecret),
            refreshToken: mask(config.google.refreshToken),
          },
        },
        null,
        2,
      ),
    );
  });
configCommand
  .command("set <key> <value>")
  .description(`Change a setting: ${Object.keys(settings).join(", ")}`)
  .action((key: string, value: string) => {
    const set = settings[key];
    if (!set)
      throw new Error(
        `Unknown setting ${key}. Known: ${Object.keys(settings).join(", ")}`,
      );
    set(value);
    console.log("Saved. Restart the bot to use it.");
  });

// ---------- meetings ----------

program
  .command("meetings")
  .description("List recorded meetings")
  .action(() => {
    const { timezone } = loadConfig();
    for (const id of MeetingSession.listIds()) {
      const session = MeetingSession.load(id);
      const { meta } = session;
      console.log(
        `${id}  ${formatDate(meta.startedAt, timezone)}  ${formatDuration(session.getRecordedSeconds()).padEnd(10)} ${meta.state.padEnd(12)} ${meta.title ?? ""} ${meta.driveFolderUrl ?? ""}`,
      );
    }
  });

program
  .command("report <id>")
  .description(
    "Make the notes again for a saved meeting (after a crash or an error)",
  )
  .action(async (id: string) => {
    const session = MeetingSession.load(id);
    if (session.state !== "ended") {
      // The bot stopped mid-meeting: end it where the last phrase ended
      const last = session.getSegments().at(-1);
      session.setState("ended");
      if (last) {
        session.meta.endedAt = last.start + last.duration * 1000;
        session.save();
      }
    }
    const result = await processMeeting(session, loadConfig(), console.log);
    console.log(`Transcript: ${result.files.transcript}`);
    if (result.files.markdown) console.log(`Notes: ${result.files.markdown}`);
    if (result.driveFolderUrl)
      console.log(`Google Drive: ${result.driveFolderUrl}`);
    if (result.reportError) console.log(`Notes failed: ${result.reportError}`);
    if (result.driveError) console.log(`Drive failed: ${result.driveError}`);
  });

program
  .command("transcribe <wav>")
  .description("Recognize a .wav file, to check the model works")
  .action(async (file: string) => {
    const config = loadConfig();
    const asr = await ParakeetRecognizer.load(
      getModelDir(config),
      config.asrThreads,
    );
    const sherpa = await import("sherpa-onnx-node");
    const wave = sherpa.readWave(file);
    const started = Date.now();
    const text = await asr.recognizeSamples(
      resampleTo16k(wave.samples, wave.sampleRate),
    );
    const seconds = wave.samples.length / wave.sampleRate;
    console.log(text || "(nothing recognized)");
    console.log(
      `\n${seconds.toFixed(1)} s of audio in ${((Date.now() - started) / 1000).toFixed(1)} s`,
    );
  });

program.parseAsync().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
