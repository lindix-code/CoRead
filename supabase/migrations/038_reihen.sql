-- Reihen: Name der Reihe und Anzahl Bände pro Bibliothekseintrag (Band 0 = Prequel)
alter table public.library_entries add column if not exists series text;
alter table public.library_entries add column if not exists series_total smallint;
