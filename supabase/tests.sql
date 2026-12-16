-- Database tests. Run in Supabase SQL Editor. Everything runs inside one DO block that
-- ends by raising 'ALL TESTS PASSED', which rolls back every change (fake users included).
-- Any other error message = a failing test.
create or replace function pg_temp.su(u uuid) returns void language plpgsql as $$
begin
  perform set_config('role', 'postgres', true);
  perform set_config('request.jwt.claims', json_build_object('sub', u, 'role', 'authenticated')::text, true);
  perform set_config('role', 'authenticated', true);
end $$;
create or replace function pg_temp.admin() returns void language plpgsql as $$
begin perform set_config('role', 'postgres', true); end $$;
-- net balance of a member (paise): + gets money back, - owes
create or replace function pg_temp.net(m uuid) returns bigint language sql as $$
  select coalesce((select sum(case when kind = 'refund' then -amount else amount end) from entries where paid_by = m and deleted_at is null), 0)
       - coalesce((select sum(case when e.kind = 'refund' then -s.share else s.share end) from splits s join entries e on e.id = s.entry_id
                   where s.member_id = m and e.deleted_at is null), 0) $$;
create or replace function pg_temp.expect_error(q text, pat text) returns void language plpgsql as $$
begin
  begin execute q; exception when others then
    if sqlerrm ilike '%' || pat || '%' then return; end if;
    raise exception 'Expected error "%" but got "%" for: %', pat, sqlerrm, q;
  end;
  raise exception 'Expected error "%" but query succeeded: %', pat, q;
end $$;

do $$
declare
  u1 uuid := gen_random_uuid(); u2 uuid := gen_random_uuid(); u3 uuid := gen_random_uuid();
  tid uuid; tid3 uuid; code text; m1 uuid; m2 uuid; m3 uuid; m4 uuid; m5 uuid; mx uuid;
  e1 uuid; e2 uuid; e3 uuid; e4 uuid; nid uuid := gen_random_uuid(); n bigint; pv jsonb; pw text;
