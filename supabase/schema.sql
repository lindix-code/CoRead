-- CoRead – Datenbank-Schema für Supabase
-- Einmalig im Supabase-Dashboard ausführen: SQL Editor -> New query -> einfügen -> Run.
-- Alle Tabellen sind durch Row Level Security (RLS) geschützt:
--   * Eigene Daten kann nur man selbst ändern.
--   * Lesen darf man eigene Daten und die der verbundenen Freundin.
--   * Niemand sonst sieht etwas.

-- ---------- Profile ----------
create table public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  display_name text not null default 'Leseratte',
  invite_code text not null unique
    default upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8)),
  created_at timestamptz not null default now(),
  feed_seen_at timestamptz not null default now(),
  favorite_authors text[] not null default '{}' check (coalesce(array_length(favorite_authors, 1), 0) <= 40),  -- Lieblingsautoren
  interests text[] not null default '{}' check (coalesce(array_length(interests, 1), 0) <= 60)               -- Interessen & Genres
);

-- Beim Registrieren automatisch ein Profil anlegen
create function public.handle_new_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $fn$
begin
  insert into public.profiles (id, display_name)
  values (
    new.id,
    coalesce(nullif(trim(new.raw_user_meta_data ->> 'display_name'), ''), 'Leseratte')
  );
  return new;
end;
$$;

create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- ---------- Freundschaft (Verbindung zwischen zwei Personen) ----------
create table public.friendships (
  user_a uuid not null references public.profiles (id) on delete cascade,
  user_b uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_a, user_b),
  check (user_a < user_b)
);

