# Design, decisions and risks

![Architecture](images/architecture.svg)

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
supabase/migrations/     numbered, one per release
supabase/tests.sql       DB test suite (rolls itself back)
tests/                   npm test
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
- **Wrong person claimed a name:** in the SQL editor, `update members set user_id = null where name = 'Asha';` Then they rejoin with the code.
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
9. Friends can be pre-added as unclaimed names so they just tap "I'm …". Expenses can be added for them before they join.

## Risks and open questions

- **Supabase pausing** (see above). This is the biggest risk. Use the app weekly until the trip.
- **No signal for days:** fine for adding expenses. Balances only include others' entries after both phones have synced.
- **First open must be online:** each friend must open the trip once before losing signal.
- **iPhone:** add to the home screen from **Safari**. iOS may clear website data after weeks of not opening it, but the server copy is safe.
- **UPI button:** opens your UPI app with the amount filled in. Some apps (especially on iPhone) block links from websites. Then use **Copy UPI ID** and pay manually, then **Mark as paid**.
- **Hosting:** GitHub Pages on a personal account (public repo; there are no secrets in it, and the Supabase key in `config.js` is the browser-safe "publishable" key).
- **Logging out with unsynced entries** loses them (the app warns you).


---



## Chat-based entry: what we considered


| Option | Free? | Works? | Verdict |
|---|---|---|---|
| **Quick-add box in the app** (built) | ✅ | ✅ Works offline, no setup | **Use this.** It's the "type a message" experience, inside the app everyone already has. |
| **Telegram bot** | ✅ Built (needs your bot token, see below). Free on a Supabase Edge Function. | ✅ | Type "Ravi ne 600 ka cab kiya" in the chat, it shows what it understood, you tap Save. Needs internet, like the app. |
| **WhatsApp bot** | ❌ Not really. The WhatsApp Business API needs Meta business verification and per-conversation charges. Unofficial bots risk number bans. | ⚠️ | Skip. |
| **Claude chat** | Claude can't watch a group chat. Connecting Claude to the database needs a laptop setup. | ❌ for this trip | Skip. |

---

