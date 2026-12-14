-- Von Hand korrigierte Sprache eines Buchs (leer = automatisch erkannt): 'en', 'de' oder 'other'
alter table public.library_entries add column if not exists language text;
