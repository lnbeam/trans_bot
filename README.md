# trans-bot

Self-hosted Discord-бот для мітингів: заходить у голосовий канал, розпізнає мову кожного учасника **локально** (NVIDIA Parakeet TDT v3), після мітингу робить нотатки через **Claude Sonnet** і кладе все в окрему папку на **Google Drive**.

Звук нікуди не відправляється: розпізнавання йде на твоєму сервері. Назовні йде тільки текст транскрипту — в Claude API для підсумку.

## Що виходить після мітингу

На Google Drive з'являється папка `2026-12-10 14:00 — <назва мітингу>`:

| Файл | Що в ньому |
|---|---|
| **Google Doc** з назвою мітингу | шапка (дата, тривалість, канал, тип), учасники з ролями й часом розмови, підсумок, рішення, action points, проблеми та блокери, ризики та залежності, відкриті питання, по напрямках (геймдизайн, код, арт, QA...), блок під тип мітингу (стендап / планування / ретро / рев'ю / плейтест), обговорення по темах, наступні кроки, **повний транскрипт у кінці** |
| **Action points** (Google Sheet) | задачі таблицею, щоб фільтрувати по відповідальних і пріоритету |
| `transcript.txt` | повний транскрипт простим текстом (архів) |
| `report.json` | ті самі нотатки як дані, для подальшої автоматизації |

Документ пишеться мовою мітингу (є українські, англійські й російські заголовки; для інших мов заголовки англійські).

Якщо Google Drive не налаштований або впав, бот кидає `report.md` і `transcript.txt` прямо в Discord. Усе також зберігається на сервері в `data/sessions/<id>/`.

## Команди в Discord

| Команда | Що робить |
|---|---|
| `/meeting start [title]` | бот заходить у **твій** голосовий канал і пише все, що там кажуть |
| `/meeting pause` | пауза: голос не записується, мітинг не завершується |
| `/meeting resume` | продовжити після паузи |
| `/meeting stop` | завершити мітинг і зробити документ; **тільки ця команда завершує мітинг** |
| `/meeting status` | що зараз пишеться, скільки часу, скільки фраз |
| `/role set @людина Producer` | роль людини: вона йде в документ і допомагає Claude з action points |
| `/role remove @людина`, `/role list` | прибрати роль / усі ролі на сервері |

- Бота **перетягнули в інший канал** — він продовжує той самий мітинг там.
- Бота **вигнали з каналу** — мітинг не завершується. `/meeting start` повертає бота у твій канал і продовжує той самий мітинг, `/meeting stop` завершує.
- Кожна людина пишеться окремим потоком, тож кожна фраза підписана тим, хто її сказав. Інші боти ігноруються.

## Встановлення на VPS (Docker)

> **Повна покрокова інструкція з нуля (Discord, Claude, Google Cloud, сервер, перевірка, проблеми): [SETUP.md](SETUP.md).**

Вистачає 4 vCPU / 8 GB RAM (модель займає ~1,5 GB пам'яті), відеокарта не потрібна.

```bash
git clone https://github.com/lnbeam/trans_bot.git
cd trans_bot
docker compose build
docker compose run --rm trans-bot setup     # токени, Google Drive, завантаження моделі
docker compose up -d                        # запуск
docker compose logs -f                      # логи
```

Усі налаштування, модель і мітинги лежать у `./data` (це том контейнера).

### Без Docker

Потрібен Node.js 22+ і `tar` з підтримкою bzip2.

```bash
npm ci
npm run build
node dist/cli.cjs setup
node dist/cli.cjs start
```

Для автозапуску є приклад systemd-юніта: [deploy/trans-bot.service](deploy/trans-bot.service).

## Що підготувати перед `setup`

### 1. Discord-бот

1. https://discord.com/developers/applications → **New Application**.
2. **Bot** → **Reset Token** → скопіюй токен (його спитає `setup`).
3. Привілейовані intents вмикати **не треба**.
4. Після `setup` бот покаже посилання-запрошення (або `trans-bot discord invite`). Права: View Channel, Send Messages, Attach Files, Connect.

### 2. Claude API key

https://console.anthropic.com → **API Keys** → Create Key. Модель зашита в коді: `claude-sonnet-5-5`.

### 3. Google Drive (≈5 хвилин, один раз)

1. https://console.cloud.google.com → створи проєкт (назва будь-яка).
2. **APIs & Services → Library** → знайди **Google Drive API** → Enable.
3. **APIs & Services → OAuth consent screen**: тип **External**, назва будь-яка, свій email. У **Test users** додай свою пошту.
4. ⚠️ Там же натисни **Publish app** (статус **In production**). Інакше Google відкликає доступ кожні 7 днів, і бот перестане завантажувати документи. Для особистого використання верифікація не потрібна: Google покаже попередження «неперевірений застосунок» — натисни *Advanced → Go to ...*.
5. **APIs & Services → Credentials → Create credentials → OAuth client ID**, тип **Desktop app**. Скопіюй **Client ID** і **Client secret**.
6. `trans-bot google login` (або крок 3 у `setup`) → відкрий посилання, дозволь доступ.
   - На своєму комп'ютері браузер завершить усе сам.
   - На сервері остання сторінка не відкриється (`127.0.0.1 refused to connect`). Це нормально: скопіюй **адресу з рядка браузера** і встав у термінал.
7. `trans-bot google folder <посилання на папку>` — куди складати мітинги. Без цього мітинги підуть у корінь «Мого диска» (`root`).

## CLI

У Docker: `docker compose exec trans-bot trans-bot <команда>` (або `docker compose run --rm trans-bot <команда>`, якщо бот зупинений). Без Docker: `node dist/cli.cjs <команда>`.

| Команда | Що робить |
|---|---|
| `setup` | покрокове налаштування всього |
| `start` | запустити бота |
| `status` | усі налаштування (секрети приховані) + перевірка доступу до папки Drive + посилання-запрошення |
| `discord token` | новий токен бота (питає приховано, щоб не лишався в історії shell) |
| `discord invite` | посилання, щоб додати бота на сервер |
| `claude key` | новий Claude API key |
| `google login` | підключити (або перепідключити) Google-акаунт |
| `google folder <link\|id\|root>` | змінити папку на Drive |
| `google logout` | забути Google-вхід |
| `model download` | завантажити Parakeet (~465 MB) |
| `model path <dir>` | взяти модель з іншої папки |
| `config set timezone Europe/Kyiv` | часовий пояс для дат у документах |
| `config set live-transcript on` | ще й писати розпізнані фрази в текстовий канал під час мітингу (раз на 10 с) |
| `config set asr-threads 4` | скільки ядер віддати розпізнаванню |
| `config show` | налаштування як JSON (секрети приховані) |
| `meetings` | список записаних мітингів |
| `report <id>` | зробити документ ще раз (якщо Claude чи Drive впали або бот перезапустився посеред мітингу) |
| `transcribe <file.wav>` | розпізнати файл, щоб перевірити, що модель працює |

Після зміни токенів чи ключів перезапусти бота (`docker compose restart`).

Змінні оточення `DISCORD_TOKEN`, `ANTHROPIC_API_KEY`, `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET`, `GOOGLE_REFRESH_TOKEN`, `GOOGLE_DRIVE_FOLDER_ID` перекривають `config.json`, якщо так зручніше.

## Як це влаштовано

```
Discord voice ──(окремий потік на людину)──► discord-speech-recognition (src/bot, src/utils)
        │                                         │ фраза закінчилась (тиша 0,8 с)
        ▼                                         ▼
/meeting start|stop|pause|resume        Parakeet TDT v3 через sherpa-onnx (локально, src/app/asr)
                                                  │
                                                  ▼
                                   data/sessions/<id>/segments.jsonl  ← пишеться одразу, нічого не губиться
                                                  │ /meeting stop
                                                  ▼
                                   Claude Sonnet → структуровані нотатки (src/app/report)
                                                  │
                                                  ▼
                                   Google Drive: папка + Doc + Sheet + txt + json (src/app/google)
```

- `src/app/` — сам бот: CLI, Discord-команди, сесії мітингів, Claude, Google Drive.
- `src/bot/`, `src/utils/`, `src/index.ts` — бібліотека [discord-speech-recognition](https://github.com/Rei-x/discord-speech-recognition) (Rei-x, MIT): прийом голосу з Discord і поділ по людях. Remote `upstream` дивиться на оригінал, звідти можна підтягувати виправлення.

## Розробка

```bash
npm run typecheck
npm run lint
npm run test:unit
npm run build
```

## Ліцензії та авторство

- Код: MIT (див. [LICENSE](LICENSE)); основа — discord-speech-recognition © Rei-x, MIT.
- Модель розпізнавання: **NVIDIA Parakeet TDT 0.6B v3**, ліцензія CC-BY-4.0, у форматі [sherpa-onnx](https://github.com/k2-fsa/sherpa-onnx) (Apache-2.0).
