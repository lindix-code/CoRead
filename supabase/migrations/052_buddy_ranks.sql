-- Persönliche Rangliste für Next Read: jede Person ordnet die Vorschläge, die Punkte werden zusammengezählt
create table if not exists public.buddy_ranks (
  read_id uuid not null references public.buddy_reads (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  pos integer not null check (pos >= 1),
  updated_at timestamptz not null default now(),
  primary key (read_id, user_id)
);

alter table public.buddy_ranks enable row level security;

create policy "buddy_ranks_select" on public.buddy_ranks for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
create policy "buddy_ranks_insert" on public.buddy_ranks for insert to authenticated
  with check (user_id = auth.uid());
create policy "buddy_ranks_update" on public.buddy_ranks for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "buddy_ranks_delete" on public.buddy_ranks for delete to authenticated
  using (user_id = auth.uid());
