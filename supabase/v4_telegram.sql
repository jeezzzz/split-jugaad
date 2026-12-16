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

-- New Supabase projects do not auto-grant API roles on new tables. The bot (service role) needs these.
grant usage on schema public to service_role;
grant select, insert, update, delete on telegram_links, telegram_codes, telegram_pending to service_role;
grant select on members, entries, splits, trips, profiles to service_role;

-- keep-alive ping (called by .github/workflows/keepalive.yml)
create or replace function ping() returns text language sql stable security invoker set search_path = public as $$ select 'ok'::text || (select count(*) from pg_catalog.pg_namespace)::text $$;
grant execute on function ping() to anon, authenticated;
