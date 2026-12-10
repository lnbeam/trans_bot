# trans-bot

A self-hosted Discord bot for meetings: it joins a voice channel, transcribes each participant's speech **locally** (NVIDIA Parakeet TDT v3), writes meeting notes with **Claude Sonnet** after the meeting, and puts everything into a separate folder on **Google Drive**.

Audio never leaves your server: speech recognition runs locally. Only the transcript text goes out, to the Claude API, for the summary.

## What you get after a meeting

A folder named `2026-12-10 14:00 — <meeting title>` appears on Google Drive:

| File                                   | What's inside                                                                                                                                                                                                                                                                                                                                                              |
| -------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Google Doc** named after the meeting | header (date, duration, channel, type), participants with roles and talk time, summary, decisions, action points, problems and blockers, risks and dependencies, open questions, by area (game design, code, art, QA...), a section for the meeting type (standup / planning / retro / review / playtest), discussion by topic, next steps, **full transcript at the end** |
| **Action points** (Google Sheet)       | tasks as a table, to filter by owner and priority                                                                                                                                                                                                                                                                                                                          |
| `transcript.txt`                       | the full transcript as plain text (archive)                                                                                                                                                                                                                                                                                                                                |
| `report.json`                          | the same notes as data, for further automation                                                                                                                                                                                                                                                                                                                             |

Notes are written in the meeting's language; headings exist in English, Ukrainian and Russian, other languages get English headings.

If Google Drive isn't set up or fails, the bot posts `report.md` and `transcript.txt` straight to Discord. Everything is also saved on the server in `data/sessions/<id>/`.

## Discord commands

| Command                              | What it does                                                                   |
| ------------------------------------ | ------------------------------------------------------------------------------ |
| `/meeting start [title]`             | the bot joins **your** voice channel and records everything said there         |
| `/meeting pause`                     | pause: voice isn't recorded, the meeting doesn't end                           |
| `/meeting resume`                    | continue after a pause                                                         |
| `/meeting stop`                      | end the meeting and build the document; **only this command ends a meeting**   |
| `/meeting status`                    | what's being recorded now, how long, how many phrases                          |
| `/role set @person Producer`         | a person's role: it goes into the document and helps Claude with action points |
| `/role remove @person`, `/role list` | remove a role / list all roles on the server                                   |

- The bot was **dragged to another channel**: it continues the same meeting there.
- The bot was **kicked from the channel**: the meeting doesn't end. `/meeting start` brings the bot back to your channel and continues the same meeting, `/meeting stop` ends it.
- Each person is recorded as a separate stream, so every phrase is labeled with who said it. Other bots are ignored.

## Installing on a VPS (Docker)

> **Full step-by-step guide from scratch (Discord, Claude, Google Cloud, server, testing, troubleshooting): [SETUP.md](SETUP.md).**

4 vCPU / 8 GB RAM is enough (the model takes ~1.5 GB of memory), no GPU needed.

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
4. After `setup` the bot shows an invite link (or `trans-bot discord invite`). Permissions: View Channel, Send Messages, Attach Files, Connect.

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

| Command                           | What it does                                                                           |
| --------------------------------- | -------------------------------------------------------------------------------------- |
| `setup`                           | step-by-step setup of everything                                                       |
| `start`                           | start the bot                                                                          |
| `status`                          | all settings (secrets hidden) + Drive folder access check + invite link                |
| `discord token`                   | new bot token (asked hidden, so it doesn't stay in shell history)                      |
| `discord invite`                  | link to add the bot to a server                                                        |
| `claude key`                      | new Claude API key                                                                     |
| `google login`                    | connect (or reconnect) a Google account                                                |
| `google folder <link\|id\|root>`  | change the Drive folder                                                                |
| `google logout`                   | forget the Google login                                                                |
| `model download`                  | download Parakeet (~465 MB)                                                            |
| `model path <dir>`                | use the model from another folder                                                      |
| `config set timezone Europe/Kyiv` | time zone for dates in documents                                                       |
| `config set live-transcript on`   | also post recognized phrases to the text channel during the meeting (every 10 s)       |
| `config set asr-threads 4`        | how many cores to give to speech recognition                                           |
| `config show`                     | settings as JSON (secrets hidden)                                                      |
| `meetings`                        | list of recorded meetings                                                              |
| `report <id>`                     | build the document again (if Claude or Drive failed, or the bot restarted mid-meeting) |
| `transcribe <file.wav>`           | transcribe a file to check that the model works                                        |

After changing tokens or keys, restart the bot (`docker compose restart`).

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

- Code: MIT (see [LICENSE](LICENSE)); based on discord-speech-recognition © Rei-x, MIT.
- Speech recognition model: **NVIDIA Parakeet TDT 0.6B v3**, CC-BY-4.0 license, in [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) format (Apache-2.0).
