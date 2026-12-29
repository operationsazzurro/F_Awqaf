-- ============================================================
-- Mosques that are in the January 2027 schedule but were missing from the mosque list.
-- Safe to run again: a mosque that is already there is not added twice.
-- They have no map location yet.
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

-- Result: should be 377 mosques
select count(*) as mosques from public.mosques;
