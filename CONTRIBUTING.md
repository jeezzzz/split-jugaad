# Contributing

Small project, small rules.

1. `npm test` must pass. Add a case to `tests/` for every parser or maths change.
2. Money is **integer paise** everywhere. Never use floats for amounts.
3. `balance.js` is shared by the app and the bot. After editing it or `bot.ts`, run `npm run build:bot` and commit the regenerated `index.ts`.
4. Bump `VERSION` in `sw.js` when you change anything the app serves, and `APP_VERSION` in `app.js` and `package.json` for a release.
5. Database changes go in a new numbered file in `supabase/migrations/` **and** are appended to `supabase/schema.sql`. Writes must go through a `SECURITY DEFINER` function that checks membership.
6. Add a line to `CHANGELOG.md`.
7. Never commit tokens. The Supabase publishable key in `config.js` is browser-safe. The Telegram bot token and webhook secret live only in Supabase secrets.

Commit messages: one short imperative line, then details if needed.
