-- Neuigkeiten der App fürs Glöckchen (z. B. "Update: ..."). Wird per SQL befüllt.
-- for_user leer = für alle, sonst nur für diese Person.
create table if not exists public.app_news (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  text text not null check (length(text) <= 300),
  for_user uuid references public.profiles (id) on delete cascade
);

alter table public.app_news enable row level security;

drop policy if exists "app_news_select" on public.app_news;
create policy "app_news_select" on public.app_news for select to authenticated
  using (for_user is null or for_user = auth.uid());

-- Erste Nachricht an Zaza (greift nur, wenn ein Profil "Zaza" existiert)
insert into public.app_news (text, for_user)
select 'Update: Ab sofort sind E-Book-Eintragungen möglich. Die App dafür einmal neu laden.', p.id
from public.profiles p
where lower(trim(p.display_name)) = 'zaza'
  and not exists (select 1 from public.app_news n where n.for_user = p.id and n.text like 'Update: Ab sofort sind E-Book%');
