-- Migration 055: Zeitpunkt, wann eine Reihe bei einem Buch angelegt wurde
-- (für das Glöckchen: "Neue Reihe hinzugefügt").
-- Im Supabase SQL Editor ausführen (New query -> einfügen -> Run).

alter table public.library_entries add column if not exists series_set_at timestamptz;

create or replace function public.set_series_set_at() returns trigger
language plpgsql as $$
begin
  if new.series is null then
    new.series_set_at := null;
  elsif tg_op = 'INSERT' then
    new.series_set_at := now();
  elsif old.series is null then
    new.series_set_at := now();
  else
    -- Umbenennen oder Wechsel zwischen Reihen ändert den Zeitpunkt nicht
    new.series_set_at := old.series_set_at;
  end if;
  return new;
end $$;

drop trigger if exists library_entries_series_set_at on public.library_entries;
create trigger library_entries_series_set_at
  before insert or update of series on public.library_entries
  for each row execute function public.set_series_set_at();
