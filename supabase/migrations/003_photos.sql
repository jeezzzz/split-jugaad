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
