# Split Jugaad

A Splitwise-style trip expense splitter in ₹, made for a 5-day trip with 5 friends.

It is a website, so it works on iPhone and Android with no App Store or TestFlight, and it can be added to the home screen like an app.

- **Live app:** https://jeezzzz.github.io/split-jugaad/ · invite: https://jeezzzz.github.io/split-jugaad/?join=66AFB1
- **Trip:** Spiti'26(Probably), code **66AFB1**
- **People:** Ajeesh, Satkar, Pratyush, Aditya, Hamza

Everything is free: GitHub Pages for the website, and the Supabase free tier for the database and logins.

---

## For friends: 2-minute setup

1. Open the link Ajeesh sends (`…/split-jugaad/?join=66AFB1`).
2. Tap **Sign up**. Use your email and a password (no email confirmation needed), and **save the password in your phone's password manager**.
3. Tap **I'm Satkar** (or your name). That links you to your name, and any expenses already added for you stay with you.
4. Put it on your home screen:
   - **iPhone:** use **Safari** (not Chrome or Instagram's browser). Tap **Share** (square with arrow) → **Add to Home Screen** → Add.
   - **Android:** in **Chrome**, tap ⋮ → **Install app** (or **Add to Home screen**).
5. Open it once while you have signal. After that it opens offline too.
6. Optional: on **People**, tap yourself to add a **photo** and your **UPI ID**. Your UPI ID lets others pay you in one tap.

## Using it on the trip

| You want to… | Do this |
|---|---|
| Add an expense | Tap **+ Add a split**. Type it like a message ("Satkar paid 1200 dinner for all") and tap **Fill**, or fill the form yourself. Check it, then **Save**. |
| Split unequally | **Exact ₹** to type each person's amount, or **By shares** (e.g. 2 for someone who had double). |
| Leave someone out | Untick them, or type "… except Hamza". |
| Several bills at once | Type `450+120+80` in the amount box. |
| Cancelled ticket or deposit back | Choose **Refund**. "Who got the money" is the person it came back to; tick whose cost it lowers. |
| Someone paid someone back | Choose **Payment**, or go to **Balances** and tap **Mark as paid**. |
| Cash or UPI | Pick the method at the bottom. It's just a label; the maths is the same. |
| Fix a mistake | Tap the entry → **Edit**, or **Delete** (deleted entries can be restored from **Show deleted**). |
| See who owes what | **Balances** gives the fewest payments needed, with **Pay with UPI** if the receiver added a UPI ID. |
| End-of-trip report | **Summary**: per person, by category, by day, cash vs UPI, and **Export CSV**. |

**No signal (Spiti!):** keep adding expenses. They are saved on your phone with a "not synced" tag and upload by themselves when you get signal. Don't log out while something is unsynced.

### Quick-add phrases it understands

- `Satkar paid 1200 for dinner`: everyone splits equally.
- `Hamza paid 600 cab for me and Aditya`: only me and Aditya share it.
- `800 petrol by Pratyush except Hamza`: everyone except Hamza.
- `Pratyush paid 2.5k hotel kaza`: `k` means thousand.
- `Aditya gave Satkar 500 cash`: a payment between two people.
- `refund 400 train for me, Satkar`: a refund.

It always fills the form first. Nothing is saved until you tap **Save**.

---

## Telegram, WhatsApp or chat: can we just message "X paid Y"?

| Option | Free? | Works? | Verdict |
|---|---|---|---|
| **Quick-add box in the app** (built) | ✅ | ✅ Works offline, no setup | **Use this.** It's the "type a message" experience, inside the app everyone already has. |
| **Telegram bot** | ✅ Built (needs your bot token, see below). Free on a Supabase Edge Function. | ✅ | Type "Hamza ne 600 ka cab kiya" in the chat, it shows what it understood, you tap Save. Needs internet, like the app. |
| **WhatsApp bot** | ❌ Not really. The WhatsApp Business API needs Meta business verification and per-conversation charges. Unofficial bots risk number bans. | ⚠️ | Skip. |
| **Claude chat** | Claude can't watch a group chat. Connecting Claude to the database needs a laptop setup. | ❌ for this trip | Skip. |

---

## How it's built (and why)

- **Frontend:** plain HTML/JS, no build step (`index.html`, `app.js`, `balance.js`), installable as a PWA (`manifest.json`, `sw.js`, icons).
- **Backend:** Supabase Postgres plus Auth. The browser can only **read** your own trips (Row Level Security). **Every write** goes through a checked database function (`save_entry`, `join_trip`, …) that validates membership and amounts, and checks that the splits add up to the total. A buggy or tampered phone can't corrupt the data.
- **Money** is stored as whole paise (₹12.50 = 1250), so there are no rounding errors. With an equal split, leftover paise go to the first people.
- **Balance** = what you paid − your share ± payments. "Settle up" uses a greedy plan with the fewest transfers.
- **Offline:**
  - The app is cached by the service worker.
  - Trip data is cached per phone.
  - New, edited and deleted entries are queued and retried. Each new entry has its own id, so retries never duplicate.
  - The background refresh runs every 30 s and skips photos to save data.
- **Photos:** shrunk on the phone (profile about 3–8 KB, trip about 30–80 KB) and stored in the database, so no storage bucket is needed. Everyone gets a random animal picture until they upload one.

### Files

```
index.html   UI + styles          app.js     all screens and logic
balance.js   money maths + quick-add parser (tested)
sw.js        offline cache: bump VERSION on every deploy
supabase/schema.sql      the whole database, safe to re-run
supabase/v3_photos.sql   last migration (photos)  
supabase/tests.sql       DB test suite (rolls itself back)
balance.test.js, quick.test.js   run with: node balance.test.js && node quick.test.js
```

### Supabase free tier (what matters for us)

- 500 MB database. We'll use under 5 MB.
- 5 GB egress per month. Our worst-case estimate is about 1–2 GB for the trip.
- 50,000 monthly users.
- No backups. Use **Summary → Export CSV** at the end of each day.
- ⚠️ **The project pauses after 7 days with no activity.** Open the app at least once a week before the trip. If it's paused, log in at supabase.com on a phone and tap **Restore project** (takes a few minutes).

### Deploy a change

```bash
# edit files, then bump VERSION in sw.js so phones pick up the new version
git commit -am "change" && git push   # GitHub Pages redeploys in ~1 min
```

Phones show "App updated. Tap here to reload."

### Admin recipes

- **Someone forgot their password:** the trip creator opens **People → their name → Reset password**. Or run this in the Supabase SQL editor:
  `update auth.users set encrypted_password = extensions.crypt('newpass123', extensions.gen_salt('bf')) where email = 'x@y.com';`
- **Wrong person claimed a name:** in the SQL editor, `update members set user_id = null where name = 'Satkar';` Then they rejoin with the code.
- **Back up everything:** Supabase → Table editor → export `entries` and `splits` as CSV, or use the in-app CSV.

---

## Decisions I made

1. Built our own instead of using **Spliit** (the best open-source Splitwise clone, MIT licence, free at spliit.app). Spliit has no offline mode, refunds aren't first-class, and it has no UPI links. Spliit is still a decent **backup** if this ever breaks: create a group there in 1 minute.
2. Login uses email and password with no email confirmation. It's free with no SMS or email costs, and there are no "check your inbox" problems in the mountains. Phone-number login needs paid SMS, so I didn't build it.
3. Anyone with the trip code can join. That's fine for 5 friends; the code isn't public anywhere.
4. The trip creator can reset passwords and edit or remove unclaimed people.
5. Any trip member can edit or delete any entry. Every change is recorded with who did it and when, and deletes can be undone.
6. When two people edit the same entry, the last save wins.
7. One payer per expense. If two people paid one bill, add two entries.
8. Photos are stored in the database instead of a storage bucket. That's simpler and offline-friendly, and the size limit is enforced by the database.
9. Your 4 friends were pre-added as unclaimed names so they just tap "I'm …". Expenses can be added for them before they join.

## Risks and open questions

- **Supabase pausing** (see above). This is the biggest risk. Use the app weekly until the trip.
- **No signal for days:** fine for adding expenses. Balances only include others' entries after both phones have synced.
- **First open must be online:** each friend must open the trip once before losing signal.
- **iPhone:** add to the home screen from **Safari**. iOS may clear website data after weeks of not opening it, but the server copy is safe.
- **UPI button:** opens your UPI app with the amount filled in. Some apps (especially on iPhone) block links from websites. Then use **Copy UPI ID** and pay manually, then **Mark as paid**.
- **Hosting:** GitHub Pages on a personal account (public repo; there are no secrets in it, and the Supabase key in `config.js` is the browser-safe "publishable" key).
- **Logging out with unsynced entries** loses them (the app warns you).


---

## Hinglish and the Telegram bot

**Hinglish quick-add** works in the app (Add → Quick add) and in the bot. It's rule-based, free and offline. Examples:
`Satkar ne 1200 ka dinner kiya` · `maine Hamza ko 300 diye` · `Hamza ne mujhe 700 diye cash` · `petrol 600 Satkar ne, Aditya ko chhod ke` · `dedh hazaar hotel Pratyush ne diye` · `Hamza ne 2.5k ka cab kiya mere aur Aditya ke liye` · `Aditya ne Satkar se 400 liye`.
It understands number words (*dedh, dhai, saade teen sau, paanch hazaar, 1 lakh*), *ne / ko / se / ke liye / ke bina / chhod ke / sab / wapas / udhaar*. It is Latin-script only (no Devanagari). Tests: `node hinglish.test.js`.

**Telegram bot setup (one time, about 10 minutes):**
1. Telegram → @BotFather → `/newbot` → pick a name → copy the **token**.
2. Supabase SQL editor: run `supabase/v4_telegram.sql` (already run on the live project).
3. `node tools/build-bot.js` makes `supabase/functions/telegram-bot/index.ts`. Supabase → Edge Functions → Deploy a new function → name it `telegram-bot` → paste that file → Deploy. In the function's settings turn **off** "Verify JWT".
4. Edge Functions → Secrets: add `TELEGRAM_BOT_TOKEN` and `TELEGRAM_WEBHOOK_SECRET` (any long random string).
5. Point Telegram at the function (once): `https://api.telegram.org/bot<TOKEN>/setWebhook?url=https://zuijwatxptofuhjrcovy.supabase.co/functions/v1/telegram-bot&secret_token=<WEBHOOK_SECRET>`
6. Put the bot's username in `config.js` (`TELEGRAM_BOT`), bump `VERSION` in `sw.js`, push.
7. Each person: app → People → **Connect Telegram** → tap the button (or send the 6-digit code to the bot).

Bot commands: type an expense, `/balance`, `/list`, `/undo`, `/help`. In a group chat start with `/add`. The bot always asks before saving, and every bot entry can be undone.

## Kitty, Telegram pings, nightly backup (v5)

Run `supabase/v5_extras.sql` once in the Supabase SQL Editor, redeploy the `telegram-bot` function
(`node tools/build-bot.js`, paste `index.ts`), then set the webhook secret for the database once:

```sql
update app_config set value = '<your TELEGRAM_WEBHOOK_SECRET>' where key = 'bot_secret';
```

- **Kitty:** Balances tab → Start a kitty. "Add money" records a payment into it; "Spend from kitty" is an expense paid by Kitty.
  In the bot: "500 petrol from kitty", "Satkar put 2000 in kitty", `/kitty`.
- **Pings:** when someone saves an entry that involves you, the bot messages you (on by default, `/notify off`).
- **Daily summary:** opt-in per person (`/daily on` or People → Telegram card), sent 9 pm IST.
- **Backup:** every night 11 pm IST the trip creator gets a CSV in Telegram. `/backup` sends one now.


## Bot commands (v6)
`/add` an expense (also several: `dinner 1200, cab 600`), `/items` split a bill by who ate what, `/settle` (tap to record a payment), `/summary`, `/find x` (searches titles, notes, names, dates, amounts), `/who`, `/today`, `/remind`, `/budget 50000`.
Reply to any bot message with `actually 1400`, `make it cash`, `paid by Hamza`, `rename to Lunch` or `delete` to fix it.
Input understood: `4 chai at 30`, `dinner 1000 + 10% tip`, `on 12 dec`, `3 days ago`, `Hamza 70%`, `split 2:1:1`, `except / excluding / bina`.
One-time SQL for v6: `supabase/v6_extras.sql` (already part of `schema.sql`).
