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
