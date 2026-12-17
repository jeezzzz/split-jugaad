# Security

- The browser only ever uses the Supabase **publishable** key. Row-level security allows reads of your own trips only. Every write goes through a database function that checks membership and amounts.
- The Telegram bot token and webhook secret are stored as Supabase Edge Function secrets, never in this repo. The webhook rejects requests without the `x-telegram-bot-api-secret-token` header.
- Anyone with a trip code can join that trip. Treat codes like a group invite link.

Found a problem? Open a private security advisory on this repository (Security tab → Report a vulnerability) instead of a public issue.
