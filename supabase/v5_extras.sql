-- v5: shared kitty, Telegram pings / nightly backup / opt-in daily summary.
-- Run once in Supabase -> SQL Editor. Safe to re-run.

create extension if not exists pg_net;
create extension if not exists pg_cron;

alter table members add column if not exists is_kitty boolean not null default false;
alter table telegram_links add column if not exists notify boolean not null default true;
alter table telegram_links add column if not exists daily boolean not null default false;

create table if not exists app_config (key text primary key, value text not null);
alter table app_config enable row level security;
insert into app_config(key, value) values ('bot_url', 'https://zuijwatxptofuhjrcovy.supabase.co/functions/v1/telegram-bot')
  on conflict (key) do update set value = excluded.value;
-- placeholder only; after running this file, set the real secret once (see README):
--   update app_config set value = '<your TELEGRAM_WEBHOOK_SECRET>' where key = 'bot_secret';
insert into app_config(key, value) values ('bot_secret', 'PASTE_WEBHOOK_SECRET') on conflict (key) do nothing;
grant select on app_config to service_role;
grant update on telegram_links to service_role;

-- A kitty is a normal member flagged is_kitty. Adding money = payment person -> Kitty.
-- Spending from it = expense paid by Kitty. Leftover shows up in settle-up as Kitty -> person.
create or replace function create_kitty(p_trip uuid) returns uuid
language plpgsql security definer set search_path = public as $$
declare k uuid;
begin
  if not is_member(p_trip) then raise exception 'You are not in this trip'; end if;
  select id into k from members where trip_id = p_trip and is_kitty;
  if k is not null then return k; end if;
  insert into members(trip_id, name, is_kitty) values (p_trip, 'Kitty', true) returning id into k;
  return k;
end $$;
revoke execute on function create_kitty(uuid) from public, anon;
grant execute on function create_kitty(uuid) to authenticated;

create or replace function set_telegram_prefs(p_notify boolean, p_daily boolean) returns void
language sql security definer set search_path = public as
$$ update telegram_links set notify = coalesce(p_notify, notify), daily = coalesce(p_daily, daily) where user_id = auth.uid() $$;
revoke execute on function set_telegram_prefs(boolean, boolean) from public, anon;
grant execute on function set_telegram_prefs(boolean, boolean) to authenticated;

-- Tell the bot about a saved entry (it pings the people involved). Never blocks or breaks a save.
create or replace function notify_entry(p_entry uuid, p_new boolean) returns void
language plpgsql security definer set search_path = public as $$
declare u text; s text;
begin
  select value into u from app_config where key = 'bot_url';
  select value into s from app_config where key = 'bot_secret';
  if u is null or s is null or s = 'PASTE_WEBHOOK_SECRET' then return; end if;
  perform net.http_post(url := u,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-telegram-bot-api-secret-token', s),
    body := jsonb_build_object('job', 'notify', 'entry', p_entry, 'actor', auth.uid(), 'is_new', p_new));
exception when others then null;
end $$;
revoke execute on function notify_entry(uuid, boolean) from public, anon, authenticated;

create or replace function trip_preview(p_code text) returns jsonb
language plpgsql security definer set search_path = public stable as $$
declare t trips;
begin
  if auth.uid() is null then raise exception 'Please log in again'; end if;
  select * into t from trips where code = upper(trim(p_code));
  if t.id is null then raise exception 'No trip with code %', upper(trim(p_code)); end if;
  return jsonb_build_object('trip_id', t.id, 'name', t.name, 'already_member', is_member(t.id),
    'members', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'claimed', m.user_id is not null) order by m.created_at)
                         from members m where m.trip_id = t.id and not m.is_kitty), '[]'::jsonb));
end $$;


