-- Migration 056: Wann und von wem ein Buddy Read gestartet wurde (für das Glöckchen).
-- Im Supabase SQL Editor ausführen (New query -> einfügen -> Run).

alter table public.buddy_reads add column if not exists started_at timestamptz;
alter table public.buddy_reads add column if not exists started_by uuid references public.profiles (id) on delete set null;

create or replace function public.set_buddy_started() returns trigger
language plpgsql as $$
begin
  if new.status = 'active' and (tg_op = 'INSERT' or old.status is distinct from 'active') then
    new.started_at := now();
    new.started_by := auth.uid();
  end if;
  return new;
end $$;

drop trigger if exists buddy_reads_started on public.buddy_reads;
create trigger buddy_reads_started
  before insert or update of status on public.buddy_reads
  for each row execute function public.set_buddy_started();
