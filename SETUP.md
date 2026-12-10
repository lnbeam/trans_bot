# Deploying from scratch

Step by step: from an empty server to a bot that writes meetings to Google Drive. Takes ~30 minutes.

**What you get:** a bot in Discord (`/meeting start` … `/meeting stop`) → local speech recognition → notes from Claude → a folder on Google Drive and/or files in Discord.

Notes are always in English, whatever language the meeting was held in; only the transcript keeps the language people spoke.

---

## 0. What you need

| What                                                      | Why                                                            | Cost                                 |
| --------------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------ |
| Linux server (VPS), 4 vCPU, 4 GB RAM or more, 5 GB disk   | the bot runs 24/7; it uses ~1–1.2 GB RAM with the model loaded | ~€5–7/month (e.g. Contabo Cloud VPS) |
| Discord account with admin rights on the server           | to add the bot                                                 | free                                 |
| Account on console.anthropic.com with a topped-up balance | Claude writes the notes                                        | ~$0.05–0.30 per hour of meeting      |
| Google account                                            | where the documents go                                         | free                                 |

No GPU needed. Speech recognition runs locally and for free.

---

## 1. Discord bot (5 min)

1. Open https://discord.com/developers/applications → **New Application**. Name = the bot's name in Discord. Tick the terms checkbox → **Create**.
2. **General Information** → optionally a description and avatar → **Save Changes**.
3. **Installation**:
   - **Installation Contexts:** untick **User Install**, keep **Guild Install**.
   - **Install Link:** choose **None**.
   - **Save Changes**.
4. **Bot**:
   - **Public Bot** can stay on: the bot only stays on servers you allowed and leaves any other one (step 7). Off is fine too, then only you can add it.
   - **Privileged Gateway Intents:** don't enable anything, they aren't needed.
   - **Reset Token** → **Copy**. The token is shown **once**; keep it until step 5.

> Token = full access to the bot. Don't paste it in chats or commit it to git. If it leaks, click **Reset Token** again.

---

## 2. Claude API key (2 min)

1. https://console.anthropic.com → **Settings → Billing**: top up the balance ($5 is enough).
2. **Settings → API Keys** → **Create Key** → copy the key (`sk-ant-…`).

The model is hardcoded: `claude-sonnet-5-5` (`src/app/report/claude.ts`).

---

## 3. Google Drive (7 min, once)

> Google Drive is optional. By default results are posted in Discord with `report.md`, `action-points.csv` and `transcript.txt` attached. For Drive, do this step and, once the bot is in, run `/snitch output drive` (or `both`).

1. https://console.cloud.google.com → project picker at the top → **New Project** → any name → **Create**. Make sure it's the selected project.
2. **APIs & Services → Library** → find **Google Drive API** → **Enable**.
3. **APIs & Services → OAuth consent screen** (or **Google Auth Platform → Branding**):
   - **User type:** External.
   - **App name:** anything. **Support email** and **Developer contact:** your email.
   - **Save**.
4. **Audience** (or **Test users**) → **Add users** → your email.
5. ⚠️ On the same page click **Publish app** → **Confirm**, so the status becomes **In production**.
   - Without this Google revokes access every 7 days and documents stop uploading.
   - Verification isn't needed: at sign-in Google shows "unverified app". Click **Advanced → Go to … (unsafe)**. The app is yours and only has access to your drive.
6. **Credentials → Create credentials → OAuth client ID**:
   - **Application type:** Desktop app. Any name → **Create**.
   - Copy the **Client ID** and **Client secret**.
7. On https://drive.google.com create a folder for meetings, e.g. "Meetings". Copy its link from the address bar.

---

## 4. Installing on the server

Pick **one** option.

### Option A: Docker (simpler)

Install Docker if you don't have it yet: `curl -fsSL https://get.docker.com | sh`. Then:

```bash
git clone https://github.com/lnbeam/trans_bot.git /opt/trans_bot
cd /opt/trans_bot
docker compose build
```

The documents' time zone is set by `TZ` in `docker-compose.yml` (default `Europe/Kyiv`). From here on, commands look like `docker compose run --rm trans-bot <command>`.

