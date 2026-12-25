-- Geschenk-Beitrag mit mehreren Büchern: Liste der Buch-IDs
alter table public.posts add column if not exists auto_books text[];
