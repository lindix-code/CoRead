-- Schalter "Thea's Library anzeigen" im Konto statt pro Gerät
alter table public.profiles add column if not exists show_thea boolean not null default true;
