insert into members(trip_id, user_id, name) select trip_id, user_id, name from _old_members on conflict do nothing;
drop table _old_members;
select (select count(*) from trips) as trips, (select count(*) from members) as members, 'MIGRATED OK' as status;
