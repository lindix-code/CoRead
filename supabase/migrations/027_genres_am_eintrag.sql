-- Genres pro Bibliothekseintrag (z. B. aus dem CSV-Import). Später die Grundlage für Filter und Genre-Slideshow.
alter table public.library_entries
  add column if not exists genres text[] not null default '{}';
