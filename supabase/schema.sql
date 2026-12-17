-- Split Jugaad schema v2. Fresh install: Supabase -> SQL Editor -> paste all -> Run.
-- Safe to re-run: tables use IF NOT EXISTS, functions use CREATE OR REPLACE.
-- Money is integer paise (₹1 = 100). All writes go through the functions below,
-- which validate everything; clients can only SELECT (and RLS limits that to their trips).

create extension if not exists pgcrypto with schema extensions;

create table if not exists profiles (
  id uuid primary key references auth.users on delete cascade,
  name text not null
);

create table if not exists trips (
  id uuid primary key default gen_random_uuid(),
  name text not null,
  code text unique not null default upper(substr(md5(random()::text), 1, 6)),
  created_by uuid default auth.uid(),
  created_at timestamptz default now()
);

-- A member is a person in the trip. user_id is null until that person signs up and
-- claims it, so the trip creator can add all 5 people on day one.
create table if not exists members (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references trips on delete cascade,
  user_id uuid references auth.users on delete set null,
  name text not null check (length(trim(name)) between 1 and 40),
  upi text check (upi is null or length(upi) <= 80),
  created_at timestamptz default now(),
  unique (trip_id, user_id)
);
create unique index if not exists members_trip_name on members (trip_id, lower(trim(name)));

