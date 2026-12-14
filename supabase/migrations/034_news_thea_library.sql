-- Glöckchen nur für Zaza: Thea's Library
insert into public.app_news (text, for_user, created_at)
select 'Neu: Thea''s Library! Der fünfte Reiter mit dem Mond ist für Kinderbücher zum Vorlesen. Im Buch setzt du den Haken ‚Theas Bücherregal hinzufügen‘.', p.id, now()
from public.profiles p
where p.display_name ilike '%zaza%'
  and not exists (select 1 from public.app_news where text like 'Neu: Thea''s Library!%');
