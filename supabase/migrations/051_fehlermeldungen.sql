-- Migration 051: Fehler markieren und der Freundin melden
-- Im Supabase SQL Editor ausführen (New query -> einfügen -> Run).

-- 1) Eigene Markierung am Bibliothekseintrag ("Zu korrigieren")
alter table public.library_entries add column if not exists flag_kind text;
alter table public.library_entries add column if not exists flag_note text;
alter table public.library_entries add column if not exists flagged_at timestamptz;

-- 2) Meldungen an die Freundin
create table if not exists public.book_reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  reporter uuid not null references public.profiles (id) on delete cascade,
  recipient uuid not null references public.profiles (id) on delete cascade,
  book_id text not null,
  title text not null,
  authors text,
  isbn text,
  kind text not null default 'other',
  note text not null check (length(btrim(note)) > 0 and length(note) <= 500),
  status text not null default 'open' check (status in ('open', 'done')),
  resolved_at timestamptz
);

alter table public.book_reports enable row level security;

drop policy if exists "book_reports_select" on public.book_reports;
create policy "book_reports_select" on public.book_reports for select to authenticated
  using (reporter = auth.uid() or recipient = auth.uid());

-- Zurückziehen: nur die eigene, noch offene Meldung
drop policy if exists "book_reports_delete" on public.book_reports;
create policy "book_reports_delete" on public.book_reports for delete to authenticated
  using (reporter = auth.uid() and status = 'open');

-- Melden (legt auch ein Glöckchen für die Freundin an)
create or replace function public.report_book(p_book_id text, p_title text, p_authors text, p_isbn text, p_kind text, p_note text)
returns void
language plpgsql
security definer
set search_path = public as $fn$
declare
  me uuid := auth.uid();
  other uuid;
  my_name text;
begin
  if me is null then raise exception 'nicht angemeldet'; end if;
  select case when user_a = me then user_b else user_a end into other
    from public.friendships where user_a = me or user_b = me limit 1;
  if other is null then raise exception 'keine Freundin verbunden'; end if;
  select display_name into my_name from public.profiles where id = me;
  insert into public.book_reports (reporter, recipient, book_id, title, authors, isbn, kind, note)
    values (me, other, p_book_id, left(p_title, 300), left(p_authors, 300), p_isbn, coalesce(nullif(p_kind, ''), 'other'), btrim(p_note));
  insert into public.app_news (text, for_user)
    values (left('Fehlermeldung von ' || coalesce(my_name, 'deiner Freundin') || ': ' || p_title || '. Siehe Einstellungen, Fehler und Meldungen.', 300), other);
end $fn$;

revoke execute on function public.report_book(text, text, text, text, text, text) from public, anon;
grant execute on function public.report_book(text, text, text, text, text, text) to authenticated;

-- Erledigt (schickt automatisch ein Glöckchen an die meldende Person)
create or replace function public.resolve_book_report(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public as $fn$
declare
  r public.book_reports;
begin
  select * into r from public.book_reports where id = p_id and recipient = auth.uid() and status = 'open';
  if not found then return; end if;
  update public.book_reports set status = 'done', resolved_at = now() where id = p_id;
  insert into public.app_news (text, for_user)
    values (left('Erledigt: ' || r.title || ' wurde korrigiert.', 300), r.reporter);
end $fn$;

revoke execute on function public.resolve_book_report(uuid) from public, anon;
grant execute on function public.resolve_book_report(uuid) to authenticated;