-- kind: expense | refund (money came back, reduces sharers' cost) | settlement (one person paid another)
create table if not exists entries (
  id uuid primary key default gen_random_uuid(),
  trip_id uuid not null references trips on delete cascade,
  kind text not null check (kind in ('expense','refund','settlement')),
  title text not null check (length(trim(title)) between 1 and 120),
  category text not null default 'other'
    check (category in ('food','travel','stay','fuel','activity','drinks','shopping','other')),
  amount bigint not null check (amount > 0 and amount <= 10000000000),
  paid_by uuid not null references members,
  method text not null default 'upi' check (method in ('upi','cash','card')),
  note text check (note is null or length(note) <= 500),
  entry_date date not null default current_date,
  created_by uuid default auth.uid(),
  created_at timestamptz default now(),
  updated_by uuid,
  updated_at timestamptz,
  deleted_by uuid,
  deleted_at timestamptz
);
create index if not exists entries_trip on entries (trip_id);

create table if not exists splits (
  entry_id uuid references entries on delete cascade,
  member_id uuid references members,
  share bigint not null check (share > 0),
  primary key (entry_id, member_id)
);
create index if not exists splits_member on splits (member_id);

-- ---------- helpers ----------
create or replace function is_member(t uuid) returns boolean
language sql security definer set search_path = public stable as
$$ select exists(select 1 from members where trip_id = t and user_id = auth.uid()) $$;

create or replace function handle_new_user() returns trigger
language plpgsql security definer set search_path = public as $$
begin
  insert into profiles(id, name)
  values (new.id, coalesce(nullif(trim(new.raw_user_meta_data->>'name'), ''), split_part(new.email, '@', 1)))
  on conflict (id) do nothing;
  return new;
end $$;
drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created after insert on auth.users
  for each row execute function handle_new_user();

-- ---------- trips & people ----------
create or replace function create_trip(p_name text, p_my_name text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare tid uuid;
begin
  if auth.uid() is null then raise exception 'Please log in again'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Give the trip a name'; end if;
  insert into trips(name, created_by) values (trim(p_name), auth.uid()) returning id into tid;
  insert into members(trip_id, user_id, name) values (tid, auth.uid(),
    coalesce(nullif(trim(p_my_name), ''), (select name from profiles where id = auth.uid()), 'Me'));
  return tid;
end $$;

-- What someone sees after typing a code, before joining: trip name + who is in it.
create or replace function trip_preview(p_code text) returns jsonb
language plpgsql security definer set search_path = public stable as $$
declare t trips;
begin
  if auth.uid() is null then raise exception 'Please log in again'; end if;
  select * into t from trips where code = upper(trim(p_code));
  if t.id is null then raise exception 'No trip with code %', upper(trim(p_code)); end if;
  return jsonb_build_object('trip_id', t.id, 'name', t.name, 'already_member', is_member(t.id),
    'members', coalesce((select jsonb_agg(jsonb_build_object('id', m.id, 'name', m.name, 'claimed', m.user_id is not null) order by m.created_at)
                         from members m where m.trip_id = t.id), '[]'::jsonb));
end $$;

-- Join by claiming an existing (unclaimed) person, or as a new person.
create or replace function join_trip(p_code text, p_member uuid default null, p_name text default null) returns uuid
language plpgsql security definer set search_path = public as $$
declare tid uuid;
begin
  if auth.uid() is null then raise exception 'Please log in again'; end if;
  select id into tid from trips where code = upper(trim(p_code));
  if tid is null then raise exception 'No trip with that code'; end if;
  if is_member(tid) then return tid; end if;
  if p_member is not null then
    update members set user_id = auth.uid() where id = p_member and trip_id = tid and user_id is null;
    if not found then raise exception 'Someone already joined as that person. Pick again.'; end if;
  else
    begin
      insert into members(trip_id, user_id, name) values (tid, auth.uid(),
        coalesce(nullif(trim(p_name), ''), (select name from profiles where id = auth.uid()), 'Friend'));
    exception when unique_violation then
      raise exception 'Someone called "%" is already in this trip. If that is you, pick your name instead.', trim(p_name);
    end;
  end if;
  return tid;
end $$;

create or replace function add_member(p_trip uuid, p_name text) returns uuid
language plpgsql security definer set search_path = public as $$
declare mid uuid;
begin
  if not is_member(p_trip) then raise exception 'You are not in this trip'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Enter a name'; end if;
  insert into members(trip_id, name) values (p_trip, trim(p_name)) returning id into mid;
  return mid;
exception when unique_violation then
  raise exception '"%" is already in this trip', trim(p_name);
end $$;

-- Edit a person's name / UPI id: allowed for yourself, for people who have not joined yet, or by the trip creator.
create or replace function update_member(p_member uuid, p_name text, p_upi text) returns void
language plpgsql security definer set search_path = public as $$
declare m members;
begin
  select * into m from members where id = p_member;
  if m.id is null or not is_member(m.trip_id) then raise exception 'You are not in this trip'; end if;
  if m.user_id is not null and m.user_id <> auth.uid()
     and not exists(select 1 from trips where id = m.trip_id and created_by = auth.uid()) then
    raise exception 'Only % (or the trip creator) can edit this', m.name;
  end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Enter a name'; end if;
  update members set name = trim(p_name), upi = nullif(trim(p_upi), '') where id = p_member;
exception when unique_violation then
  raise exception '"%" is already in this trip', trim(p_name);
end $$;

-- Remove a person who has not joined and is not used in any entry (e.g. added by mistake).
create or replace function remove_member(p_member uuid) returns void
language plpgsql security definer set search_path = public as $$
declare m members;
begin
  select * into m from members where id = p_member;
  if m.id is null or not is_member(m.trip_id) then raise exception 'You are not in this trip'; end if;
  if m.user_id is not null then raise exception '% has already joined and cannot be removed', m.name; end if;
  if exists(select 1 from entries where paid_by = p_member) or exists(select 1 from splits where member_id = p_member) then
    raise exception '% is part of some expenses (maybe deleted ones). Remove them from those first.', m.name;
  end if;
  delete from members where id = p_member;
end $$;

-- Trip creator can set a new password for a friend who forgot theirs (no email service needed).
create or replace function reset_member_password(p_member uuid, p_password text) returns void
language plpgsql security definer set search_path = public, extensions as $$
declare m members;
begin
  select * into m from members where id = p_member;
  if m.id is null or not exists(select 1 from trips where id = m.trip_id and created_by = auth.uid()) then
    raise exception 'Only the trip creator can reset passwords';
  end if;
  if m.user_id is null then raise exception '% has not joined yet', m.name; end if;
  if length(coalesce(p_password, '')) < 6 then raise exception 'Password must be at least 6 characters'; end if;
  update auth.users set encrypted_password = extensions.crypt(p_password, extensions.gen_salt('bf')), updated_at = now()
  where id = m.user_id;
end $$;

create or replace function rename_trip(p_trip uuid, p_name text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_member(p_trip) then raise exception 'You are not in this trip'; end if;
  if coalesce(trim(p_name), '') = '' then raise exception 'Give the trip a name'; end if;
  update trips set name = trim(p_name) where id = p_trip;
end $$;

create or replace function delete_trip(p_trip uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not exists(select 1 from trips where id = p_trip and created_by = auth.uid()) then
    raise exception 'Only the trip creator can delete the trip';
  end if;
  delete from entries where trip_id = p_trip; -- splits go with them; then people can go
  delete from trips where id = p_trip;
end $$;

-- ---------- entries ----------
-- Add (p_id null) or edit (p_id set). p_new_id lets the phone pick the id so an offline
-- save that is retried never creates a duplicate.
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
  return eid;
end $$;

-- Soft delete: entries go to "Deleted" and can be restored.
create or replace function delete_entry(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update entries set deleted_at = now(), deleted_by = auth.uid()
  where id = p_id and is_member(trip_id) and deleted_at is null;
end $$;

create or replace function restore_entry(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  update entries set deleted_at = null, deleted_by = null where id = p_id and is_member(trip_id);
end $$;

-- ---------- security ----------
alter table profiles enable row level security;
alter table trips enable row level security;
alter table members enable row level security;
alter table entries enable row level security;
alter table splits enable row level security;

drop policy if exists "profiles read" on profiles;
drop policy if exists "profiles update own" on profiles;
drop policy if exists "profiles read own" on profiles;
drop policy if exists "trips read" on trips;
drop policy if exists "members read" on members;
drop policy if exists "entries read" on entries;
drop policy if exists "entries delete" on entries;
drop policy if exists "splits read" on splits;
create policy "profiles read own" on profiles for select to authenticated using (id = auth.uid());
create policy "trips read" on trips for select to authenticated using (is_member(id));
create policy "members read" on members for select to authenticated using (is_member(trip_id));
create policy "entries read" on entries for select to authenticated using (is_member(trip_id));
create policy "splits read" on splits for select to authenticated
  using (exists(select 1 from entries e where e.id = entry_id and is_member(e.trip_id)));

-- Clients may only read; every write goes through the functions above.
revoke all on profiles, trips, members, entries, splits from anon, authenticated;
grant usage on schema public to authenticated;
grant select on profiles, trips, members, entries, splits to authenticated;

revoke execute on function is_member(uuid), create_trip(text, text), trip_preview(text),
  join_trip(text, uuid, text), add_member(uuid, text), update_member(uuid, text, text),
  remove_member(uuid), reset_member_password(uuid, text), rename_trip(uuid, text), delete_trip(uuid),
  save_entry(uuid, text, text, text, bigint, uuid, text, text, date, jsonb, uuid, uuid),
  delete_entry(uuid), restore_entry(uuid), handle_new_user() from public, anon;
grant execute on function is_member(uuid), create_trip(text, text), trip_preview(text),
  join_trip(text, uuid, text), add_member(uuid, text), update_member(uuid, text, text),
  remove_member(uuid), reset_member_password(uuid, text), rename_trip(uuid, text), delete_trip(uuid),
  save_entry(uuid, text, text, text, bigint, uuid, text, text, date, jsonb, uuid, uuid),
  delete_entry(uuid), restore_entry(uuid) to authenticated;
grant execute on function handle_new_user() to supabase_auth_admin;
-- v3: profile photos (DPs) and trip photo. Stored as small resized JPEG data URLs
-- (the phone shrinks them to ~10-40 KB first), so no storage bucket is needed.
alter table members add column if not exists avatar text
  check (avatar is null or (avatar like 'data:image/%' and length(avatar) <= 200000));
alter table trips add column if not exists photo text
  check (photo is null or (photo like 'data:image/%' and length(photo) <= 400000));

create or replace function set_member_avatar(p_member uuid, p_avatar text) returns void
language plpgsql security definer set search_path = public as $$
declare m members;
begin
  select * into m from members where id = p_member;
  if m.id is null or not is_member(m.trip_id) then raise exception 'You are not in this trip'; end if;
  if m.user_id is not null and m.user_id <> auth.uid()
     and not exists(select 1 from trips where id = m.trip_id and created_by = auth.uid()) then
    raise exception 'Only % (or the trip creator) can change this photo', m.name;
  end if;
  update members set avatar = p_avatar where id = p_member;
end $$;

create or replace function set_trip_photo(p_trip uuid, p_photo text) returns void
language plpgsql security definer set search_path = public as $$
begin
  if not is_member(p_trip) then raise exception 'You are not in this trip'; end if;
  update trips set photo = p_photo where id = p_trip;
end $$;

revoke execute on function set_member_avatar(uuid, text), set_trip_photo(uuid, text) from public, anon;
grant execute on function set_member_avatar(uuid, text), set_trip_photo(uuid, text) to authenticated;
-- v4: Telegram bot support. Run once in Supabase -> SQL Editor. Safe to re-run.
-- The bot is an Edge Function that uses the service role. These tables have RLS on and no
-- policies for the app, except that you can see your own link.

create table if not exists telegram_links (
  tg_user bigint primary key,
  user_id uuid not null references auth.users on delete cascade,
  created_at timestamptz default now()
);
create unique index if not exists telegram_links_user on telegram_links (user_id);
create table if not exists telegram_codes (
  code text primary key,
  user_id uuid not null references auth.users on delete cascade,
  expires_at timestamptz not null
);
create table if not exists telegram_pending (
  id uuid primary key default gen_random_uuid(),
  tg_user bigint not null,
  payload jsonb not null,
  created_at timestamptz default now()
);
alter table telegram_links enable row level security;
alter table telegram_codes enable row level security;
alter table telegram_pending enable row level security;
drop policy if exists "tg link read own" on telegram_links;
create policy "tg link read own" on telegram_links for select to authenticated using (user_id = auth.uid());

-- App: "Connect Telegram" makes a 6-digit code that is valid for 10 minutes.
create or replace function make_telegram_code() returns text
language plpgsql security definer set search_path = public as $$
declare c text;
begin
  if auth.uid() is null then raise exception 'Log in first'; end if;
  delete from telegram_codes where user_id = auth.uid() or expires_at < now();
  c := lpad((floor(random() * 1000000))::int::text, 6, '0');
  insert into telegram_codes(code, user_id, expires_at) values (c, auth.uid(), now() + interval '10 minutes');
  return c;
end $$;

create or replace function unlink_telegram() returns void
language sql security definer set search_path = public as
$$ delete from telegram_links where user_id = auth.uid() $$;

-- Bot only (service role): everything below acts as the linked user.
create or replace function bot_link(p_code text, p_tg bigint) returns uuid
language plpgsql security definer set search_path = public as $$
declare u uuid;
begin
  select user_id into u from telegram_codes where code = p_code and expires_at > now();
  if u is null then return null; end if;
  delete from telegram_links where user_id = u or tg_user = p_tg;
  insert into telegram_links(tg_user, user_id) values (p_tg, u);
  delete from telegram_codes where code = p_code;
  return u;
end $$;

create or replace function bot_as(p_user uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform set_config('request.jwt.claim.sub', p_user::text, true);
  perform set_config('request.jwt.claims', json_build_object('sub', p_user, 'role', 'authenticated')::text, true);
end $$;

create or replace function bot_save_entry(
  p_user uuid, p_trip uuid, p_kind text, p_title text, p_category text, p_amount bigint,
  p_paid_by uuid, p_method text, p_note text, p_date date, p_splits jsonb, p_new_id uuid
) returns uuid language plpgsql security definer set search_path = public as $$
begin
  perform bot_as(p_user);
  return save_entry(p_trip, p_kind, p_title, p_category, p_amount, p_paid_by, p_method, p_note, p_date, p_splits, null, p_new_id);
end $$;

create or replace function bot_delete_entry(p_user uuid, p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform bot_as(p_user);
  perform delete_entry(p_id);
end $$;

revoke execute on function make_telegram_code(), unlink_telegram() from public, anon;
grant execute on function make_telegram_code(), unlink_telegram() to authenticated;
revoke execute on function bot_link(text, bigint), bot_as(uuid), bot_delete_entry(uuid, uuid),
  bot_save_entry(uuid, uuid, text, text, text, bigint, uuid, text, text, date, jsonb, uuid) from public, anon, authenticated;
grant execute on function bot_link(text, bigint), bot_as(uuid), bot_delete_entry(uuid, uuid),
  bot_save_entry(uuid, uuid, text, text, text, bigint, uuid, text, text, date, jsonb, uuid) to service_role;
  bot_save_entry(uuid, uuid, text, text, text, bigint, uuid, text, text, date, jsonb, uuid) to service_role;

-- New Supabase projects do not auto-grant API roles on new tables. The bot (service role) needs these.
grant usage on schema public to service_role;
grant select, insert, update, delete on telegram_links, telegram_codes, telegram_pending to service_role;
grant select on members, entries, splits, trips, profiles to service_role;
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
-- v6: bot can edit a saved entry (reply "actually 1400"), and /budget.
-- Run once in Supabase -> SQL Editor. Safe to re-run.
create or replace function bot_edit_entry(
  p_user uuid, p_trip uuid, p_id uuid, p_kind text, p_title text, p_category text, p_amount bigint,
  p_paid_by uuid, p_method text, p_note text, p_date date, p_splits jsonb
) returns uuid language plpgsql security definer set search_path = public as $$
begin
  perform bot_as(p_user);
  return save_entry(p_trip, p_kind, p_title, p_category, p_amount, p_paid_by, p_method, p_note, p_date, p_splits, p_id, null);
end $$;
revoke execute on function bot_edit_entry(uuid, uuid, uuid, text, text, text, bigint, uuid, text, text, date, jsonb) from public, anon, authenticated;
grant execute on function bot_edit_entry(uuid, uuid, uuid, text, text, text, bigint, uuid, text, text, date, jsonb) to service_role;

create table if not exists trip_budget (trip_id uuid primary key references trips(id) on delete cascade, amount bigint not null check (amount > 0));
alter table trip_budget enable row level security;
grant select, insert, update, delete on trip_budget to service_role;
-- v7: nicknames ("paaji" = Satkar). Anyone in the trip can add them; the parser and the bot understand them.
-- Run once in Supabase -> SQL Editor. Safe to re-run.
alter table members add column if not exists nicknames text not null default '';

create or replace function set_member_nicknames(p_member uuid, p_nicks text) returns void
language plpgsql security definer set search_path = public as $$
declare m members;
begin
  select * into m from members where id = p_member;
  if m.id is null or not is_member(m.trip_id) then raise exception 'You are not in this trip'; end if;
  update members set nicknames = left(coalesce(p_nicks, ''), 200) where id = p_member;
end $$;
revoke execute on function set_member_nicknames(uuid, text) from public, anon;
grant execute on function set_member_nicknames(uuid, text) to authenticated;

create or replace function bot_set_nicknames(p_user uuid, p_member uuid, p_nicks text) returns void
language plpgsql security definer set search_path = public as $$
begin
  perform bot_as(p_user);
  perform set_member_nicknames(p_member, p_nicks);
end $$;
revoke execute on function bot_set_nicknames(uuid, uuid, text) from public, anon, authenticated;
grant execute on function bot_set_nicknames(uuid, uuid, text) to service_role;
-- v8: keep the bot's Edge Function warm so the first tap after a quiet spell is not slow.
-- Pings every 3 minutes (about 14,000 calls a month; the free tier allows 500,000).
select cron.unschedule(jobid) from cron.job where jobname = 'sj-warm';
select cron.schedule('sj-warm', '*/3 * * * *', $c$ select net.http_post(
  url := (select value from app_config where key = 'bot_url'),
  headers := jsonb_build_object('Content-Type', 'application/json', 'x-telegram-bot-api-secret-token', (select value from app_config where key = 'bot_secret')),
  body := '{"ping":true}'::jsonb) $c$);
