-- Ausgabe wechseln: pro Bibliothekseintrag eine andere Ausgabe (Verlag, Jahr, Seiten, ISBN, Cover, Sprache) hinterlegen.
-- Das Buch im gemeinsamen Katalog bleibt unverändert; Status, Notizen, Reihen usw. bleiben erhalten.
alter table public.library_entries add column if not exists edition jsonb;
