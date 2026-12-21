# Changelog

Format: [Keep a Changelog](https://keepachangelog.com). Versions follow [SemVer](https://semver.org): the major number changes when the database or bot needs a manual step that breaks older setups.

## [2.2.2] - 2026-12-21
### Fixed
- Bot: amounts with paise showed as `₹4,026.4`; now `₹4,026.40`.
### Added
- Bot: Edit → Split has a **👥 Everyone** button and a clearer hint. A preview where only one person shares it shows a warning.

## [2.2.1] - 2026-12-17
### Fixed
- Bot: replying `600 was paid, 120 each` to a preview created two junk entries. Replies now understand "N was paid", "N each / per head" and "total N". A reply that is not understood gets a hint, never a new entry. Several-entries mode needs a title on every part.
### Added
- Keep-warm ping every 3 minutes so the first tap after a quiet spell is fast. Run `supabase/migrations/008_keep_warm.sql`.

## [2.2.0] - 2026-12-17
### Added
- Split a bill **by items** in the app (tap who ate what, tax and tip shared in proportion).
- **Nicknames** per person (app People tab, bot `/nick`). Quick add and the bot understand them. Run `supabase/migrations/007_nicknames.sql`.
- When a typed name is probably a typo but not clearly one person, the app and the bot **ask** instead of guessing. Clear typos are still fixed silently.
- Search by amount ranges (`>500`, `under 300`, `200-800`) and by each person's share.
- Bot buttons show **"Saving…"** at once while the work finishes.
### Fixed
- Search keeps focus across background refreshes. Background refreshes no longer redraw when nothing changed.

## [2.1.0] - 2026-12-17
### Added
- Bot: `/settle` (one-tap payments with UPI ids), `/summary`, `/find`, `/who`, `/today`, `/remind`, `/budget` (80% and 100% warnings).
- Bot: reply to a message to correct it (`actually 1400`, `make it cash`, `paid by X`, `rename to Y`, `delete`), several entries in one message, duplicate warning.
- Parser: quantities (`4 chai at 30`), tip and tax percent, dates (`on 12 dec`, `last night`, `3 days ago`), percent and ratio splits, `excluding` and `bina`.
- App: search across title, notes, people, method, date and amount. Run `supabase/migrations/006_bot_edit_budget.sql`.

## [2.0.0] - 2026-12-17
### Added
- Bot: Edit button (payer, split, method), "Open in app" button that opens the add sheet pre-filled, `/items` bill splitting.
- Bot in groups reads only `/commands`, @mentions and replies to it.
### Changed
- Bot button taps are answered immediately.

## [1.3.0] - 2026-12-16
### Added
- Kitty (shared cash pool), Telegram pings, optional daily summary, nightly CSV backup (`005_kitty_pings_backup.sql`).
- UPI return prompt, "Pay with UPI" for any payee, My UPI ID card.

## [1.2.0] - 2026-12-16
### Added
- Telegram bot (Supabase Edge Function) and the Connect Telegram card (`004_telegram.sql`).
- Hinglish quick-add parser: several payers, dates, name typos, currency formats.

## [1.0.0] - 2026-12-16
### Added
- First release: offline-first PWA, email and password login, trips with codes, equal, exact and share splits, refunds, payments, settle-up plan, summary, CSV export, photos.
