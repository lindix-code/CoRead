-- Migration 059: Lese-Tracker rückwirkend füllen
-- Im Supabase SQL Editor ausführen (New query -> einfügen -> Run).
-- Trägt für alle Konten den Tag "Begonnen am" und "Gelesen am" jedes Buchs als Lesetag ein.
-- Vorhandene Einträge (mit Seiten) bleiben unverändert, mehrfaches Ausführen schadet nicht.

insert into public.reading_days (user_id, day, pages)
select user_id, d, 0
from (
  select user_id, started_at as d from public.library_entries where started_at is not null
  union
  select user_id, finished_at as d from public.library_entries where finished_at is not null
) x
where d <= current_date
on conflict (user_id, day) do nothing;
