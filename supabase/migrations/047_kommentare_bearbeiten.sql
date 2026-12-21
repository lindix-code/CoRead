-- Eigene Kommentare (Pinnwand und Buddy Read) nachträglich bearbeiten
drop policy if exists "post_comments_update" on public.post_comments;
create policy "post_comments_update" on public.post_comments for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());

drop policy if exists "buddy_comments_update" on public.buddy_comments;
create policy "buddy_comments_update" on public.buddy_comments for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
