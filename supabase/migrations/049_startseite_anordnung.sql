-- Anordnung und Sichtbarkeit der Startseiten-Blöcke je Konto
alter table public.profiles add column if not exists home_layout jsonb;
