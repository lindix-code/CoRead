-- E-Book-Markierung (wie Hörbuch) und "Ausgeliehen am" fürs Profil
alter table public.library_entries
  add column if not exists ebook boolean not null default false;

alter table public.profile_books
  add column if not exists borrowed_at date;
