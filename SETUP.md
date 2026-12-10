# Розгортання з нуля

Покроково: від порожнього сервера до бота, який пише мітинги в Google Drive. Займає ~30 хвилин.

**Що вийде:** бот у Discord (`/meeting start` … `/meeting stop`) → локальне розпізнавання → нотатки від Claude → папка на Google Drive.

---

## 0. Що потрібно

| Що | Навіщо | Скільки коштує |
|---|---|---|
| Linux-сервер (VPS), 4 vCPU, від 4 ГБ RAM, 5 ГБ диска | бот працює 24/7; модель займає ~1 ГБ RAM | ~€5–7/міс (наприклад, Contabo Cloud VPS) |
| Discord-акаунт з правами адміна на сервері | додати бота | безкоштовно |
| Акаунт на console.anthropic.com з поповненим балансом | Claude пише нотатки | ~$0,05–0,30 за годину мітингу |
| Google-акаунт | куди складати документи | безкоштовно |

Відеокарта не потрібна. Розпізнавання працює локально і безкоштовно.

---

## 1. Discord-бот (5 хв)

1. Відкрий https://discord.com/developers/applications → **New Application**. Назва = ім'я бота в Discord. Постав галочку згоди з умовами → **Create**.
2. **General Information** → за бажанням опис та аватарка → **Save Changes**.
3. **Installation**:
   - **Installation Contexts:** зніми **User Install**, лиши **Guild Install**.
   - **Install Link:** обери **None**.
   - **Save Changes**.
4. **Bot**:
   - **Public Bot** → вимкни і **Save Changes**. Тепер додати бота на сервер можеш тільки ти. Якщо Discord видасть помилку, спершу зроби крок 3.
   - **Privileged Gateway Intents:** нічого не вмикай, вони не потрібні.
   - **Reset Token** → **Copy**. Токен показують **один раз**, збережи його до кроку 5.

> Токен = повний доступ до бота. Не кидай його в чати й не комить у git. Якщо засвітився, натисни **Reset Token** ще раз.

---

## 2. Claude API key (2 хв)

1. https://console.anthropic.com → **Settings → Billing**: поповни баланс (вистачить $5).
2. **Settings → API Keys** → **Create Key** → скопіюй ключ (`sk-ant-…`).

Модель зашита в коді: `claude-sonnet-5-5` (`src/app/report/claude.ts`).

---

## 3. Google Drive (7 хв, один раз)

1. https://console.cloud.google.com → угорі вибір проєкту → **New Project** → назва будь-яка → **Create**. Переконайся, що вибраний саме він.
2. **APIs & Services → Library** → знайди **Google Drive API** → **Enable**.
3. **APIs & Services → OAuth consent screen** (або **Google Auth Platform → Branding**):
   - **User type:** External.
   - **App name:** будь-яка. **Support email** і **Developer contact:** твоя пошта.
   - **Save**.
4. **Audience** (або **Test users**) → **Add users** → твоя пошта.
5. ⚠️ Там же натисни **Publish app** → **Confirm**, щоб статус став **In production**.
   - Без цього Google відкликає доступ кожні 7 днів, і документи перестануть завантажуватись.
   - Верифікація не потрібна: під час входу Google покаже «неперевірений застосунок». Натисни **Advanced → Go to … (unsafe)**. Застосунок твій, доступ лише до твого диска.
6. **Credentials → Create credentials → OAuth client ID**:
   - **Application type:** Desktop app. Назва будь-яка → **Create**.
   - Скопіюй **Client ID** і **Client secret**.
7. На https://drive.google.com створи папку для мітингів, наприклад «Meetings». Скопіюй посилання на неї з адресного рядка.

---

## 4. Встановлення на сервер

Обери **один** варіант.

### Варіант A: Docker (простіше)

Встанови Docker, якщо його ще немає: `curl -fsSL https://get.docker.com | sh`. Далі:

```bash
git clone https://github.com/lnbeam/trans_bot.git /opt/trans_bot
cd /opt/trans_bot
docker compose build
```

Часовий пояс документів задає `TZ` у `docker-compose.yml` (за замовчуванням `Europe/Kyiv`). Далі команди виглядають як `docker compose run --rm trans-bot <команда>`.

### Варіант B: без Docker, systemd (менше пам'яті, зручно поруч з іншими проєктами)

Потрібен **Node.js 22+**: `curl -fsSL https://deb.nodesource.com/setup_22.x | bash - && apt-get install -y nodejs`.

```bash
apt-get install -y git bzip2
useradd --system --create-home --home-dir /opt/trans_bot --shell /usr/sbin/nologin transbot
git clone https://github.com/lnbeam/trans_bot.git /opt/trans_bot/app
chown -R transbot:transbot /opt/trans_bot
cd /opt/trans_bot/app
runuser -u transbot -- npm ci --ignore-scripts
runuser -u transbot -- npm run build

# Команда trans-bot (запускається від імені transbot, дані в /opt/trans_bot/data)
cat > /usr/local/bin/trans-bot <<'EOF'
#!/bin/sh
cd /opt/trans_bot/app && exec runuser -u transbot -- env TRANS_BOT_HOME=/opt/trans_bot/data TZ=Europe/Kyiv /usr/bin/node /opt/trans_bot/app/dist/cli.cjs "$@"
EOF
chmod +x /usr/local/bin/trans-bot

# Автозапуск
cp deploy/trans-bot.service /etc/systemd/system/
systemctl daemon-reload
```

