-- Migration 060: Countdown bis zum Erscheinen eines Buchs (ein Countdown pro Konto, für die Freundin sichtbar)
-- Im Supabase SQL Editor ausführen (New query -> einfügen -> Run).

create table if not exists public.release_countdown (
  user_id uuid primary key references public.profiles (id) on delete cascade,
  title text not null,
  author text,
  release_date date not null,
  cover text,
  updated_at timestamptz not null default now()
);

alter table public.release_countdown enable row level security;

drop policy if exists "release_countdown_select" on public.release_countdown;
create policy "release_countdown_select" on public.release_countdown for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));

drop policy if exists "release_countdown_insert" on public.release_countdown;
create policy "release_countdown_insert" on public.release_countdown for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists "release_countdown_update" on public.release_countdown;
create policy "release_countdown_update" on public.release_countdown for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "release_countdown_delete" on public.release_countdown;
create policy "release_countdown_delete" on public.release_countdown for delete to authenticated
  using (user_id = auth.uid());
