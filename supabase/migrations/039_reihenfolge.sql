-- Reihenfolge der Reihen (von Hand sortiert), pro Konto
alter table public.profiles add column if not exists series_order jsonb;
