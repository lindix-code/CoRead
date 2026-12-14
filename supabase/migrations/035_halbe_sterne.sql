-- Halbe Sterne: Bewertung als Zahl mit einer Nachkommastelle (0,5 bis 5)
do $$
declare t text; c text;
begin
  foreach t in array array['library_entries', 'posts'] loop
    for c in
      select conname from pg_constraint
      where conrelid = ('public.' || t)::regclass and contype = 'c' and pg_get_constraintdef(oid) ilike '%rating%'
    loop
      execute format('alter table public.%I drop constraint %I', t, c);
    end loop;
    execute format('alter table public.%I alter column rating type numeric(2,1)', t);
    execute format('alter table public.%I add constraint %I check (rating >= 0.5 and rating <= 5 and rating * 2 = floor(rating * 2))', t, t || '_rating_halves');
  end loop;
end $$;
