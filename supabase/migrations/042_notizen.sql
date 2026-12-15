-- Kurznotiz für die Freundin (ein Satz, sichtbar wie der übrige Bibliothekseintrag)
alter table public.library_entries add column if not exists short_note text;

-- Persönliche Notizen: nur für die Besitzerin sichtbar, auch die Freundin sieht sie nicht
create table if not exists public.book_notes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references auth.users(id) on delete cascade,
  book_id text not null references public.books(id) on delete cascade,
  page integer,
  body text not null check (char_length(body) between 1 and 5000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists book_notes_user_book on public.book_notes (user_id, book_id);
alter table public.book_notes enable row level security;
drop policy if exists "notes_select" on public.book_notes;
drop policy if exists "notes_insert" on public.book_notes;
drop policy if exists "notes_update" on public.book_notes;
drop policy if exists "notes_delete" on public.book_notes;
create policy "notes_select" on public.book_notes for select to authenticated using (user_id = auth.uid());
create policy "notes_insert" on public.book_notes for insert to authenticated with check (user_id = auth.uid());
create policy "notes_update" on public.book_notes for update to authenticated using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "notes_delete" on public.book_notes for delete to authenticated using (user_id = auth.uid());
