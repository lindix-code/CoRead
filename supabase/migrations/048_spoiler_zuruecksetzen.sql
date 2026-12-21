-- Einmalig: Spoiler-Haken bei allen Meinungen (Lindi und Zaza) zurücksetzen
update public.library_entries
set opinion_spoiler = false;
