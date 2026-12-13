-- Zwei Glöckchen-Nachrichten für beide (for_user leer = für alle)
insert into public.app_news (text, for_user, created_at)
select 'Neu: Genres! Gib Büchern ein oder mehrere Genres, filtere danach in der Bibliothek und lass sie in den Einstellungen automatisch vorschlagen. Die App dafür einmal neu laden.', null, now() - interval '1 minute'
where not exists (select 1 from public.app_news where text like 'Neu: Genres!%');

insert into public.app_news (text, for_user, created_at)
select 'Neu: Auf der Startseite steht jetzt deine Liste „Möchte ich lesen“. Die Liste der anderen siehst du in ihrem Reiter (zwei Personen unten). Die App dafür einmal neu laden.', null, now()
where not exists (select 1 from public.app_news where text like 'Neu: Auf der Startseite steht jetzt deine Liste%');
