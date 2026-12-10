# trans-bot

A self-hosted Discord bot for meetings: it joins a voice channel, transcribes each participant's speech **locally** (NVIDIA Parakeet TDT v3), writes meeting notes with **Claude Sonnet** after the meeting, and posts them in the **Discord** channel as files (or puts them into a folder on **Google Drive**).

Audio never leaves your server: speech recognition runs locally. Only the transcript text goes out, to the Claude API, for the summary.

## What you get after a meeting

By default the notes are posted in Discord as `report.md`, `action-points.csv` and `transcript.txt`. With `/snitch output drive` a folder named `2026-12-10 14:00 — <meeting title>` appears on Google Drive instead:

| File                                   | What's inside                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Google Doc** named after the meeting | header (date, duration, channel, type), participants with roles and talk time, summary, decisions, action points, problems and blockers, risks and dependencies, open questions, by area (game design, code, art, QA...), a section for the meeting type (standup / planning / retro / review / playtest), discussion by topic, next steps, **full transcript at the end** |
| **Action points** (Google Sheet)       | tasks as a table, to filter by owner and priority; only when the meeting had action points                                                                                                                                                                                                                                                                                 |
| `transcript.txt`                       | the full transcript as plain text (archive)                                                                                                                                                                                                                                                                                                                                |
| `report.json`                          | the same notes as data, for further automation                                                                                                                                                                                                                                                                                                                             |

If Claude couldn't write the notes (no key, API error), the folder only gets `transcript.txt` and the reason is posted in Discord.

Notes are always in English, whatever language the meeting was held in. The transcript stays word for word in the language people spoke.

