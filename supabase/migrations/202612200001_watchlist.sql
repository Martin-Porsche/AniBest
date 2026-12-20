create table public.watchlist (
  user_id uuid not null references auth.users (id) on delete cascade,
  anime_id text collate "C" not null check (anime_id ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
  status text not null check (status in ('planned', 'watching', 'completed')),
  rating smallint check (rating between 1 and 10),
  note text not null default '' check (char_length(note) <= 1000),
  primary key (user_id, anime_id)
);

alter table public.watchlist enable row level security;

revoke all privileges on table public.watchlist from public, anon, authenticated;
grant select, insert, update, delete on table public.watchlist to authenticated;

create policy watchlist_select_own
on public.watchlist for select to authenticated
using ((select auth.uid()) = user_id);

create policy watchlist_insert_own
on public.watchlist for insert to authenticated
with check ((select auth.uid()) = user_id);

create policy watchlist_update_own
on public.watchlist for update to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);

create policy watchlist_delete_own
on public.watchlist for delete to authenticated
using ((select auth.uid()) = user_id);
