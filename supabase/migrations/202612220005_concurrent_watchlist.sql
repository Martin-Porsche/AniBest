-- An identity survives edits but not delete/re-add; a revision changes on every update.
alter table public.watchlist
  add column entry_instance uuid not null default pg_catalog.gen_random_uuid(),
  add column entry_revision uuid not null default pg_catalog.gen_random_uuid();

create function public.watchlist_stamps()
returns trigger language plpgsql set search_path = '' as $$
begin
  if TG_OP = 'INSERT' then
    new.entry_instance := pg_catalog.gen_random_uuid();
  else
    new.entry_instance := old.entry_instance;
  end if;
  new.entry_revision := pg_catalog.gen_random_uuid();
  return new;
end;
$$;
create trigger watchlist_stamps before insert or update on public.watchlist
for each row execute function public.watchlist_stamps();

create table public.watch_progress_receipts (
  user_id uuid not null references auth.users (id) on delete cascade,
  operation_id uuid not null,
  anime_id text not null,
  entry_instance uuid not null,
  requested_at timestamptz not null,
  episode_count integer check (episode_count between 0 and 9999),
  max_episodes integer not null check (max_episodes between 1 and 9999),
  primary key (user_id, operation_id)
);
alter table public.watch_progress_receipts enable row level security;
revoke all on public.watch_progress_receipts from public, anon, authenticated;
grant select on public.watch_progress_receipts to authenticated;
create policy watch_progress_receipts_own on public.watch_progress_receipts for select to authenticated
using ((select auth.uid()) = user_id);
create index watch_progress_receipts_owner_time on public.watch_progress_receipts(user_id, requested_at);

-- Used only by the new client. Existing clients can still call the original atomic RPC.
create function public.increment_watch_progress_once(
  p_expected_user_id uuid, p_anime_id text, p_entry_instance uuid,
  p_operation_id uuid, p_requested_at timestamptz, p_max_episodes integer
)
returns jsonb
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner_id uuid := auth.uid();
  expires_before timestamptz := pg_catalog.now() - interval '7 days';
  receipt public.watch_progress_receipts%rowtype;
  done integer;
  current_row jsonb;
begin
  if owner_id is null or owner_id is distinct from p_expected_user_id then
    raise exception using errcode = '42501', message = 'Account changed';
  end if;
  if p_anime_id is null or p_anime_id !~ '^[a-z0-9][a-z0-9-]{0,79}$'
     or p_entry_instance is null or p_operation_id is null
     or p_requested_at is null or p_requested_at <= expires_before
     or p_requested_at > pg_catalog.now() + interval '10 minutes'
     or p_max_episodes is null or p_max_episodes not between 1 and 9999 then
    raise exception using errcode = '22023', message = 'Invalid or expired progress operation';
  end if;

  delete from public.watch_progress_receipts as r
  where r.user_id = owner_id and r.requested_at <= expires_before;

  -- Reserving the key serializes replays; the reservation rolls back if the increment fails.
  insert into public.watch_progress_receipts
    (user_id, operation_id, anime_id, entry_instance, requested_at, max_episodes)
  values (owner_id, p_operation_id, p_anime_id, p_entry_instance, p_requested_at, p_max_episodes)
  on conflict (user_id, operation_id) do nothing;
  if not found then
    select r.* into strict receipt from public.watch_progress_receipts as r
    where r.user_id = owner_id and r.operation_id = p_operation_id;
    if receipt.anime_id is distinct from p_anime_id
       or receipt.entry_instance is distinct from p_entry_instance
       or receipt.requested_at is distinct from p_requested_at
       or receipt.max_episodes is distinct from p_max_episodes then
      raise exception using errcode = '22023', message = 'Progress operation already used';
    end if;
    done := receipt.episode_count;
  else
    perform 1 from public.watchlist as w where w.user_id = owner_id
      and w.anime_id = p_anime_id and w.entry_instance = p_entry_instance for update;
    if not found then
      raise exception using errcode = 'P0002', message = 'Watchlist entry not found or replaced';
    end if;
    done := public.increment_watch_progress(owner_id, p_anime_id, p_max_episodes);
    update public.watch_progress_receipts as r set episode_count = done
    where r.user_id = owner_id and r.operation_id = p_operation_id;
  end if;
  -- The receipt may be historical. On replay return the current row separately from its original count.
  select pg_catalog.to_jsonb(w) into current_row from public.watchlist as w
  where w.user_id = owner_id and w.anime_id = p_anime_id;
  return pg_catalog.jsonb_build_object('count', done, 'current', current_row);
end;
$$;

revoke all on function public.increment_watch_progress_once(uuid, text, uuid, uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.increment_watch_progress_once(uuid, text, uuid, uuid, timestamptz, integer) to authenticated;
