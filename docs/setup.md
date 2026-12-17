# Host your own

Everything below is free. About 15 minutes.

## 1. Supabase (database and logins)
1. Create a free project at supabase.com.
2. **SQL Editor** → paste and run `supabase/schema.sql`. It is safe to re-run and contains every migration.
3. **Authentication → Providers → Email**: turn **off** "Confirm email" (no inbox needed in the mountains).
4. **Project Settings → API**: copy the project URL and the **publishable** (anon) key.

## 2. The site
1. Fork or copy this repo to your own GitHub account (a personal one).
2. Put the URL and publishable key in `config.js`. They are browser-safe.
3. **Settings → Pages**: deploy from the `main` branch, root folder.
4. Open `https://<you>.github.io/<repo>/`.

## 3. Optional: the Telegram bot
See [bot.md](bot.md).

## 4. Before a trip
- Everyone opens the trip once **with signal**, so it works offline later.
- Open the app at least once a week: the free Supabase project pauses after 7 days of no activity (restore it from the Supabase dashboard if it does).
- Use **Summary → Export CSV** as a backup. The bot also sends a nightly CSV to the trip creator.

## Deploying a change
```bash
npm test
# bump VERSION in sw.js so phones pick up the new files
git commit -am "change" && git push     # Pages redeploys in about a minute
```
The first open after an update serves the old cached app, the next one the new one. The app shows "App updated. Tap here to reload."