Далі команди виглядають як `trans-bot <команда>`.

---

## 5. Налаштування (майстер)

```bash
trans-bot setup                              # варіант B
docker compose run --rm trans-bot setup      # варіант A
```

Майстер питає по черзі (секрети при введенні не видно, це нормально):

1. **Discord token** з кроку 1.
2. **Claude key** з кроку 2.
3. **Google Drive** → `y`:
   - введи **Client ID** і **Client secret** з кроку 3;
   - відкрий посилання, яке він покаже, увійди в Google і дозволь доступ;
   - на сервері остання сторінка покаже помилку `127.0.0.1 refused to connect`. Це нормально: **скопіюй адресу з рядка браузера** (вона починається з `http://127.0.0.1:53682/?code=…`) і встав у термінал;
   - встав **посилання на папку** з кроку 3.7.
4. **Модель** качається сама (~465 МБ, 1–3 хв).

Наприкінці майстер покаже **посилання-запрошення**. Збережи його.

Пізніше будь-який пункт можна змінити окремо: `discord token`, `claude key`, `google login`, `google folder <посилання>` (див. таблицю CLI в [README](README.md#cli)).

---

## 6. Запуск

```bash
systemctl enable --now trans-bot             # варіант B
journalctl -u trans-bot -f                   # логи

docker compose up -d                         # варіант A
docker compose logs -f                       # логи
```

У логах має з'явитись `Logged in as <Ім'я бота>`.

## 7. Додати бота на свій Discord-сервер

1. Відкрий посилання-запрошення з кроку 5. Якщо загубив: `trans-bot discord invite`.
2. Обери сервер → **Authorize** → пройди капчу.
3. Перевір, що бот має доступ до потрібних голосових і текстових каналів: права **View Channel, Send Messages, Attach Files, Connect** (посилання видає їх саме).

## 8. Перевірка

```bash
trans-bot status
```

Жодного `— not set` чи ✘. Рядок `Drive check` має показати ✔ і назву твоєї папки.

Пробний мітинг:

1. Зайди в голосовий канал.
2. У текстовому каналі напиши `/meeting start title:Тест`. Бот зайде до тебе.
3. Поговори 30 секунд.
4. `/meeting stop`. Через 10–60 с бот кине посилання на папку в Drive.

Слеш-команди можуть з'явитися в Discord із затримкою до хвилини. Якщо їх немає, перезапусти Discord (Ctrl+R).

---

## Оновлення до нової версії

```bash
# варіант B
cd /opt/trans_bot/app && runuser -u transbot -- git pull && runuser -u transbot -- npm ci --ignore-scripts && runuser -u transbot -- npm run build && systemctl restart trans-bot

# варіант A
cd /opt/trans_bot && git pull && docker compose build && docker compose up -d
```

Налаштування, модель і мітинги лежать у `/opt/trans_bot/data` (варіант A: `./data`), оновлення їх не чіпає.

## Бекап

Копіюй `data/config.json` (усі ключі, бережи як пароль) і `data/sessions/` (усі мітинги). Модель можна не копіювати, вона качається заново.

## Якщо щось не так

| Симптом | Що робити |
|---|---|
| Бот офлайн | `systemctl status trans-bot` / `journalctl -u trans-bot -n 50`. Частіше за все неправильний токен: `trans-bot discord token`, потім `systemctl restart trans-bot` |
| Немає слеш-команд | бот доданий без `applications.commands`: додай його ще раз через `trans-bot discord invite` |
| Бот не заходить у канал | у каналу немає права **Connect** для бота або ролі бота |
| Транскрипт порожній | бот «оглух» (server deafen) або нікого не чути; `trans-bot transcribe <файл.wav>` перевіряє саму модель |
| Документ не з'явився на Drive | бот кине файли прямо в Discord. Потім `trans-bot status` (рядок Drive). Якщо минуло 7 днів, ти не зробив **Publish app** (крок 3.5): опублікуй і зроби `trans-bot google login` |
| Помилка Claude про баланс або ключ | поповни баланс на console.anthropic.com, потім `trans-bot report <id>` переробить документ |
| Бот упав посеред мітингу | нічого не втрачено: фрази пишуться на диск одразу. `trans-bot meetings` → `trans-bot report <id>` |
| Сервер гальмує під час мітингу | мало RAM: `free -m`, треба ~1,5 ГБ вільних. Менше ядер на розпізнавання: `trans-bot config set asr-threads 1` |

## Що куди йде (приватність)

- **Звук** не покидає сервер: розпізнавання локальне.
- **Текст транскрипту** йде в Claude API (Anthropic), щоб зробити нотатки.
- **Документи** йдуть тільки на твій Google Drive. Бот має доступ до диска того акаунта, яким ти увійшов на кроці 5.
