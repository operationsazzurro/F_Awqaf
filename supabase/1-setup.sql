-- ============================================================
-- Fujairah Awqaf: cleaning schedule. Run once in Supabase > SQL Editor.
-- Safe to run again. It only adds things that start with fuj_ .
-- The mosque list (public.mosques) is reused and not changed.
-- Tables starting uaq_ are never touched.
-- ============================================================

create table if not exists public.fuj_profiles (
  id         uuid primary key references auth.users(id) on delete cascade,
  email      text not null unique,
  full_name  text,
  role       text not null check (role in ('admin','manager','supervisor')),
  zones      text[] not null default '{}',   -- used for supervisors only
  created_at timestamptz not null default now()
);

create table if not exists public.fuj_schedule (
  id              bigint generated always as identity primary key,
  mosque_id       bigint not null references public.mosques(id) on delete cascade,
  work_date       date not null,
  task            text not null default 'Cleaning' check (length(task) between 1 and 80),
  status          text check (status in ('done','not_done')),   -- empty = not updated yet
  note            text check (length(note) <= 500),
  updated_by      uuid references auth.users(id) on delete set null,
  updated_by_name text,
  updated_at      timestamptz,
  unique (mosque_id, work_date, task)
);
create index if not exists fuj_schedule_date_idx on public.fuj_schedule (work_date);

-- ---------- who is signed in ----------
create or replace function public.fuj_role() returns text
language sql stable security definer set search_path = '' as
$$ select role from public.fuj_profiles where id = auth.uid() $$;

create or replace function public.fuj_zones() returns text[]
language sql stable security definer set search_path = '' as
$$ select case when role = 'supervisor' then zones else '{}'::text[] end from public.fuj_profiles where id = auth.uid() $$;

-- ---------- access rules: reading only; every change goes through the functions below ----------
alter table public.fuj_profiles enable row level security;
alter table public.fuj_schedule enable row level security;
revoke all on public.fuj_profiles, public.fuj_schedule from anon, authenticated;
grant select on public.fuj_profiles, public.fuj_schedule to authenticated;

drop policy if exists fuj_profiles_read on public.fuj_profiles;
create policy fuj_profiles_read on public.fuj_profiles for select to authenticated
  using (id = (select auth.uid()) or (select public.fuj_role()) = 'admin');

-- admins and managers see every zone, supervisors only their own
drop policy if exists fuj_schedule_read on public.fuj_schedule;
create policy fuj_schedule_read on public.fuj_schedule for select to authenticated using (
  (select public.fuj_role()) in ('admin','manager')
  or mosque_id in (select m.id from public.mosques m where m.zone = any ((select public.fuj_zones())::text[]))
);

-- the mosque list is public, as in the earlier app
drop policy if exists fuj_mosques_read on public.mosques;
create policy fuj_mosques_read on public.mosques for select to anon, authenticated using (true);
grant select on public.mosques to anon, authenticated;

-- ---------- done / not done / undo: admins and managers in every zone, supervisors in their own ----------
create or replace function public.fuj_set_status(p_id bigint, p_status text, p_note text default null)
returns public.fuj_schedule language plpgsql security definer set search_path = '' as $$
declare me public.fuj_profiles; r public.fuj_schedule; z text;
begin
  select * into me from public.fuj_profiles where id = auth.uid();
  if me.role is null or me.role not in ('admin','manager','supervisor') then raise exception 'Your account cannot update the schedule.'; end if;
  if p_status is not null and p_status not in ('done','not_done') then raise exception 'Choose done or not done.'; end if;
  select * into r from public.fuj_schedule where id = p_id for update;
  if r.id is null then raise exception 'That schedule entry no longer exists. Reload the page.'; end if;
  select zone into z from public.mosques where id = r.mosque_id;
  if me.role = 'supervisor' and not coalesce(z = any (me.zones), false) then raise exception 'That mosque is not in your zone.'; end if;
  if p_status is not null and r.work_date > (now() at time zone 'Asia/Dubai')::date then
    raise exception 'This cleaning is scheduled for a later date. Update it on the day.'; end if;
  update public.fuj_schedule set
    status = p_status,
    note = case when p_status is null then null else nullif(btrim(p_note), '') end,
    updated_by = me.id, updated_by_name = coalesce(me.full_name, me.email), updated_at = now()
  where id = p_id returning * into r;
  return r;
end $$;

-- ---------- admin: load a month's schedule ----------
-- Only the zones in the upload are replaced. Entries a supervisor has already updated are always kept.
drop function if exists public.fuj_import_schedule(date, jsonb);
create or replace function public.fuj_import_schedule(p_month date, p_rows jsonb, p_zones text[])
returns jsonb language plpgsql security definer set search_path = '' as $$
declare d1 date := date_trunc('month', p_month)::date; d2 date := (date_trunc('month', p_month) + interval '1 month')::date;
  n int; added int; removed int; kept int;
