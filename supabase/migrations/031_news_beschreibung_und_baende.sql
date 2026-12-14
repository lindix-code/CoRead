-- Zwei Glöckchen-Nachrichten für beide (for_user leer = für alle)
insert into public.app_news (text, for_user, created_at)
select 'Neu: Beschreibungen ändern! Tippe im Buch auf den Stift neben der Beschreibung und schreibe deine eigene. Die andere Person sieht deine Version. Die App dafür einmal neu laden.', null, now() - interval '1 minute'
where not exists (select 1 from public.app_news where text like 'Neu: Beschreibungen ändern!%');

insert into public.app_news (text, for_user, created_at)
select 'Neu: Bände! Hinterlege bei einem Buch den Band (Auswahl im Buch), er steht dann auf der Buchkarte. In den Einstellungen trägt ein Knopf die Bände automatisch ein. Die App dafür einmal neu laden.', null, now()
where not exists (select 1 from public.app_news where text like 'Neu: Bände!%');
