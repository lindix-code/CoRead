-- Eigene Beschreibung und Band eines Buchs (für beide sichtbar, leer = Standard)
alter table public.library_entries add column if not exists custom_description text;
alter table public.library_entries add column if not exists volume text;