begin
  if public.fuj_role() is distinct from 'admin' then raise exception 'Only an admin can upload a schedule.'; end if;
  if p_month is null or jsonb_typeof(p_rows) is distinct from 'array' then raise exception 'The schedule is empty.'; end if;
  n := jsonb_array_length(p_rows);
  if n = 0 or n > 50000 then raise exception 'The schedule must have 1 to 50,000 entries.'; end if;
  if coalesce(cardinality(p_zones), 0) = 0 then raise exception 'The schedule has no zone.'; end if;
  if exists (select 1 from jsonb_to_recordset(p_rows) as x(mosque_id bigint, work_date date, task text)
             where x.work_date is null or x.work_date < d1 or x.work_date >= d2) then
    raise exception 'Some dates are outside the chosen month.'; end if;
  perform pg_advisory_xact_lock(hashtext('fuj_import_schedule'));

  delete from public.fuj_schedule s where s.work_date >= d1 and s.work_date < d2 and s.status is null
    and s.mosque_id in (select m.id from public.mosques m where m.zone = any (p_zones))
    and not exists (select 1 from jsonb_to_recordset(p_rows) as x(mosque_id bigint, work_date date, task text)
                    where x.mosque_id = s.mosque_id and x.work_date = s.work_date and x.task = s.task);
  get diagnostics removed = row_count;

  select count(*) into kept from public.fuj_schedule s where s.work_date >= d1 and s.work_date < d2 and s.status is not null
    and s.mosque_id in (select m.id from public.mosques m where m.zone = any (p_zones))
    and not exists (select 1 from jsonb_to_recordset(p_rows) as x(mosque_id bigint, work_date date, task text)
                    where x.mosque_id = s.mosque_id and x.work_date = s.work_date and x.task = s.task);

  insert into public.fuj_schedule (mosque_id, work_date, task)
    select distinct x.mosque_id, x.work_date, x.task from jsonb_to_recordset(p_rows) as x(mosque_id bigint, work_date date, task text)
    on conflict (mosque_id, work_date, task) do nothing;
  get diagnostics added = row_count;
  return jsonb_build_object('added', added, 'removed', removed, 'kept', kept);
end $$;

-- ---------- admin: accounts ----------
create or replace function public.fuj_save_account(p_email text, p_name text, p_role text, p_zones text[])
returns public.fuj_profiles language plpgsql security definer set search_path = '' as $$
declare u uuid; e text := lower(btrim(p_email)); r public.fuj_profiles;
begin
  if public.fuj_role() is distinct from 'admin' then raise exception 'Only an admin can manage accounts.'; end if;
  if p_role is null or p_role not in ('admin','manager','supervisor') then raise exception 'Choose a role.'; end if;
  if p_role = 'supervisor' and coalesce(cardinality(p_zones), 0) = 0 then raise exception 'Choose at least one zone for a supervisor.'; end if;
  -- sign-ins that belong to the UAQ app are never used here
  select id into u from auth.users where lower(email) = e and email not like '%@uaq-awqaf.invalid';
  if u is null then raise exception 'No sign-in exists for %. Create it first in Supabase > Authentication > Users.', e; end if;
  if u = auth.uid() and p_role <> 'admin' then raise exception 'You cannot remove your own admin role.'; end if;
  insert into public.fuj_profiles (id, email, full_name, role, zones)
    values (u, e, nullif(btrim(p_name), ''), p_role, case when p_role = 'supervisor' then p_zones else '{}' end)
    on conflict (id) do update set email = excluded.email, full_name = excluded.full_name, role = excluded.role, zones = excluded.zones
    returning * into r;
  return r;
end $$;

create or replace function public.fuj_remove_account(p_id uuid)
returns void language plpgsql security definer set search_path = '' as $$
begin
  if public.fuj_role() is distinct from 'admin' then raise exception 'Only an admin can manage accounts.'; end if;
  if p_id = auth.uid() then raise exception 'You cannot remove your own account.'; end if;
  delete from public.fuj_profiles where id = p_id;
end $$;

revoke all on function public.fuj_role(), public.fuj_zones(), public.fuj_set_status(bigint,text,text),
  public.fuj_import_schedule(date,jsonb,text[]), public.fuj_save_account(text,text,text,text[]), public.fuj_remove_account(uuid) from public, anon;
grant execute on function public.fuj_role(), public.fuj_zones(), public.fuj_set_status(bigint,text,text),
  public.fuj_import_schedule(date,jsonb,text[]), public.fuj_save_account(text,text,text,text[]), public.fuj_remove_account(uuid) to authenticated;

-- ---------- the admin of the earlier inspection app becomes the first admin ----------
insert into public.fuj_profiles (id, email, full_name, role)
  select u.id, lower(u.email), 'Administrator', 'admin' from public.admins a join auth.users u on u.id = a.user_id
  on conflict do nothing;

notify pgrst, 'reload schema';

-- Result: should list your admin email
select email, role from public.fuj_profiles order by role, email;
