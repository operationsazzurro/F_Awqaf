-- ============================================================
-- Mosque list corrections for January 2027. Safe to run again.
-- First: mosques in the schedule that were missing from the list (no map location yet).
-- ============================================================
insert into public.mosques (zone, name, mosque_number, location)
select v.zone, v.name, v.no, v.area from (values
  ('Zone 1', 'Fujairah Museum Mosque',                 '–',   'Fujairah Museum'),
  ('Zone 2', 'Al Mahata',                              '201', 'Masafi'),
  ('Zone 2', 'Amara Bin Hazm',                         '344', 'Wadi Al Sidr'),
  ('Zone 4', 'Othman ibn Affan',                       '330', 'Al Rifa‘'),
  ('Zone 4', 'Marhum Mohammad Sayeed Abid Al Janhani', '380', 'Al Nahdah'),
  ('Zone 4', 'Ahmad Sayeed Al Jawade',                 '376', 'Roul Dibba'),
  ('Zone 4', 'Khalfan Obaid Al Ghul Al Salami',        '388', 'Dibba')
) as v(zone, name, no, area)
where not exists (select 1 from public.mosques m where m.mosque_number = v.no);

-- Mosque 16 belongs to Zone 1
update public.mosques set zone = 'Zone 1' where mosque_number = '16' and zone = 'Zone 3';

-- Closed mosques stay in the list, shown in grey
alter table public.mosques add column if not exists closed boolean not null default false;
update public.mosques set closed = true where mosque_number in ('44', '382') and zone = 'Zone 1' and not closed;

-- Mosque 310 was listed twice. Keep Zone 1, remove the Zone 3 copy (old inspections move to the one that stays).
do $$
declare keep bigint; extra bigint;
begin
  select id into keep  from public.mosques where mosque_number = '310' and zone = 'Zone 1';
  select id into extra from public.mosques where mosque_number = '310' and zone = 'Zone 3';
  if keep is null or extra is null then return; end if;
  if exists (select 1 from public.fuj_schedule where mosque_id = extra) then
    raise exception 'Mosque 310 in Zone 3 has cleanings in the schedule, so it was not removed.'; end if;
  update public.visits set mosque_id = keep where mosque_id = extra;
  delete from public.mosques where id = extra;
end $$;

-- Result: should be 376 mosques, 2 closed
select count(*) as mosques, count(*) filter (where closed) as closed from public.mosques;
