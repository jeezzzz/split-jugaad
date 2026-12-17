-- v8: keep the bot's Edge Function warm so the first tap after a quiet spell is not slow.
-- Pings every 3 minutes (about 14,000 calls a month; the free tier allows 500,000).
select cron.unschedule(jobid) from cron.job where jobname = 'sj-warm';
select cron.schedule('sj-warm', '*/3 * * * *', $c$ select net.http_post(
  url := (select value from app_config where key = 'bot_url'),
  headers := jsonb_build_object('Content-Type', 'application/json', 'x-telegram-bot-api-secret-token', (select value from app_config where key = 'bot_secret')),
  body := '{"ping":true}'::jsonb) $c$);