create function public.are_friends(a uuid, b uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $fn$
  select exists (
    select 1 from public.friendships
    where user_a = least(a, b) and user_b = greatest(a, b)
  );
$$;

-- Verbindung über den Einladungscode der anderen Person herstellen
create function public.connect_with_code(code text)
returns void
language plpgsql
security definer
set search_path = ''
as $fn$
declare
  other uuid;
begin
  if auth.uid() is null then
    raise exception 'Nicht angemeldet';
  end if;
  select id into other from public.profiles where invite_code = upper(trim(code));
  if other is null then
    raise exception 'Code nicht gefunden';
  end if;
  if other = auth.uid() then
    raise exception 'Das ist dein eigener Code';
  end if;
  insert into public.friendships (user_a, user_b)
  values (least(auth.uid(), other), greatest(auth.uid(), other))
  on conflict do nothing;
end;
$$;

revoke execute on function public.are_friends(uuid, uuid) from public, anon;
revoke execute on function public.connect_with_code(text) from public, anon;
grant execute on function public.are_friends(uuid, uuid) to authenticated;
grant execute on function public.connect_with_code(text) to authenticated;

-- ---------- Bücher (gemeinsamer Katalog) ----------
create table public.books (
  id text primary key,               -- Google-Books-ID
  title text not null,
  subtitle text,
  authors text[] not null default '{}',
  publisher text,
  published_date text,
  pages int,
  language text,
  categories text[] not null default '{}',
  description text,
  isbn text,
  cover text,
  created_at timestamptz not null default now()
);

-- ---------- Bibliothek + Lesestatus + Bewertung ----------
create table public.library_entries (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  book_id text not null references public.books (id),
  status text check (status in ('want', 'reading', 'read')),  -- leer = nur im Regal
  audiobook boolean not null default false,                   -- Hörbuch
  owned boolean not null default false,                       -- steht im Bücherregal
  progress_page int check (progress_page >= 0),
  progress_mode text,                                         -- 'page' | 'chapter' | 'percent'
  progress_chapter int,
  chapters_total int,
  progress_percent int,
  pages_total int,                                            -- eigene Seitenzahl, falls die Datenquelle keine hat
  rating smallint check (rating between 1 and 5),
  custom_cover text,                                          -- eigenes Cover (URL im Storage)
  custom_title text check (custom_title is null or char_length(custom_title) between 1 and 200),  -- eigener Titel
  started_at date,                                            -- Begonnen am
  finished_at date,                                           -- Lesedatum (für den Jahres-Tracker)
  added_at timestamptz not null default now(),
  unique (user_id, book_id)
);

-- ---------- Kommentare ----------
create table public.book_comments (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  book_id text not null references public.books (id),
  body text not null check (length(body) between 1 and 2000),
  created_at timestamptz not null default now()
);

-- ---------- Top-Listen ----------
create table public.reading_lists (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  title text not null check (length(title) between 1 and 120),
  description text,
  created_at timestamptz not null default now()
);

create table public.list_items (
  list_id uuid not null references public.reading_lists (id) on delete cascade,
  book_id text not null references public.books (id),
  position int not null default 0,
  primary key (list_id, book_id)
);

-- ---------- Row Level Security ----------
alter table public.profiles        enable row level security;
alter table public.friendships     enable row level security;
alter table public.books           enable row level security;
alter table public.library_entries enable row level security;
alter table public.book_comments   enable row level security;
alter table public.reading_lists   enable row level security;
alter table public.list_items      enable row level security;

-- Profile: eigenes und das der Freundin lesen, nur das eigene ändern
create policy "profiles_select" on public.profiles for select to authenticated
  using (id = auth.uid() or public.are_friends(auth.uid(), id));
create policy "profiles_update" on public.profiles for update to authenticated
  using (id = auth.uid()) with check (id = auth.uid());

-- Freundschaft: nur lesen, Anlegen geht ausschließlich über connect_with_code()
create policy "friendships_select" on public.friendships for select to authenticated
  using (auth.uid() in (user_a, user_b));

-- Bücher: alle Angemeldeten dürfen lesen und neue Bücher hinzufügen, aber nichts ändern
create policy "books_select" on public.books for select to authenticated using (true);
create policy "books_insert" on public.books for insert to authenticated with check (true);

-- Bibliothek
create policy "library_select" on public.library_entries for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
create policy "library_insert" on public.library_entries for insert to authenticated
  with check (user_id = auth.uid());
create policy "library_update" on public.library_entries for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "library_delete" on public.library_entries for delete to authenticated
  using (user_id = auth.uid());

-- Kommentare
create policy "comments_select" on public.book_comments for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
create policy "comments_insert" on public.book_comments for insert to authenticated
  with check (user_id = auth.uid());
create policy "comments_delete" on public.book_comments for delete to authenticated
  using (user_id = auth.uid());

-- Listen
create policy "lists_select" on public.reading_lists for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
create policy "lists_insert" on public.reading_lists for insert to authenticated
  with check (user_id = auth.uid());
create policy "lists_update" on public.reading_lists for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "lists_delete" on public.reading_lists for delete to authenticated
  using (user_id = auth.uid());

create policy "list_items_select" on public.list_items for select to authenticated
  using (exists (
    select 1 from public.reading_lists l
    where l.id = list_id
      and (l.user_id = auth.uid() or public.are_friends(auth.uid(), l.user_id))
  ));
create policy "list_items_write" on public.list_items for all to authenticated
  using (exists (select 1 from public.reading_lists l where l.id = list_id and l.user_id = auth.uid()))
  with check (exists (select 1 from public.reading_lists l where l.id = list_id and l.user_id = auth.uid()));

-- ---------- Storage für eigene Cover ----------
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('covers', 'covers', true, 2097152, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

create policy "covers_insert_own" on storage.objects for insert to authenticated
  with check (bucket_id = 'covers' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "covers_update_own" on storage.objects for update to authenticated
  using (bucket_id = 'covers' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "covers_delete_own" on storage.objects for delete to authenticated
  using (bucket_id = 'covers' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------- Pinnwand (Migration 005) ----------
create table public.posts (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  title text check (title is null or length(title) <= 120),
  body text not null check (length(body) between 1 and 5000),
  images text[] not null default '{}' check (coalesce(array_length(images, 1), 0) <= 4),
  book_id text references public.books (id),
  created_at timestamptz not null default now()
);

create index posts_created_idx on public.posts (created_at desc);

alter table public.posts enable row level security;

-- Lesen: eigene Einträge und die der verbundenen Freundin. Ändern/Löschen: nur eigene.
create policy "posts_select" on public.posts for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
create policy "posts_insert" on public.posts for insert to authenticated
  with check (user_id = auth.uid());
create policy "posts_update" on public.posts for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "posts_delete" on public.posts for delete to authenticated
  using (user_id = auth.uid());

-- Privater Speicher für Fotos (max. 3 MB pro Bild). Die App zeigt sie über zeitlich begrenzte Links.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('post-images', 'post-images', false, 3145728, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do nothing;

-- Ordnername = User-ID des Besitzers. Lesen dürfen Besitzerin und verbundene Freundin.
create policy "post_images_select" on storage.objects for select to authenticated
  using (
    bucket_id = 'post-images'
    and (
      (storage.foldername(name))[1] = auth.uid()::text
      or public.are_friends(auth.uid(), ((storage.foldername(name))[1])::uuid)
    )
  );
create policy "post_images_insert" on storage.objects for insert to authenticated
  with check (bucket_id = 'post-images' and (storage.foldername(name))[1] = auth.uid()::text);
create policy "post_images_delete" on storage.objects for delete to authenticated
  using (bucket_id = 'post-images' and (storage.foldername(name))[1] = auth.uid()::text);

-- ---------- Sterne und automatische Beiträge (Migration 006) ----------
alter table public.posts
  add column if not exists rating smallint check (rating between 1 and 5),
  add column if not exists auto boolean not null default false;

-- ---------- Lesezeitraum in Beiträgen (Migration 007) ----------
alter table public.posts
  add column if not exists started_at date,
  add column if not exists finished_at date;

-- ---------- Lese-Meilensteine ----------
create table if not exists public.reading_goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  period_start date not null,
  period_end date not null,
  target int not null check (target between 1 and 1000),
  created_at timestamptz not null default now(),
  check (period_end >= period_start)
);

alter table public.reading_goals enable row level security;

create policy "goals_select" on public.reading_goals for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
create policy "goals_insert" on public.reading_goals for insert to authenticated
  with check (user_id = auth.uid());
create policy "goals_update" on public.reading_goals for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "goals_delete" on public.reading_goals for delete to authenticated
  using (user_id = auth.uid());

-- ---------- Gemeinsame Klassiker (Migration 013) ----------
create table if not exists public.classic_reads (
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  classic_id text not null check (length(classic_id) between 1 and 60),
  created_at timestamptz not null default now(),
  primary key (user_id, classic_id)
);

alter table public.classic_reads enable row level security;

create policy "classic_reads_select" on public.classic_reads for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
create policy "classic_reads_insert" on public.classic_reads for insert to authenticated
  with check (user_id = auth.uid());
create policy "classic_reads_delete" on public.classic_reads for delete to authenticated
  using (user_id = auth.uid());

-- ---------- App-Infos (Support, Impressum) ----------
create table if not exists public.app_info (
  key text primary key,
  value text not null
);
alter table public.app_info enable row level security;
create policy "app_info_select" on public.app_info for select to authenticated
  using (true);

-- ---------- Profil-Bücher (Lieblingsbücher, Empfehlung, Ausgeliehen) ----------
create table if not exists public.profile_books (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  kind text not null check (kind in ('favorite', 'recommendation', 'borrowed')),
  book_id text not null references public.books (id) on delete cascade,
  note text check (note is null or length(note) <= 500),
  created_at timestamptz not null default now(),
  unique (user_id, kind, book_id)
);

alter table public.profile_books enable row level security;

create policy "profile_books_select" on public.profile_books for select to authenticated
  using (
    user_id = auth.uid()
    or (kind <> 'borrowed' and public.are_friends(auth.uid(), user_id))
  );
create policy "profile_books_insert" on public.profile_books for insert to authenticated
  with check (user_id = auth.uid());
create policy "profile_books_update" on public.profile_books for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "profile_books_delete" on public.profile_books for delete to authenticated
  using (user_id = auth.uid());

-- ---------- Glöckchen-Neuigkeiten ----------
alter table public.profiles
  add column if not exists events_seen_at timestamptz not null default now();

-- ---------- Buddy Read ----------
-- Bis zu welcher Seite hat jemand ein Buch gelesen? (fertig = unbegrenzt)
create or replace function public.reader_page(p_user uuid, p_book text)
returns numeric
language sql stable security definer set search_path = public as $fn$
  select case
    when le.status = 'read' then 1000000000::numeric
    when le.progress_mode = 'percent' and coalesce(le.pages_total, b.pages) > 0
      then round(coalesce(le.progress_percent, 0)::numeric / 100 * coalesce(le.pages_total, b.pages))
    when le.progress_mode = 'chapter' and le.chapters_total > 0 and coalesce(le.pages_total, b.pages) > 0
      then round(coalesce(le.progress_chapter, 0)::numeric / le.chapters_total * coalesce(le.pages_total, b.pages))
    else coalesce(le.progress_page, 0)::numeric
  end
  from public.library_entries le
  join public.books b on b.id = le.book_id
  where le.user_id = p_user and le.book_id = p_book
$$;

revoke execute on function public.reader_page(uuid, text) from public, anon;
grant execute on function public.reader_page(uuid, text) to authenticated;

create table if not exists public.buddy_reads (
  id uuid primary key default gen_random_uuid(),
  book_id text not null unique references public.books (id) on delete cascade,
  status text not null default 'proposed' check (status in ('proposed', 'active', 'done')),
  proposed_by uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  created_at timestamptz not null default now()
);

create table if not exists public.buddy_votes (
  read_id uuid not null references public.buddy_reads (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  vote boolean not null,
  created_at timestamptz not null default now(),
  primary key (read_id, user_id)
);

create table if not exists public.buddy_comments (
  id uuid primary key default gen_random_uuid(),
  read_id uuid not null references public.buddy_reads (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  body text not null check (length(body) between 1 and 1000),
  page int check (page is null or page >= 0),
  created_at timestamptz not null default now()
);

alter table public.buddy_reads enable row level security;
alter table public.buddy_votes enable row level security;
alter table public.buddy_comments enable row level security;

create policy "buddy_reads_select" on public.buddy_reads for select to authenticated
  using (proposed_by = auth.uid() or public.are_friends(auth.uid(), proposed_by));
create policy "buddy_reads_insert" on public.buddy_reads for insert to authenticated
  with check (proposed_by = auth.uid());
create policy "buddy_reads_update" on public.buddy_reads for update to authenticated
  using (proposed_by = auth.uid() or public.are_friends(auth.uid(), proposed_by))
  with check (proposed_by = auth.uid() or public.are_friends(auth.uid(), proposed_by));
create policy "buddy_reads_delete" on public.buddy_reads for delete to authenticated
  using (proposed_by = auth.uid() or public.are_friends(auth.uid(), proposed_by));

create policy "buddy_votes_select" on public.buddy_votes for select to authenticated
  using (user_id = auth.uid() or public.are_friends(auth.uid(), user_id));
create policy "buddy_votes_insert" on public.buddy_votes for insert to authenticated
  with check (user_id = auth.uid());
create policy "buddy_votes_update" on public.buddy_votes for update to authenticated
  using (user_id = auth.uid()) with check (user_id = auth.uid());
create policy "buddy_votes_delete" on public.buddy_votes for delete to authenticated
  using (user_id = auth.uid());

create policy "buddy_comments_select" on public.buddy_comments for select to authenticated
  using (
    user_id = auth.uid()
    or (
      public.are_friends(auth.uid(), user_id)
      and (
        page is null
        or page <= coalesce(
          public.reader_page(auth.uid(), (select r.book_id from public.buddy_reads r where r.id = read_id)),
          0
        )
      )
    )
  );
create policy "buddy_comments_insert" on public.buddy_comments for insert to authenticated
  with check (user_id = auth.uid());
create policy "buddy_comments_delete" on public.buddy_comments for delete to authenticated
  using (user_id = auth.uid());

-- Wie viele Kommentare sind noch gesperrt (nur Seite und Anzahl, kein Text)?
create or replace function public.buddy_locked_counts(p_read uuid)
returns table (page int, n bigint)
language sql stable security definer set search_path = public as $fn$
  select c.page, count(*)
  from public.buddy_comments c
  join public.buddy_reads r on r.id = c.read_id
  where c.read_id = p_read
    and c.user_id <> auth.uid()
    and public.are_friends(auth.uid(), c.user_id)
    and c.page is not null
    and c.page > coalesce(public.reader_page(auth.uid(), r.book_id), 0)
  group by c.page
  order by c.page
$$;

revoke execute on function public.buddy_locked_counts(uuid) from public, anon;
grant execute on function public.buddy_locked_counts(uuid) to authenticated;

-- ---------- Buddy-Read-Rangliste ----------
alter table public.buddy_reads
  add column if not exists rank int check (rank is null or rank between 1 and 99);

-- ---------- Feedback zu Buchempfehlungen ----------
create table public.rec_feedback (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  book_key text not null,
  title text not null,
  authors text[] not null default '{}',
  source text,
  category text not null,
  note text check (note is null or char_length(note) <= 500),
  block_author boolean not null default false,
  created_at timestamptz not null default now()
);
alter table public.rec_feedback enable row level security;
create policy "rec_feedback_select" on public.rec_feedback for select to authenticated using (user_id = auth.uid());
create policy "rec_feedback_insert" on public.rec_feedback for insert to authenticated with check (user_id = auth.uid());
create policy "rec_feedback_delete" on public.rec_feedback for delete to authenticated using (user_id = auth.uid());

-- ---------- Kommentare unter Pinnwand-Beiträgen (Migration 023) ----------
create table if not exists public.post_comments (
  id uuid primary key default gen_random_uuid(),
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  body text not null check (length(body) between 1 and 1000),
  created_at timestamptz not null default now()
);

create index if not exists post_comments_post_idx on public.post_comments (post_id, created_at);

alter table public.post_comments enable row level security;

-- Lesen und Schreiben darf, wer den Beitrag sehen darf (eigene Beiträge und die der verbundenen Freundin).
-- Löschen: nur eigene Kommentare.
create policy "post_comments_select" on public.post_comments for select to authenticated
  using (exists (select 1 from public.posts p where p.id = post_id));
create policy "post_comments_insert" on public.post_comments for insert to authenticated
  with check (user_id = auth.uid() and exists (select 1 from public.posts p where p.id = post_id));
create policy "post_comments_delete" on public.post_comments for delete to authenticated
  using (user_id = auth.uid());

-- ---------- Emoji-Reaktionen unter Pinnwand-Beiträgen (Migration 024) ----------
create table if not exists public.post_reactions (
  post_id uuid not null references public.posts (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade default auth.uid(),
  emoji text not null check (length(emoji) between 1 and 16),
  created_at timestamptz not null default now(),
  primary key (post_id, user_id, emoji)
);

create index if not exists post_reactions_post_idx on public.post_reactions (post_id);

alter table public.post_reactions enable row level security;

-- Lesen und Reagieren darf, wer den Beitrag sehen darf (eigene Beiträge und die der verbundenen Freundin).
-- Löschen: nur die eigene Reaktion.
create policy "post_reactions_select" on public.post_reactions for select to authenticated
  using (exists (select 1 from public.posts p where p.id = post_id));
create policy "post_reactions_insert" on public.post_reactions for insert to authenticated
  with check (user_id = auth.uid() and exists (select 1 from public.posts p where p.id = post_id));
create policy "post_reactions_delete" on public.post_reactions for delete to authenticated
  using (user_id = auth.uid());

-- ---------- E-Book-Markierung und "Ausgeliehen am" (Migration 025) ----------
alter table public.library_entries
  add column if not exists ebook boolean not null default false;
alter table public.profile_books
  add column if not exists borrowed_at date;

-- ---------- Neuigkeiten fürs Glöckchen (Migration 026) ----------
create table if not exists public.app_news (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  text text not null check (length(text) <= 300),
  for_user uuid references public.profiles (id) on delete cascade
);

alter table public.app_news enable row level security;

drop policy if exists "app_news_select" on public.app_news;
create policy "app_news_select" on public.app_news for select to authenticated
  using (for_user is null or for_user = auth.uid());


-- ---------- Genres pro Eintrag (Migration 027) ----------
alter table public.library_entries
  add column if not exists genres text[] not null default '{}';

-- Migration 029: eigene Sprache am Eintrag
alter table public.library_entries add column if not exists language text;
-- Eigene Beschreibung und Band eines Buchs (für beide sichtbar, leer = Standard)
alter table public.library_entries add column if not exists custom_description text;
alter table public.library_entries add column if not exists volume text;
-- Neuer Lesestatus "dropped" (abgebrochen)
alter table public.library_entries drop constraint if exists library_entries_status_check;
alter table public.library_entries add constraint library_entries_status_check check (status in ('want', 'reading', 'read', 'dropped'));

-- Theas Bücherregal: eigenes Kennzeichen statt Genre "Kinderbuch"
alter table public.library_entries add column if not exists thea boolean not null default false;

-- Bisherige Kinderbücher (Genre beginnt mit "Kinder") übernehmen, Genre entfernen, Lesestatus zurücksetzen
update public.library_entries
set thea = true,
    genres = array(select g from unnest(genres) g where g !~* '^kinder'),
    status = null,
    owned = false,
    started_at = null,
    finished_at = null,
    progress_page = null
where exists (select 1 from unnest(genres) g where g ~* '^kinder');

-- Glöckchen nur für Zaza: Thea's Library
insert into public.app_news (text, for_user, created_at)
select 'Neu: Thea''s Library! Der fünfte Reiter mit dem Mond ist für Kinderbücher zum Vorlesen. Im Buch setzt du den Haken ‚Theas Bücherregal hinzufügen‘.', p.id, now()
from public.profiles p
where p.display_name ilike '%zaza%'
  and not exists (select 1 from public.app_news where text like 'Neu: Thea''s Library!%');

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
end $fn$;

-- Glöckchen nur für Zaza: halbe Sterne
insert into public.app_news (text, for_user, created_at)
select 'Neu: Halbe Sterne! Streiche im Buch mit dem Finger über die Sterne, dann füllen sie sich auch halb. Die App dafür einmal neu laden.', p.id, now()
from public.profiles p
where p.display_name ilike '%zaza%'
  and not exists (select 1 from public.app_news where text like 'Neu: Halbe Sterne!%');

-- Schalter "Thea's Library anzeigen" im Konto (Migration 037)
alter table public.profiles add column if not exists show_thea boolean not null default true;

-- Reihen (Migration 038)
alter table public.library_entries add column if not exists series text;
alter table public.library_entries add column if not exists series_total smallint;

-- Reihenfolge der Reihen (Migration 039)
alter table public.profiles add column if not exists series_order jsonb;

-- Prequels und Bonusausgaben (Migration 040)
alter table public.library_entries add column if not exists series_prequels smallint;
alter table public.library_entries add column if not exists series_bonus smallint;

-- Glöckchen: Reihen (Migration 041)
insert into public.app_news (text, for_user, created_at)
select 'Neu: Reihen! Auf der Startseite führt der Block „Reihen“ zu einer Seite mit allen Buchreihen samt Vorschau auf fehlende Bände, Prequels und Bonusausgaben. Im Buch wählst du Band und Reihe. Die Reihen der anderen siehst du im letzten Reiter. Die App dafür einmal neu laden.', null, now()
where not exists (select 1 from public.app_news where text like 'Neu: Reihen!%');
-- Migration 051: Fehler markieren und der Freundin melden
-- Im Supabase SQL Editor ausführen (New query -> einfügen -> Run).

-- 1) Eigene Markierung am Bibliothekseintrag ("Zu korrigieren")
alter table public.library_entries add column if not exists flag_kind text;
alter table public.library_entries add column if not exists flag_note text;
alter table public.library_entries add column if not exists flagged_at timestamptz;

-- 2) Meldungen an die Freundin
create table if not exists public.book_reports (
  id uuid primary key default gen_random_uuid(),
  created_at timestamptz not null default now(),
  reporter uuid not null references public.profiles (id) on delete cascade,
  recipient uuid not null references public.profiles (id) on delete cascade,
  book_id text not null,
  title text not null,
  authors text,
  isbn text,
  kind text not null default 'other',
  note text not null check (length(btrim(note)) > 0 and length(note) <= 500),
  status text not null default 'open' check (status in ('open', 'done')),
  resolved_at timestamptz
);

alter table public.book_reports enable row level security;

drop policy if exists "book_reports_select" on public.book_reports;
create policy "book_reports_select" on public.book_reports for select to authenticated
  using (reporter = auth.uid() or recipient = auth.uid());

-- Zurückziehen: nur die eigene, noch offene Meldung
drop policy if exists "book_reports_delete" on public.book_reports;
create policy "book_reports_delete" on public.book_reports for delete to authenticated
  using (reporter = auth.uid() and status = 'open');

-- Melden (legt auch ein Glöckchen für die Freundin an)
create or replace function public.report_book(p_book_id text, p_title text, p_authors text, p_isbn text, p_kind text, p_note text)
returns void
language plpgsql
security definer
set search_path = public as $fn$
declare
  me uuid := auth.uid();
  other uuid;
  my_name text;
begin
  if me is null then raise exception 'nicht angemeldet'; end if;
  select case when user_a = me then user_b else user_a end into other
    from public.friendships where user_a = me or user_b = me limit 1;
  if other is null then raise exception 'keine Freundin verbunden'; end if;
  select display_name into my_name from public.profiles where id = me;
  insert into public.book_reports (reporter, recipient, book_id, title, authors, isbn, kind, note)
    values (me, other, p_book_id, left(p_title, 300), left(p_authors, 300), p_isbn, coalesce(nullif(p_kind, ''), 'other'), btrim(p_note));
  insert into public.app_news (text, for_user)
    values (left('Fehlermeldung von ' || coalesce(my_name, 'deiner Freundin') || ': ' || p_title || '. Siehe Einstellungen, Fehler und Meldungen.', 300), other);
end $fn$;

revoke execute on function public.report_book(text, text, text, text, text, text) from public, anon;
grant execute on function public.report_book(text, text, text, text, text, text) to authenticated;

-- Erledigt (schickt automatisch ein Glöckchen an die meldende Person)
create or replace function public.resolve_book_report(p_id uuid)
returns void
language plpgsql
security definer
set search_path = public as $fn$
declare
  r public.book_reports;
begin
  select * into r from public.book_reports where id = p_id and recipient = auth.uid() and status = 'open';
  if not found then return; end if;
  update public.book_reports set status = 'done', resolved_at = now() where id = p_id;
  insert into public.app_news (text, for_user)
    values (left('Erledigt: ' || r.title || ' wurde korrigiert.', 300), r.reporter);
end $fn$;

revoke execute on function public.resolve_book_report(uuid) from public, anon;
grant execute on function public.resolve_book_report(uuid) to authenticated;
