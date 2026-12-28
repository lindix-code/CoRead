-- Migration 057: Lese-Tracker (Lesetage mit Seiten, nur für das eigene Konto sichtbar)
-- Im Supabase SQL Editor ausführen (New query -> einfügen -> Run).

create table if not exists public.reading_days (
  user_id uuid not null references public.profiles (id) on delete cascade,
  day date not null,
  pages integer not null default 0 check (pages >= 0),
  updated_at timestamptz not null default now(),
  primary key (user_id, day)
);

alter table public.reading_days enable row level security;

drop policy if exists "reading_days_select" on public.reading_days;
create policy "reading_days_select" on public.reading_days for select to authenticated
  using (user_id = auth.uid());

drop policy if exists "reading_days_insert" on public.reading_days;
create policy "reading_days_insert" on public.reading_days for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists "reading_days_update" on public.reading_days;
create policy "reading_days_update" on public.reading_days for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "reading_days_delete" on public.reading_days;
create policy "reading_days_delete" on public.reading_days for delete to authenticated
  using (user_id = auth.uid());
