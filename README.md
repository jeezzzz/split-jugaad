<p align="center"><img src="docs/images/banner.svg" alt="Split Jugaad: split trip expenses in rupees. Works offline, Hinglish input, Telegram bot, UPI settle-up, 100% free." width="100%"></p>

<p align="center">
  <a href="https://jeezzzz.github.io/split-jugaad/"><b>Open the app</b></a> ·
  <a href="docs/setup.md">Host your own</a> ·
  <a href="docs/bot.md">Telegram bot</a> ·
  <a href="docs/parser.md">Quick-add language</a> ·
  <a href="CHANGELOG.md">Changelog</a>
</p>

<p align="center">
  <img alt="version" src="https://img.shields.io/badge/version-2.2.1-6a4de0">
  <img alt="license" src="https://img.shields.io/badge/license-MIT-blue">
  <img alt="cost" src="https://img.shields.io/badge/cost-%E2%82%B90-brightgreen">
  <img alt="no build step" src="https://img.shields.io/badge/build-none-lightgrey">
  <img alt="offline" src="https://img.shields.io/badge/works-offline-orange">
</p>

**Split Jugaad** is a Splitwise-style expense splitter for a group trip, in ₹. It is a website you add to your home screen, so there is no App Store, no TestFlight and no paywall. It runs on free tiers only: GitHub Pages for the site and Supabase for the database, logins and the Telegram bot.

It was built for a 5-person, 5-day Spiti trip, where signal comes and goes. So it is **offline-first**: add expenses with no signal and they sync when you are back online.

![The app: expense list, quick add, who pays whom](docs/images/app.svg)

## Features

**Splitting**
- Equal, exact ₹ or by shares. Leave anyone out. Several bills at once (`450+120+80`).
- **Split a bill by items**: enter each dish, tap who ate it, tax and tip are shared in proportion.
- Refunds, payments between people and a shared **kitty** (cash pool).
- Money is stored as whole paise, so nothing is lost to rounding.

**Settling**
- Fewest payments needed to clear everything, with **Pay with UPI** (opens your UPI app with the amount filled in) and **Mark as paid**.
- Summary by person, category, day and payment method, plus **Export CSV**.

**Typing it like a message** (in the app and the bot)
- English and Hinglish: `Ravi ne 600 ka cab kiya, Kabir ko chhod ke`, `dedh hazaar hotel`, `maine Asha ko 500 diye`.
- Quantities, tips, dates and shares: `4 chai at 30`, `dinner 1000 + 10% tip`, `on 12 dec`, `Ravi 70%`, `split 2:1:1`.
- **Nicknames** (`paaji`, `sardarji`, `tesu`) and typo-fixing for names. If a name is unclear it **asks instead of guessing**.
- Full list: [docs/parser.md](docs/parser.md).

**Telegram bot** (works in a group or a DM)
- Shows what it understood, you tap **Save**, **Edit** or **Cancel**. In groups it reads only `/commands` and @mentions.
- `/items` bill by items · `/settle` one-tap payments · `/summary` · `/find` · `/who` · `/today` · `/remind` · `/budget` · `/nick`.
- Reply to a bot message with `actually 1400`, `make it cash`, `paid by Ravi` or `delete` to fix it.
- Pings, a nightly CSV backup and an optional daily summary. Full list: [docs/bot.md](docs/bot.md).

![The Telegram bot](docs/images/bot.svg)

**Search** every entry by title, notes, people, date and amount, including ranges: `>500`, `under 300`, `200-800`.

## Quick start

1. Open https://jeezzzz.github.io/split-jugaad/ on a phone, then **Sign up** (email and password).
2. Create a trip, or join one with a code a friend sent.
3. **Add to Home screen** (iPhone: Safari → Share. Android: Chrome → ⋮ → Install app).
4. Tap **+ Add a split** and type `Asha paid 1200 dinner for all`.

That public site is a demo instance. To run your own copy for your own group, see [docs/setup.md](docs/setup.md). It takes about 15 minutes and costs nothing.

More on daily use: [docs/using-the-app.md](docs/using-the-app.md).

## How it is built

![Architecture](docs/images/architecture.svg)

| Part | What | Where |
|---|---|---|
| App | Plain HTML and JS, no build step, PWA with a cache-first service worker | `index.html`, `app.js`, `sw.js` |
| Money and parser | Integer-paise maths, split rules, settle-up, quick-add parser. One file, shared by app and bot | `balance.js` |
| Database | Postgres with row-level security. Users can only read. Every write is a checked `SECURITY DEFINER` function | `supabase/schema.sql`, `supabase/migrations/` |
| Bot | Supabase Edge Function. `bot.ts` plus `balance.js` bundled into `index.ts` | `supabase/functions/telegram-bot/`, `tools/build-bot.js` |
| Tests | Maths, parser, Hinglish, nicknames. DB tests roll themselves back | `tests/`, `supabase/tests.sql` |

Design decisions, risks and admin recipes are in [docs/design.md](docs/design.md).

## Repository layout

```
.
├── index.html, app.js, sw.js, manifest.json, config.js   the app (served as-is by GitHub Pages)
├── balance.js                                            money maths + parser (app and bot)
├── supabase/
│   ├── schema.sql              whole database, safe to re-run
│   ├── migrations/             numbered changes, newest last
│   ├── functions/telegram-bot/ bot.ts (source) + index.ts (generated, paste into Supabase)
│   └── tests.sql               database tests
├── tests/                      node tests (npm test)
├── tools/build-bot.js          bundles balance.js + bot.ts
└── docs/                       guides and images
```

## Develop

```bash
npm test             # maths, parser, Hinglish, nicknames
npm run build:bot    # regenerate supabase/functions/telegram-bot/index.ts
python3 -m http.server 8000   # then open http://localhost:8000 (service worker is off on localhost)
```

Bump `VERSION` in `sw.js` on every deploy, or phones keep serving the cached app. See [CONTRIBUTING.md](CONTRIBUTING.md).

## Limits to know

- Supabase's free tier **pauses a project after 7 days without activity**. Open the app at least weekly before a trip.
- One payer per entry (two payers means two entries).
- Latin-script Hinglish only, no Devanagari.
- Receipt photos and voice notes are not supported. They need paid AI services.

## Licence

[MIT](LICENSE)
