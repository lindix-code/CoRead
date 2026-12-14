-- Theas Bücherregal: eigenes Kennzeichen statt Genre "Kinderbuch"
alter table public.library_entries add column if not exists thea boolean not null default false;

-- Bisherige Kinderbücher (Genre beginnt mit "Kinder") übernehmen, Genre entfernen, Lesestatus zurücksetzen
update public.library_entries
set thea = true,
    genres = array(select g from unnest(genres) g where g !~* '^kinder'),
    status = null,
    owned = false,
    started_at = null,
    finished_at = null,
    progress_page = null
where exists (select 1 from unnest(genres) g where g ~* '^kinder');
