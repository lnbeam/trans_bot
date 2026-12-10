# Deploying from scratch

Step by step: from an empty server to a bot that writes meetings to Google Drive. Takes ~30 minutes.

**What you get:** a bot in Discord (`/meeting start` … `/meeting stop`) → local speech recognition → notes from Claude → a folder on Google Drive.

---

## 0. What you need

| What                                                      | Why                                          | Cost                                 |
| --------------------------------------------------------- | -------------------------------------------- | ------------------------------------ |
| Linux server (VPS), 4 vCPU, 4 GB RAM or more, 5 GB disk   | the bot runs 24/7; the model takes ~1 GB RAM | ~€5–7/month (e.g. Contabo Cloud VPS) |
| Discord account with admin rights on the server           | to add the bot                               | free                                 |
| Account on console.anthropic.com with a topped-up balance | Claude writes the notes                      | ~$0.05–0.30 per hour of meeting      |
| Google account                                            | where the documents go                       | free                                 |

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
   - **Public Bot** → turn it off and **Save Changes**. Now only you can add the bot to a server. If Discord shows an error, do step 3 first.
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

> No Google Drive? Skip this step and, once the bot is in, run `/snitch output discord`: results are posted in Discord with `report.md`, `action-points.csv` and `transcript.txt` attached.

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

> **Shortcut:** only the Discord token and the model have to be set on the server. You can press Enter at the Claude key, answer `n` to Google Drive, and do the rest from Discord once the bot is in (step 7): `/snitch claude-key`, `/snitch google-client`, `/snitch google-login` → `/snitch google-code`, `/snitch drive-folder <link>`. `/snitch show` lists what's still missing. See [Managing the bot from Discord](README.md#managing-the-bot-from-discord).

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

1. Open the invite link from step 5. If you lost it: `trans-bot discord invite`.
2. Choose the server → **Authorize** → complete the captcha.
3. Check that the bot has access to the voice and text channels you need: permissions **View Channel, Send Messages, Attach Files, Connect** (the link grants exactly these).

## 8. Testing

```bash
trans-bot status
```

No `— not set` or ✘. The `Drive check` line should show ✔ and your folder's name. The same from Discord: `/snitch show`.

Optional: `/snitch reports-channel #meeting-notes` sends meeting notices and results to one channel, so the channel where people type commands stays clean.

Test meeting:

1. Join a voice channel.
2. In a text channel type `/meeting start title:Test`. The bot joins you.
3. Talk for 30 seconds.
4. `/meeting stop`. After 10–60 s the bot posts a link to the Drive folder.

Slash commands can take up to a minute to appear in Discord. If they're missing, restart Discord (Ctrl+R).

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

| Symptom                           | What to do                                                                                                                                                                                      |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Bot is offline                    | `systemctl status trans-bot` / `journalctl -u trans-bot -n 50`. Most often a wrong token: `trans-bot discord token`, then `systemctl restart trans-bot`                                         |
| No slash commands                 | the bot was added without `applications.commands`: add it again via `trans-bot discord invite`                                                                                                  |
| Bot doesn't join the channel      | the channel lacks the **Connect** permission for the bot or the bot's role                                                                                                                      |
| Transcript is empty               | the bot is "deafened" (server deafen) or nobody can be heard; `trans-bot transcribe <file.wav>` checks the model itself                                                                         |
| Document didn't appear on Drive   | the bot posts the files straight to Discord. Then `trans-bot status` (Drive line). If 7 days have passed, you didn't do **Publish app** (step 3.5): publish it and run `trans-bot google login` |
| Claude error about balance or key | top up the balance on console.anthropic.com, then `trans-bot report <id>` rebuilds the document                                                                                                 |
| Bot crashed mid-meeting           | nothing is lost: phrases are written to disk immediately. `/snitch meetings` → `/snitch report <id>` (or `trans-bot meetings` → `trans-bot report <id>`)                                        |
| Server is slow during a meeting   | low RAM: `free -m`, ~1.5 GB free is needed. Fewer cores for speech recognition: `trans-bot config set asr-threads 1`                                                                            |

## What goes where (privacy)

- **Audio** never leaves the server: speech recognition is local.
- **Transcript text** goes to the Claude API (Anthropic) to produce the notes.
- **Documents** go only to your Google Drive. The bot has access to the drive of the account you signed in with in step 5.
