-- Migration 058: Lese-Tracker auch für die Freundin sichtbar
-- Im Supabase SQL Editor ausführen (New query -> einfügen -> Run).
-- Ansehen darf man den eigenen Tracker und den der verbundenen Freundin, ändern nur den eigenen.

drop policy if exists "reading_days_select" on public.reading_days;
create policy "reading_days_select" on public.reading_days for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
