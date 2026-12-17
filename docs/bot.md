# Telegram bot

![The Telegram bot](images/bot.svg)

Type an expense in a DM or a group. The bot shows what it understood and you tap **Save**, **Edit** or **Cancel**. Buttons answer instantly with a "Saving…" state. Every bot entry can be undone.

In a group it reads only `/commands`, `@your_bot` mentions and replies to it, so keep Group Privacy ON in BotFather.

## Commands

| Command | What it does |
|---|---|
| `/add Asha paid 1200 dinner` | add an expense (in groups, start with `/add` or mention the bot) |
| `/items` | split a bill by what each person ate |
| `/settle` | who pays whom, with UPI ids. One tap records a payment, with Undo |
| `/summary` | totals by person, category and day |
| `/find x` | search titles, notes, names, dates, amounts |
| `/who`, `/today` | your balance, today's spending |
| `/balance`, `/list`, `/undo`, `/kitty`, `/backup` | balances, last 5 entries, delete your last entry, kitty, CSV now |
| `/remind` | DM everyone who owes (only people linked on Telegram, with pings on) |
| `/budget 50000` | trip budget. Warns at 80% and when crossed |
| `/nick asha paaji, sardarji` | nicknames. `/nick` lists them, `/nick asha -` clears |
| `/notify on\|off`, `/daily on\|off` | pings when an entry involves you, a 9 pm summary |
| `/app` | open the app |

**Fix by replying** to a preview or a saved message: `actually 1400`, `make it cash`, `paid by Ravi`, `rename to Lunch`, `delete`.

## Set up

1. Telegram → @BotFather → `/newbot` → copy the token.
2. Supabase SQL editor: run `supabase/schema.sql` (it already includes every migration), or the numbered files in `supabase/migrations/` from `004` on.
3. `npm run build:bot`, then Supabase → Edge Functions → new function `telegram-bot` → paste `supabase/functions/telegram-bot/index.ts` → Deploy. Turn **off** "Verify JWT".
4. Edge Function secrets: `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` (any long random string). Never commit these.
5. Point Telegram at the function (once), replacing the placeholders:
   `https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://<project-ref>.supabase.co/functions/v1/telegram-bot&secret_token=<WEBHOOK_SECRET>`
6. Put the bot username in `config.js` (`TELEGRAM_BOT`), bump `VERSION` in `sw.js`, push.
7. For the nightly backup and daily summary, run once: `update app_config set value = '<WEBHOOK_SECRET>' where key = 'bot_secret';`
8. Each person: app → **People → Connect Telegram**.

## Updating the bot

Edit `bot.ts` or `balance.js`, run `npm run build:bot`, paste the new `index.ts` into the function and Deploy. The generated file starts with a "GENERATED" comment. Do not edit it by hand.
