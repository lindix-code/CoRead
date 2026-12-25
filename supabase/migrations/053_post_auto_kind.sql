-- Art des automatischen Beitrags: leer = "Abgeschlossen", 'gift' = Weihnachtsgeschenk
alter table public.posts add column if not exists auto_kind text;
