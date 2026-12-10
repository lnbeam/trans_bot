# trans-bot

Self-hosted Discord bot: records voice meetings, recognizes speech locally with NVIDIA Parakeet TDT v3 (sherpa-onnx), writes meeting notes with Claude Sonnet, uploads a folder per meeting to Google Drive. Managed through a CLI (`src/app/cli.ts`) and, except the Discord token, from Discord with `/snitch`. Everything is in English: user-facing texts (Discord replies, README, SETUP), code and comments. Meeting notes are always English too (Claude translates); only the transcript stays in the spoken language.

## Commands

- `npm ci` — install (Node >= 22.12)
- `npm run lint` — oxlint (type-aware) + oxfmt check + `tsc --noEmit`; the husky pre-push hook runs it
- `npm run format` — oxfmt
- `npm run test:unit` — offline tests, `tests/unit/app.test.ts` covers the bot
- `npm run build` — tsdown → `dist/cli.cjs`
- `node dist/cli.cjs <command>` — the CLI (`status`, `start`, `transcribe <wav>`...)

## Layout

- `src/app/cli.ts` — CLI entry (commander)
- `src/app/config.ts` — `data/config.json` (`TRANS_BOT_HOME` moves the data folder), env overrides
- `src/app/asr/` — Parakeet through sherpa-onnx (`decodeAsync`, so voice receiving isn't blocked), model download
- `src/app/discord/` — slash commands, voice connection, meeting lifecycle; `snitch.ts` is the `/snitch` admin command, `guildSettings.ts` the per-server channels (`data/guilds.json`); `servers.ts` + `serverGate.ts` the server allowlist (`data/servers.json`: the bot leaves servers that aren't allowed and DMs its owner)
- `src/app/admin.ts` — settings and checks shared by the CLI and `/snitch` (invite link, Drive check, folder, `config set` values, meeting list, re-processing)
- `src/app/meeting/` — `MeetingSession` (session.json + segments.jsonl per meeting), roles, transcript formatting
- `src/app/report/` — Claude call (structured output, zod schema), document blocks → HTML (Google Doc) / Markdown / CSV
- `src/app/google/` — Drive v3 and OAuth on plain `fetch` (no googleapis)
- `src/app/pipeline.ts` — after `/meeting stop`: Claude → files → Drive
- `src/app/progress.ts` — in-memory processing stages per server (transcribing → Claude → Drive → posting → done/failed) and the `/status` text
- `src/bot/`, `src/utils/`, `src/index.ts`, `src/speechRecognition/` — vendored discord-speech-recognition (Rei-x, MIT). Keep changes there minimal so `git merge upstream/main` stays easy.

## Decisions

- Model is hardcoded to `claude-sonnet-5-5`; the user doesn't want it configurable.
- Only `/meeting stop` ends a meeting. Being moved to another channel continues it; being kicked keeps it open (`disconnected`), `/meeting start` rejoins.
- Paused and disconnected time is excluded from the meeting and phrases from it are dropped.
- Everything is written to disk as it happens; `trans-bot report <id>` re-processes a saved meeting.
- Google OAuth uses full `drive` scope so any folder can be the target; Desktop client + loopback/paste flow works on headless servers.
- HTTP via global `fetch`; no axios / googleapis.
- The running bot reads `config.json` when it needs a value, so CLI and `/snitch` changes apply without a restart; only the Discord token and ASR threads need one. The Discord token can't be changed from Discord.
- With a reports channel set, `/meeting` and `/role` answers are ephemeral and notices go to that channel.
