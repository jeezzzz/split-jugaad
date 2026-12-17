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
