-- Neuer Lesestatus "dropped" (abgebrochen)
alter table public.library_entries drop constraint if exists library_entries_status_check;
alter table public.library_entries add constraint library_entries_status_check check (status in ('want', 'reading', 'read', 'dropped'));
