-- Stein's Kitchen: one-time Supabase setup.
-- Run this once in the Supabase dashboard: SQL Editor -> New query -> paste -> Run.
-- It is safe to run again.

-- Recipes: one row per recipe, the full recipe object in `data`.
create table if not exists public.recipes (
  id text primary key,
  created_at timestamptz not null default now(),
  data jsonb not null
);

create index if not exists recipes_created_at_idx on public.recipes (created_at desc);

-- Only the app's server (which uses the secret key) may read or write recipes.
-- Row level security with no policies blocks the public anon key entirely.
alter table public.recipes enable row level security;

-- Newer Supabase projects don't grant table access automatically, so give the
-- server's role (used by the secret key) access explicitly.
grant usage on schema public to service_role;
grant select, insert, update, delete on table public.recipes to service_role;

-- Recipe photos. Public so the app can show them by URL; only the server can upload.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values (
  'recipe-images',
  'recipe-images',
  true,
  15728640,
  array['image/jpeg', 'image/png', 'image/webp', 'image/gif', 'image/heic', 'image/heif', 'image/avif']
)
on conflict (id) do update
  set public = excluded.public,
      file_size_limit = excluded.file_size_limit,
      allowed_mime_types = excluded.allowed_mime_types;
