-- Spoiler-Hinweis ist standardmäßig aus (muss manuell angehakt werden)
alter table public.library_entries alter column opinion_spoiler set default false;
