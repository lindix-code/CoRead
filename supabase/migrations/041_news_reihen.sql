-- Glöckchen für alle: Reihen
insert into public.app_news (text, for_user, created_at)
select 'Neu: Reihen! Auf der Startseite führt der Block „Reihen“ zu einer Seite mit allen Buchreihen samt Vorschau auf fehlende Bände, Prequels und Bonusausgaben. Im Buch wählst du Band und Reihe. Die Reihen der anderen siehst du im letzten Reiter. Die App dafür einmal neu laden.', null, now()
where not exists (select 1 from public.app_news where text like 'Neu: Reihen!%');
