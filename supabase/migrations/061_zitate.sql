-- Migration 061: Gemeinsame Zitate-Sammlung (beide sehen alle Zitate, Ändern und Löschen nur die eintragende Person)
-- Im Supabase SQL Editor ausführen (New query -> einfügen -> Run).

create table if not exists public.quotes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  book_id text,
  title text not null,
  author text,
  page integer,
  body text not null check (char_length(body) between 1 and 2000),
  tags text[] not null default '{}',
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists quotes_created on public.quotes (created_at desc);
alter table public.quotes enable row level security;

drop policy if exists "quotes_select" on public.quotes;
create policy "quotes_select" on public.quotes for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));

drop policy if exists "quotes_insert" on public.quotes;
create policy "quotes_insert" on public.quotes for insert to authenticated
  with check (user_id = auth.uid());

drop policy if exists "quotes_update" on public.quotes;
create policy "quotes_update" on public.quotes for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "quotes_delete" on public.quotes;
create policy "quotes_delete" on public.quotes for delete to authenticated
  using (user_id = auth.uid());