create or replace function save_entry(
  p_trip uuid, p_kind text, p_title text, p_category text, p_amount bigint,
  p_paid_by uuid, p_method text, p_note text, p_date date, p_splits jsonb,
  p_id uuid default null, p_new_id uuid default null
) returns uuid language plpgsql security definer set search_path = public as $$
declare eid uuid; n int; ndist int; npos int; nneg int; total numeric;
begin
  if not is_member(p_trip) then raise exception 'You are not in this trip'; end if;
  if p_kind not in ('expense','refund','settlement') then raise exception 'Unknown entry type'; end if;
  if coalesce(trim(p_title), '') = '' then raise exception 'Add a description'; end if;
  if p_amount is null or p_amount <= 0 then raise exception 'Amount must be more than 0'; end if;
  if not exists(select 1 from members where id = p_paid_by and trip_id = p_trip) then
    raise exception 'The payer is not in this trip'; end if;
  if p_splits is null or jsonb_typeof(p_splits) <> 'array' then raise exception 'Missing split'; end if;
  select count(*), count(distinct x->>'member_id'), count(*) filter (where (x->>'share')::bigint > 0),
         count(*) filter (where (x->>'share')::bigint < 0), coalesce(sum((x->>'share')::bigint), 0)
    into n, ndist, npos, nneg, total from jsonb_array_elements(p_splits) x;
  if npos = 0 then raise exception 'Pick at least one person'; end if;
  if ndist <> n then raise exception 'The same person is in the split twice'; end if;
  if nneg > 0 then raise exception 'Shares cannot be negative'; end if;
  if total <> p_amount then
    raise exception 'Split adds up to ₹% but the amount is ₹%', round(total / 100.0, 2), round(p_amount / 100.0, 2); end if;
  if exists(select 1 from jsonb_array_elements(p_splits) x
            where not exists(select 1 from members m where m.id = (x->>'member_id')::uuid and m.trip_id = p_trip)) then
    raise exception 'Someone in the split is not in this trip'; end if;
  if p_kind = 'settlement' and (npos <> 1 or exists(select 1 from jsonb_array_elements(p_splits) x
      where (x->>'share')::bigint > 0 and (x->>'member_id')::uuid = p_paid_by)) then
    raise exception 'A payment goes from one person to one other person'; end if;

  if p_id is not null then
    update entries set kind = p_kind, title = trim(p_title), category = coalesce(p_category, 'other'),
      amount = p_amount, paid_by = p_paid_by, method = p_method, note = nullif(trim(p_note), ''),
      entry_date = coalesce(p_date, current_date), updated_by = auth.uid(), updated_at = now()
    where id = p_id and trip_id = p_trip and deleted_at is null;
    if not found then raise exception 'This entry was deleted by someone else'; end if;
    delete from splits where entry_id = p_id;
    eid := p_id;
  else
    if p_new_id is not null and exists(select 1 from entries where id = p_new_id and trip_id = p_trip) then
      return p_new_id; -- already saved by an earlier retry
    end if;
    insert into entries(id, trip_id, kind, title, category, amount, paid_by, method, note, entry_date, created_by)
    values (coalesce(p_new_id, gen_random_uuid()), p_trip, p_kind, trim(p_title), coalesce(p_category, 'other'),
            p_amount, p_paid_by, p_method, nullif(trim(p_note), ''), coalesce(p_date, current_date), auth.uid())
    returning id into eid;
  end if;
  insert into splits(entry_id, member_id, share)
    select eid, (x->>'member_id')::uuid, (x->>'share')::bigint
    from jsonb_array_elements(p_splits) x where (x->>'share')::bigint > 0;
  begin perform notify_entry(eid, p_id is null); exception when others then null; end;
  return eid;
end $$;


-- Schedules (UTC): backup 23:00 IST, daily summary 21:00 IST (only for people who turned it on).
select cron.unschedule(jobid) from cron.job where jobname in ('sj-backup', 'sj-daily');
select cron.schedule('sj-backup', '30 17 * * *', $c$ select net.http_post(
  url := (select value from app_config where key = 'bot_url'),
  headers := jsonb_build_object('Content-Type', 'application/json', 'x-telegram-bot-api-secret-token', (select value from app_config where key = 'bot_secret')),
  body := '{"job":"backup"}'::jsonb) $c$);
select cron.schedule('sj-daily', '30 15 * * *', $c$ select net.http_post(
  url := (select value from app_config where key = 'bot_url'),
  headers := jsonb_build_object('Content-Type', 'application/json', 'x-telegram-bot-api-secret-token', (select value from app_config where key = 'bot_secret')),
  body := '{"job":"daily"}'::jsonb) $c$);