### Option B: without Docker, systemd (less memory, handy next to other projects)

You need **Node.js 22+**: `curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs`.

```bash
apt-get install -y git bzip2
useradd --system --create-home --home-dir /opt/trans_bot --shell /usr/sbin/nologin transbot
git clone https://github.com/lnbeam/trans_bot.git /opt/trans_bot/app
chown -R transbot:transbot /opt/trans_bot
cd /opt/trans_bot/app
runuser -u transbot -- npm ci --ignore-scripts
runuser -u transbot -- npm run build

# The trans-bot command (runs as transbot, data in /opt/trans_bot/data)
cat > /usr/local/bin/trans-bot <<'EOF'
#!/bin/sh
cd /opt/trans_bot/app && exec runuser -u transbot -- env TRANS_BOT_HOME=/opt/trans_bot/data TZ=Europe/Kyiv /usr/bin/node /opt/trans_bot/app/dist/cli.cjs "$@"
EOF
chmod +x /usr/local/bin/trans-bot

# Autostart
cp deploy/trans-bot.service /etc/systemd/system/
systemctl daemon-reload
```

From here on, commands look like `trans-bot <command>`.

---

## 5. Configuration (wizard)

```bash
trans-bot setup                              # option B
docker compose run --rm trans-bot setup      # option A
```

The wizard asks in turn (secrets aren't shown as you type, that's normal):

1. **Discord token** from step 1.
2. **Claude key** from step 2.
3. **Google Drive** → `y`:
   - enter the **Client ID** and **Client secret** from step 3;
   - open the link it shows, sign in to Google and grant access;
   - on a server the last page shows the error `127.0.0.1 refused to connect`. That's fine: **copy the address from the browser's address bar** (it starts with `http://127.0.0.1:53682/?code=…`) and paste it into the terminal;
   - paste the **folder link** from step 3.7.
4. The **model** downloads by itself (~465 MB, 1–3 min).

At the end the wizard shows an **invite link**. Save it.