Where the result goes is chosen per server with `/snitch output`: `discord` (default, no Google at all: `report.md`, `action-points.csv` and `transcript.txt` attached in Discord), `drive` (the Drive link in Discord; if Drive isn't set up or fails, the files are attached instead) or `both`. Files over Discord's 10 MB limit aren't attached, they stay on the server. Everything is also saved on the server in `data/sessions/<id>/` (`segments.jsonl`, `transcript.txt`, `report.md`, `report.json`, `action-points.csv`).

## Discord commands

**By default every Snitch command is hidden from members without the Manage Server permission** (the server owner and Administrator always have it). To let more roles use it, open **Server Settings → Integrations → Snitch → Roles & Members** and add the roles there (for the whole bot or per command; channels can be limited there too). The bot doesn't re-check permissions itself. People in the voice channel are still recorded during a meeting.

| Command                              | What it does                                                                                                    |
| ------------------------------------ | --------------------------------------------------------------------------------------------------------------- |
| `/help`                              | short how-to; members with Manage Server also get a setup checklist                                             |
| `/meeting start [title]`             | the bot joins **your** voice channel and records everything said there                                          |
| `/meeting pause`                     | pause: voice isn't recorded, the meeting doesn't end                                                            |
| `/meeting resume`                    | continue after a pause                                                                                          |
| `/meeting stop`                      | end the meeting and build the document; **only this command ends a meeting**                                    |
| `/meeting status`                    | what's being recorded now, how long, how many phrases; after stop, how far the notes are                        |
| `/status`                            | the current meeting and each processing step after stop (transcribing, Claude, Drive, posting); last result 1 h |
| `/role set @person Producer`         | a person's role: it goes into the document and helps Claude with action points                                  |
| `/role remove @person`, `/role list` | remove a role / list all roles on the server                                                                    |
| `/snitch ...`                        | manage the bot, see below                                                                                       |

- The bot was **dragged to another channel**: it continues the same meeting there.
- The bot was **kicked from the channel**: the meeting doesn't end. `/meeting start` brings the bot back to your channel and continues the same meeting, `/meeting stop` ends it.
- Each person is recorded as a separate stream, so every phrase is labeled with who said it. Other bots are ignored.

## Managing the bot from Discord

Once the bot runs (the Discord token and the speech model are set on the server), everything else is done with `/snitch`. Like every Snitch command it is for members with **Manage Server** unless you open it to more roles, and every answer is visible only to you. `/help` shows what's still missing.

| Command                                       | What it does                                                                                                            |
| --------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------- |
| `/snitch show`                                | everything the bot knows: invite link, Claude key (masked), Google account, Drive folder check, channels, counts        |
| `/snitch reports-channel [#channel]`          | where "recording started/ended" and the result go; empty = the channel where `/meeting` was used                        |
| `/snitch live-channel [#channel]`             | where the live transcript goes; empty = the reports channel                                                             |
| `/snitch output discord\|drive\|both`         | where the result goes on this server: `discord` (default, files attached, no Google), `drive` (link in Discord), `both` |
| `/snitch admin-channel [#channel]`            | allow `/snitch` only in one channel; empty = anywhere                                                                   |
| `/snitch google-client`                       | Google OAuth Client ID and secret (a form; the secret is never shown back)                                              |
| `/snitch google-login`, `/snitch google-code` | connect Google: open the link, allow, copy the address of the page that fails to load, paste it in the form             |
| `/snitch google-logout`                       | forget the Google sign-in                                                                                               |
| `/snitch drive-folder <link\|id\|root>`       | Drive folder for meetings, checked through the Drive API                                                                |
| `/snitch claude-key`                          | Claude API key (a form); checked against `claude-sonnet-5-5` before saving                                              |
| `/snitch timezone <zone>`                     | time zone for dates in documents, e.g. `Europe/Kyiv`                                                                    |
| `/snitch live-transcript on\|off`             | post recognized phrases every 10 s during the meeting                                                                   |
| `/snitch asr-threads <1-8>`                   | CPU threads for speech recognition; **needs a restart**                                                                 |
| `/snitch meetings`                            | the last 10 meetings on this server: date, title, duration, Drive link, id                                              |
| `/snitch report <id>`                         | build the document again for a saved meeting; posted like after `/meeting stop`, `/status` shows the progress           |
| `/snitch invite`                              | link that adds the bot to a server                                                                                      |
| `/snitch servers list`                        | **bot owner only:** allowed servers and recent requests                                                                 |
| `/snitch servers allow <id>`                  | **bot owner only:** allow a server (autocomplete from requests); then they invite the bot again                         |
| `/snitch servers remove <id>`                 | **bot owner only:** take a server off the list; the bot leaves it                                                       |

- With a **reports channel** set, `/meeting` and `/role` answers are only shown to the person who typed them, and the public notices plus the final result go to the reports channel. The command channel stays clean.
- Changes apply right away (also to a meeting in progress), except ASR threads. The CLI and `/snitch` write the same `data/config.json`; per-server channels and output live in `data/guilds.json`.
- The Discord token can't be changed from Discord: it's the bot's own credential, use `trans-bot discord token` on the server.
- Claude key, Google and the Drive folder are shared by all servers the bot is on; with the default output `discord` a server doesn't need Google at all.

## Public bot and allowed servers

The bot can be **Public** (anyone with the invite link can add it), but it only stays on servers in `data/servers.json`:

- On the first start with this feature, every server the bot is on is allowed (logged), so an update never makes it leave your servers.
- When it's added to any other server, it posts one short message there, leaves, and DMs the bot owner (the app owner, or every member of its team) the server's name, id, member count, who added it if known, and the command to allow it. At most one DM per server per 24 h; requests are kept in the same file (latest 50).
- To allow a server: `/snitch servers allow <id>` (or `trans-bot servers allow <id>`), then they invite the bot again.
- `/snitch servers …` checks that you are the bot owner; Manage Server isn't enough. The running bot re-reads the file every minute, so CLI changes apply within a minute and removed servers are left.

## Installing on a VPS (Docker)

> **Full step-by-step guide from scratch (Discord, Claude, Google Cloud, server, testing, troubleshooting): [SETUP.md](SETUP.md).**

4 vCPU / 4 GB RAM is enough (the bot uses ~1–1.2 GB of memory with the model loaded), no GPU needed.

```bash
git clone https://github.com/lnbeam/trans_bot.git
cd trans_bot
docker compose build
docker compose run --rm trans-bot setup     # tokens, Google Drive, model download
docker compose up -d                        # start
docker compose logs -f                      # logs
```

All settings, the model and meetings live in `./data` (the container volume).

### Without Docker

You need Node.js 22+ and `tar` with bzip2 support.

```bash
npm ci
npm run build
node dist/cli.cjs setup
node dist/cli.cjs start
```

There's an example systemd unit for autostart: [deploy/trans-bot.service](deploy/trans-bot.service).

## What to prepare before `setup`

### 1. Discord bot

1. https://discord.com/developers/applications → **New Application**.
2. **Bot** → **Reset Token** → copy the token (`setup` will ask for it).
3. You **don't** need to enable privileged intents.
4. **Bot → Public Bot** can stay on: the bot leaves servers that aren't allowed (see [Public bot and allowed servers](#public-bot-and-allowed-servers)).
5. After `setup` the bot shows an invite link (or `trans-bot discord invite`). Permissions: View Channel, Send Messages, Attach Files, Connect.

### 2. Claude API key

https://console.anthropic.com → **API Keys** → Create Key. The model is hardcoded: `claude-sonnet-5-5`.

### 3. Google Drive (≈5 minutes, once)

1. https://console.cloud.google.com → create a project (any name).
2. **APIs & Services → Library** → find **Google Drive API** → Enable.
3. **APIs & Services → OAuth consent screen**: type **External**, any name, your email. Under **Test users** add your email.
4. ⚠️ On the same page click **Publish app** (status **In production**). Otherwise Google revokes access every 7 days and the bot stops uploading documents. Verification isn't needed for personal use: Google shows an "unverified app" warning — click _Advanced → Go to ..._.
5. **APIs & Services → Credentials → Create credentials → OAuth client ID**, type **Desktop app**. Copy the **Client ID** and **Client secret**.
6. `trans-bot google login` (or step 3 in `setup`) → open the link, grant access.
   - On your own computer the browser finishes everything by itself.
   - On a server the last page won't open (`127.0.0.1 refused to connect`). That's fine: copy the **address from the browser's address bar** and paste it into the terminal.
7. `trans-bot google folder <folder link>` — where to put meetings. Without it, meetings go to the root of "My Drive" (`root`).

## CLI

In Docker: `docker compose exec trans-bot trans-bot <command>` (or `docker compose run --rm trans-bot <command>` if the bot is stopped). Without Docker: `node dist/cli.cjs <command>`.

| Command                           | What it does                                                                                                                                                                                           |
| --------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `setup`                           | step-by-step setup of everything                                                                                                                                                                       |
| `start`                           | start the bot                                                                                                                                                                                          |
| `status`                          | all settings (secrets hidden) + Drive folder access check + invite link                                                                                                                                |
| `discord token`                   | new bot token (asked hidden, so it doesn't stay in shell history)                                                                                                                                      |
| `discord invite`                  | link to add the bot to a server                                                                                                                                                                        |
| `servers`                         | allowed servers and recent requests                                                                                                                                                                    |
| `servers allow <id> [name]`       | allow a server; the running bot picks it up within a minute                                                                                                                                            |
| `servers remove <id>`             | take a server off the list; the running bot leaves it within a minute                                                                                                                                  |
| `claude key`                      | new Claude API key                                                                                                                                                                                     |
| `google login`                    | connect (or reconnect) a Google account                                                                                                                                                                |
| `google folder <link\|id\|root>`  | change the Drive folder                                                                                                                                                                                |
| `google logout`                   | forget the Google login                                                                                                                                                                                |
| `model download`                  | download Parakeet (~465 MB)                                                                                                                                                                            |
| `model path <dir>`                | use the model from another folder                                                                                                                                                                      |
| `config set timezone Europe/Kyiv` | time zone for dates in documents                                                                                                                                                                       |
| `config set live-transcript on`   | also post recognized phrases to the text channel during the meeting (every 10 s)                                                                                                                       |
| `config set asr-threads 4`        | how many cores to give to speech recognition                                                                                                                                                           |
| `config show`                     | settings as JSON (secrets hidden)                                                                                                                                                                      |
| `meetings`                        | all recorded meetings: id, date, duration, state, title, Drive link                                                                                                                                    |
| `report <id> [--no-drive]`        | build the document again (if Claude or Drive failed, or the bot restarted mid-meeting) and print each step and the files; doesn't post to Discord (`/snitch report` does). `--no-drive` keeps it local |
| `transcribe <file.wav>`           | transcribe a file to check that the model works                                                                                                                                                        |

After changing the Discord token or ASR threads, restart the bot (`docker compose restart`). Other changes are picked up by the running bot.

The environment variables `DISCORD_TOKEN`, `ANTHROPIC_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `GOOGLE_DRIVE_FOLDER_ID` override `config.json` if that's more convenient.

## How it works

```
Discord voice ──(separate stream per person)──► discord-speech-recognition (src/bot, src/utils)
        │                                         │ phrase ended (0.8 s of silence)
        ▼                                         ▼
/meeting start|stop|pause|resume        Parakeet TDT v3 via sherpa-onnx (locally, src/app/asr)
                                                  │
                                                  ▼
                                   data/sessions/<id>/segments.jsonl  ← written immediately, nothing gets lost
                                                  │ /meeting stop
                                                  ▼
                                   Claude Sonnet → structured notes (src/app/report)
                                                  │
                                                  ▼
                                   Google Drive: folder + Doc + Sheet + txt + json (src/app/google)
                                   and/or files attached in Discord (/snitch output)
```

- `src/app/` — the bot itself: CLI, Discord commands, meeting sessions, Claude, Google Drive.
- `src/bot/`, `src/utils/`, `src/index.ts` — the [discord-speech-recognition](https://github.com/Rei-x/discord-speech-recognition) library (Rei-x, MIT): receiving voice from Discord and splitting it per person. The `upstream` remote points to the original, so fixes can be pulled from there.

## Development

```bash
npm run typecheck
npm run lint
npm run test:unit
npm run build
```

## Licenses and credits

- Code: [PolyForm Noncommercial 1.0.0](LICENSE). Free for personal, hobby, study, research and non-profit use; any commercial use (including inside a company, selling it or running it as a paid service) needs a separate license from the author. See [NOTICE](NOTICE).
- Based on [discord-speech-recognition](https://github.com/Rei-x/discord-speech-recognition) © Rei-x: files from it (`src/bot`, `src/utils`, `src/index.ts`) stay available under MIT, see [LICENSES/MIT-discord-speech-recognition.txt](LICENSES/MIT-discord-speech-recognition.txt).
- Speech recognition model: **NVIDIA Parakeet TDT 0.6B v3**, CC-BY-4.0 license, in [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) format (Apache-2.0).
