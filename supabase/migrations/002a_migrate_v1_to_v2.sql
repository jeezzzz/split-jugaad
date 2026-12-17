-- One-time upgrade of the first (v1) database. Keeps trips and who is in them.
-- Refuses to run if any v1 expenses exist (they would be lost).
do $$ begin
  if exists (select 1 from information_schema.columns where table_name = 'members' and column_name = 'name') then
    raise exception 'Already on v2, nothing to do';
  end if;
  if exists (select 1 from entries) then raise exception 'v1 expenses exist; not migrating automatically'; end if;
end $$;
create temp table _old_members as
  select m.trip_id, m.user_id, coalesce(p.name, 'Me') as name from members m left join profiles p on p.id = m.user_id;
drop function if exists create_trip(text);
drop function if exists join_trip(text);
drop function if exists save_entry(uuid,uuid,text,text,bigint,uuid,text,text,date,jsonb);
drop table splits;
drop table entries;
drop table members;
