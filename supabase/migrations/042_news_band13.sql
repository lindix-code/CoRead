-- Glöckchen nur für Zaza: Band 13
insert into public.app_news (text, for_user, created_at)
select 'Jetzt Band 13 verfügbar! Im Buch kannst du unter „Band“ jetzt bis Band 13 wählen. Die App dafür einmal neu laden.', p.id, now()
from public.profiles p
where p.display_name ilike '%zaza%'
  and not exists (select 1 from public.app_news where text like 'Jetzt Band 13 verfügbar!%');
