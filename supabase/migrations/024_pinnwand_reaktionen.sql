-- Migration 024: Emoji-Reaktionen unter Pinnwand-Beiträgen
-- Im Supabase SQL Editor ausführen (New query -> einfügen -> Run).

create table if not exists public.post_reactions (
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  emoji text not null check (length(emoji) between 1 and 16),
  created_at timestamptz not null default now(),
  primary key (post_id, user_id, emoji)
);

create index if not exists post_reactions_post_idx on public.post_reactions (post_id);

alter table public.post_reactions enable row level security;

-- Lesen und Reagieren darf, wer den Beitrag sehen darf (eigene Beiträge und die der verbundenen Freundin).
-- Löschen: nur die eigene Reaktion.
create policy "post_reactions_select" on public.post_reactions for select to authenticated
  using (exists (select 1 from public.posts p where p.id = post_id));
create policy "post_reactions_insert" on public.post_reactions for insert to authenticated
  with check (user_id = auth.uid() and exists (select 1 from public.posts p where p.id = post_id));
create policy "post_reactions_delete" on public.post_reactions for delete to authenticated
  using (user_id = auth.uid());