begin
  insert into auth.users(id, instance_id, aud, role, email, raw_user_meta_data)
  values (u1, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 't1@test.local', '{"name":"Ajeesh"}'),
         (u2, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 't2@test.local', '{"name":"Rahul R"}'),
         (u3, '00000000-0000-0000-0000-000000000000', 'authenticated', 'authenticated', 't3@test.local', '{}');
  if (select name from profiles where id = u3) <> 't3' then raise exception 'profile trigger fallback name'; end if;

  -- creator makes trip and adds people who have not signed up
  perform pg_temp.su(u1);
  tid := create_trip('Test trip', 'Ajeesh');
  select id into m1 from members where trip_id = tid and user_id = u1;
  m2 := add_member(tid, 'Rahul'); m3 := add_member(tid, 'Priya'); m4 := add_member(tid, 'Dev');
  perform pg_temp.expect_error(format('select add_member(%L, %L)', tid, ' rahul '), 'already in this trip');
  select t.code into code from trips t where id = tid;

  -- outsider sees nothing and cannot write
  perform pg_temp.su(u3);
  if (select count(*) from trips) <> 0 or (select count(*) from members) <> 0 then raise exception 'RLS leak to outsider'; end if;
  perform pg_temp.expect_error(format('select add_member(%L, %L)', tid, 'X'), 'not in this trip');
  perform pg_temp.expect_error(format('insert into trips(name) values (%L)', 'hack'), 'permission denied');
  perform pg_temp.expect_error(format('update members set user_id = %L where id = %L', u3, m2), 'permission denied');
  perform pg_temp.expect_error(format('delete from entries where trip_id = %L', tid), 'permission denied');
  tid3 := create_trip('Other trip', null);
  select id into mx from members where trip_id = tid3;
  if (select name from members where id = mx) <> 't3' then raise exception 'default member name'; end if;

  -- u2 joins by claiming "Rahul"
  perform pg_temp.su(u2);
  pv := trip_preview(lower(code));
  if jsonb_array_length(pv->'members') <> 4 or (pv->>'already_member')::boolean then raise exception 'preview wrong: %', pv; end if;
  perform pg_temp.expect_error(format('select trip_preview(%L)', 'ZZZZZZ'), 'No trip');
  if join_trip(code, m2) <> tid then raise exception 'join returned wrong trip'; end if;
  if (select user_id from members where id = m2) <> u2 then raise exception 'claim failed'; end if;
  perform join_trip(code, m3); -- already a member: no-op
  if (select user_id from members where id = m3) is not null then raise exception 'double claim'; end if;
  if (select count(*) from members) <> 4 then raise exception 'member sees members'; end if;

  -- u3 cannot claim an already claimed person
  perform pg_temp.su(u3);
  perform pg_temp.expect_error(format('select join_trip(%L, %L)', code, m2), 'already joined');
  perform pg_temp.expect_error(format('select join_trip(%L, null, %L)', code, 'PRIYA'), 'already in this trip');

  -- expenses (paise)
  perform pg_temp.su(u1);
  e1 := save_entry(tid, 'expense', 'Hotel', 'stay', 300000, m1, 'upi', null, current_date,
    jsonb_build_array(jsonb_build_object('member_id', m1, 'share', 75000), jsonb_build_object('member_id', m2, 'share', 75000),
                      jsonb_build_object('member_id', m3, 'share', 75000), jsonb_build_object('member_id', m4, 'share', 75000)));
  e2 := save_entry(tid, 'expense', 'Dinner', 'food', 100000, m2, 'cash', 'note', current_date,
    jsonb_build_array(jsonb_build_object('member_id', m1, 'share', 20000), jsonb_build_object('member_id', m3, 'share', 80000),
                      jsonb_build_object('member_id', m4, 'share', 0)));
  if (select count(*) from splits where entry_id = e2) <> 2 then raise exception 'zero share row kept'; end if;
  e3 := save_entry(tid, 'refund', 'Train cancelled', 'travel', 40000, m1, 'upi', null, current_date,
    jsonb_build_array(jsonb_build_object('member_id', m1, 'share', 20000), jsonb_build_object('member_id', m2, 'share', 20000)));
  e4 := save_entry(tid, 'settlement', 'Payment', 'other', 50000, m3, 'cash', null, current_date,
    jsonb_build_array(jsonb_build_object('member_id', m1, 'share', 50000)));
  if pg_temp.net(m1) <> 135000 or pg_temp.net(m2) <> 45000 or pg_temp.net(m3) <> -105000 or pg_temp.net(m4) <> -75000 then
    raise exception 'nets wrong: % % % %', pg_temp.net(m1), pg_temp.net(m2), pg_temp.net(m3), pg_temp.net(m4); end if;

  -- validation
  perform pg_temp.expect_error(format('select save_entry(%L,%L,%L,%L,%s,%L,%L,null,current_date,%L)', tid, 'expense', 'x', 'food', 1000, m1, 'upi',
    jsonb_build_array(jsonb_build_object('member_id', m1, 'share', 999))), 'adds up');
  perform pg_temp.expect_error(format('select save_entry(%L,%L,%L,%L,%s,%L,%L,null,current_date,%L)', tid, 'settlement', 'x', 'other', 1000, m1, 'cash',
    jsonb_build_array(jsonb_build_object('member_id', m1, 'share', 1000))), 'one other person');
  perform pg_temp.expect_error(format('select save_entry(%L,%L,%L,%L,%s,%L,%L,null,current_date,%L)', tid, 'expense', 'x', 'food', 1000, m1, 'upi',
    jsonb_build_array(jsonb_build_object('member_id', mx, 'share', 1000))), 'not in this trip');
  perform pg_temp.expect_error(format('select save_entry(%L,%L,%L,%L,%s,%L,%L,null,current_date,%L)', tid, 'expense', 'x', 'food', 1000, mx, 'upi',
    jsonb_build_array(jsonb_build_object('member_id', m1, 'share', 1000))), 'payer');
  perform pg_temp.expect_error(format('select save_entry(%L,%L,%L,%L,%s,%L,%L,null,current_date,%L)', tid, 'expense', 'x', 'food', 1000, m1, 'upi',
    jsonb_build_array(jsonb_build_object('member_id', m1, 'share', 500), jsonb_build_object('member_id', m1, 'share', 500))), 'twice');
  perform pg_temp.expect_error(format('select save_entry(%L,%L,%L,%L,%s,%L,%L,null,current_date,%L)', tid, 'expense', 'x', 'food', 1000, m1, 'upi',
    jsonb_build_array(jsonb_build_object('member_id', m1, 'share', 1500), jsonb_build_object('member_id', m2, 'share', -500))), 'negative');
  perform pg_temp.expect_error(format('select save_entry(%L,%L,%L,%L,%s,%L,%L,null,current_date,%L)', tid, 'expense', ' ', 'food', 1000, m1, 'upi',
    jsonb_build_array(jsonb_build_object('member_id', m1, 'share', 1000))), 'description');
  perform pg_temp.expect_error(format('select save_entry(%L,%L,%L,%L,%s,%L,%L,null,current_date,%L)', tid, 'expense', 'x', 'food', 1000, m1, 'bitcoin',
    jsonb_build_array(jsonb_build_object('member_id', m1, 'share', 1000))), 'check');

  -- offline retry with the same id does not duplicate
  perform save_entry(tid, 'expense', 'Chai', 'food', 4000, m2, 'cash', null, current_date,
    jsonb_build_array(jsonb_build_object('member_id', m1, 'share', 2000), jsonb_build_object('member_id', m2, 'share', 2000)), null, nid);
  perform save_entry(tid, 'expense', 'Chai', 'food', 4000, m2, 'cash', null, current_date,
    jsonb_build_array(jsonb_build_object('member_id', m1, 'share', 2000), jsonb_build_object('member_id', m2, 'share', 2000)), null, nid);
  if (select count(*) from entries where id = nid) <> 1 then raise exception 'retry duplicated'; end if;
  perform delete_entry(nid);

  -- edit e2: 1200 now, m1 400, m3 800 (u2 edits someone else's entry; any member may)
  perform pg_temp.su(u2);
  perform save_entry(tid, 'expense', 'Dinner (fixed)', 'food', 120000, m2, 'cash', null, current_date,
    jsonb_build_array(jsonb_build_object('member_id', m1, 'share', 40000), jsonb_build_object('member_id', m3, 'share', 80000)), e2);
  if pg_temp.net(m1) <> 115000 or pg_temp.net(m2) <> 65000 then raise exception 'edit nets wrong % %', pg_temp.net(m1), pg_temp.net(m2); end if;
  if (select updated_by from entries where id = e2) <> u2 then raise exception 'updated_by'; end if;

  -- delete + restore
  perform delete_entry(e4); perform delete_entry(e4);
  if pg_temp.net(m1) <> 165000 or pg_temp.net(m3) <> -155000 then raise exception 'delete nets'; end if;
  perform pg_temp.expect_error(format('select save_entry(%L,%L,%L,%L,%s,%L,%L,null,current_date,%L,%L)', tid, 'settlement', 'x', 'other', 50000, m3, 'cash',
    jsonb_build_array(jsonb_build_object('member_id', m1, 'share', 50000)), e4), 'deleted by someone else');
  perform restore_entry(e4);
  if pg_temp.net(m1) <> 115000 or pg_temp.net(m3) <> -105000 then raise exception 'restore nets'; end if;
  if (select sum(pg_temp.net(id)) from members where trip_id = tid) <> 0 then raise exception 'nets do not sum to zero'; end if;

  -- outsider cannot delete
  perform pg_temp.su(u3);
  perform delete_entry(e1);
  perform pg_temp.su(u1);
  if (select deleted_at from entries where id = e1) is not null then raise exception 'outsider deleted'; end if;

  -- people management
  perform pg_temp.su(u2);
  perform update_member(m2, 'Rahul', 'rahul@okaxis');
  perform update_member(m4, 'Dev K', null);
  perform pg_temp.expect_error(format('select update_member(%L, %L, null)', m1, 'Hacked'), 'can edit this');
  perform pg_temp.expect_error(format('select remove_member(%L)', m4), 'part of some expenses');
  perform pg_temp.expect_error(format('select remove_member(%L)', m1), 'already joined');
  m5 := add_member(tid, 'Oops');
  perform remove_member(m5);
  perform pg_temp.su(u1);
  perform update_member(m2, 'Rahul', 'rahul@okaxis'); -- creator may edit joined people

  -- password reset by creator only
  perform pg_temp.su(u2);
  perform pg_temp.expect_error(format('select reset_member_password(%L, %L)', m1, 'secret123'), 'Only the trip creator');
  perform pg_temp.su(u1);
  perform pg_temp.expect_error(format('select reset_member_password(%L, %L)', m3, 'secret123'), 'not joined');
  perform pg_temp.expect_error(format('select reset_member_password(%L, %L)', m2, '123'), 'at least 6');
  perform reset_member_password(m2, 'secret123');
  perform pg_temp.admin();
  select encrypted_password into pw from auth.users where id = u2;
  if pw is null or pw <> extensions.crypt('secret123', pw) then raise exception 'password reset did not set password'; end if;

  -- trip rename / delete
  perform pg_temp.su(u2);
  perform rename_trip(tid, 'Renamed');
  perform pg_temp.expect_error(format('select delete_trip(%L)', tid), 'Only the trip creator');
  perform pg_temp.su(u1);
  perform delete_trip(tid);
  perform pg_temp.admin();
  if exists(select 1 from entries where trip_id = tid) or exists(select 1 from members where trip_id = tid) then raise exception 'cascade'; end if;

  raise exception 'ALL TESTS PASSED';
end $$;
