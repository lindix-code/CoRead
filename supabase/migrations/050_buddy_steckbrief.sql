-- Lieblingscharakter und Lieblingszitat je Bibliothekseintrag (für den Steckbrief der gemeinsam gelesenen Bücher)
alter table public.library_entries add column if not exists fav_character text;
alter table public.library_entries add column if not exists fav_quote text;
