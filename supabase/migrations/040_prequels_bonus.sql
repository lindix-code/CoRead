-- Anzahl Prequels und Bonusausgaben einer Reihe (für die Platzhalter)
alter table public.library_entries add column if not exists series_prequels smallint;
alter table public.library_entries add column if not exists series_bonus smallint;
