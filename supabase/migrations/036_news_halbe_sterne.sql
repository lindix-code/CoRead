-- Glöckchen nur für Zaza: halbe Sterne
insert into public.app_news (text, for_user, created_at)
select 'Neu: Halbe Sterne! Streiche im Buch mit dem Finger über die Sterne, dann füllen sie sich auch halb. Die App dafür einmal neu laden.', p.id, now()
from public.profiles p
where p.display_name ilike '%zaza%'
  and not exists (select 1 from public.app_news where text like 'Neu: Halbe Sterne!%');
