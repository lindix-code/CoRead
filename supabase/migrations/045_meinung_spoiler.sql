-- Spoiler-Hinweis zur Meinung ist optional (Standard: mit Hinweis)
alter table public.library_entries add column if not exists opinion_spoiler boolean not null default true;
