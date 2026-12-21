-- Einmalig: Spoiler-Haken bei allen Meinungen von Lindi zurücksetzen
update public.library_entries
set opinion_spoiler = false
where user_id = (select id from public.profiles where display_name = 'Lindi' limit 1);