Later any item can be changed on its own: `discord token`, `claude key`, `google login`, `google folder <link>` (see the CLI table in the [README](README.md#cli)).

> **Shortcut:** only the Discord token and the model have to be set on the server. You can press Enter at the Claude key, answer `n` to Google Drive, and do the rest from Discord once the bot is in (step 7): `/snitch claude-key`, `/snitch google-client`, `/snitch google-login` → `/snitch google-code`, `/snitch drive-folder <link>`. `/help` and `/snitch show` list what's still missing. See [Managing the bot from Discord](README.md#managing-the-bot-from-discord).

---

## 6. Starting

```bash
systemctl enable --now trans-bot             # option B
journalctl -u trans-bot -f                   # logs

docker compose up -d                         # option A
docker compose logs -f                       # logs
```

The logs should show `Logged in as <Bot name>`.

## 7. Adding the bot to your Discord server

The bot only stays on allowed servers (`data/servers.json`). Servers it was on at its first start are allowed automatically; a new one has to be allowed:

1. Easiest: allow your server first. Discord → **User Settings → Advanced → Developer Mode** on, right-click your server → **Copy Server ID**, then `trans-bot servers allow <id>` (the bot must have been started once, step 6).
2. Open the invite link from step 5. If you lost it: `trans-bot discord invite`.
3. Choose the server → **Authorize** → complete the captcha.
4. Skipped step 1? The bot posts that the server isn't allowed, DMs you its id and the command, and leaves. Run `trans-bot servers allow <id>` (or `/snitch servers allow <id>` on a server where the bot already is) and invite it again.
5. Check that the bot has access to the voice and text channels you need: permissions **View Channel, Send Messages, Attach Files, Connect** (the link grants exactly these).

Someone else invites the bot: it leaves and DMs you (at most once a day per server). Allow it with `/snitch servers allow <id>`, then they invite it again. `/snitch servers list` shows allowed servers and requests; `/snitch servers remove <id>` takes one off and leaves it.

## 8. Who can use the bot

- Every command is hidden from members without **Manage Server**. The server owner and Administrator always have it.
- To give other roles access: **Server Settings → Integrations → Snitch → Roles & Members**, for the whole bot or per command; channels can be limited there too.
- The bot doesn't re-check permissions itself: whoever Discord shows the commands to can use them.

## 9. Testing

```bash
trans-bot status
```

No `— not set` or ✘ for what you set up. With Google Drive, the `Drive check` line should show ✔ and your folder's name.

In Discord:

1. `/help` → the setup checklist: ✔ on everything you need (the reports channel is optional).
2. `/snitch output discord|drive|both` → where results go (`discord` is the default and needs no Google; `drive` or `both` for Google Drive).
3. Optional: `/snitch reports-channel #meeting-notes` → meeting notices and results go to one channel, so the channel where people type commands stays clean.
4. `/snitch show` → every setting at once.

Test meeting:

1. Join a voice channel.
2. In a text channel type `/meeting start title:Test`. The bot joins you.
3. Talk for 30 seconds.
4. `/meeting stop`. `/status` shows each step (transcribing, Claude, Drive, posting). After 10–60 s the bot posts the result: the Drive link and/or the files.

Slash commands appear when the bot joins the server. If they're missing, restart Discord (Ctrl+R) and check you have Manage Server (step 8).

---

## Updating to a new version

```bash
# option B
cd /opt/trans_bot/app && runuser -u transbot -- git pull && runuser -u transbot -- npm ci --ignore-scripts && runuser -u transbot -- npm run build && systemctl restart trans-bot

# option A
cd /opt/trans_bot && git pull && docker compose build && docker compose up -d
```

Settings, the model and meetings live in `/opt/trans_bot/data` (option A: `./data`); updates don't touch them.

## Backup

Copy `data/config.json` (all keys, guard it like a password) and `data/sessions/` (all meetings). No need to copy the model, it downloads again.

## Troubleshooting

| Symptom                           | What to do                                                                                                                                                                                                                                                                                     |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bot joins and leaves right away   | the server isn't allowed: `trans-bot servers allow <server id>` (the id is in the bot's DM and logs), then invite it again                                                                                                                                                                     |
| Bot is offline                    | `systemctl status trans-bot` / `journalctl -u trans-bot -n 50`. Most often a wrong token: `trans-bot discord token`, then `systemctl restart trans-bot`                                                                                                                                        |
| No slash commands                 | you lack Manage Server or a role in **Integrations → Snitch** (step 8); or the bot was added without `applications.commands`: add it again via `trans-bot discord invite`                                                                                                                      |
| Bot doesn't join the channel      | the channel lacks the **Connect** permission for the bot or the bot's role                                                                                                                                                                                                                     |
| Transcript is empty               | the bot is "deafened" (server deafen) or nobody can be heard; `trans-bot transcribe <file.wav>` checks the model itself                                                                                                                                                                        |
| Document didn't appear on Drive   | the default output is `discord`: run `/snitch output drive` (or `both`). If it is set, the bot posted the files to Discord because Drive failed: `trans-bot status` (Drive line). If 7 days have passed, you didn't do **Publish app** (step 3.5): publish it and run `trans-bot google login` |
| Claude error about balance or key | top up the balance on console.anthropic.com, then `trans-bot report <id>` rebuilds the document                                                                                                                                                                                                |
| Bot crashed mid-meeting           | nothing is lost: phrases are written to disk immediately. `/snitch meetings` → `/snitch report <id>` (or `trans-bot meetings` → `trans-bot report <id>`)                                                                                                                                       |
| Server is slow during a meeting   | low RAM: `free -m`, ~1.5 GB free is needed (the bot itself uses ~1–1.2 GB). Fewer cores for speech recognition: `trans-bot config set asr-threads 1`                                                                                                                                           |

## What goes where (privacy)

- **Audio** never leaves the server: speech recognition is local.
- **Transcript text** goes to the Claude API (Anthropic) to produce the notes.
- **Documents** go only to your Google Drive and/or your Discord server (`/snitch output`). The bot has access to the drive of the account you signed in with in step 5.

## License

[PolyForm Noncommercial 1.0.0](LICENSE): free for non-commercial use; commercial use needs permission from the author. See the [README](README.md#licenses-and-credits).
