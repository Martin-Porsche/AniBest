alter table public.watchlist
  add column watched_episodes integer
    constraint watchlist_watched_episodes_check check (watched_episodes between 0 and 9999);

create function public.increment_watch_progress(
  p_expected_user_id uuid,
  p_anime_id text,
  p_max_episodes integer default null
)
returns integer
language plpgsql
security invoker
set search_path = ''
as $function$
declare
  owner_id uuid := auth.uid();
  saved_status text;
  current_progress integer;
  snapshot_limit integer;
  progress_limit integer;
begin
  if owner_id is null or owner_id is distinct from p_expected_user_id then
    raise exception using errcode = '42501', message = 'Account changed';
  end if;
  if p_anime_id is null or p_anime_id !~ '^[a-z0-9][a-z0-9-]{0,79}$'
      or (p_max_episodes is not null and p_max_episodes not between 1 and 9999) then
    raise exception using errcode = '22023', message = 'Invalid anime or episode limit';
  end if;

  select w.status, w.watched_episodes,
    case
      when pg_catalog.jsonb_typeof(w.anime->'episodes') = 'number'
        and w.anime->>'episodes' ~ '^[1-9][0-9]{0,3}$'
      then (w.anime->>'episodes')::integer
    end
  into saved_status, current_progress, snapshot_limit
  from public.watchlist as w
  where w.user_id = owner_id and w.anime_id = p_anime_id
  for update;

  if not found then
    raise exception using errcode = 'P0002', message = 'Watchlist entry not found';
  end if;
  if saved_status <> 'watching' then
    raise exception using errcode = '55000', message = 'Episode progress requires a watching entry';
  end if;

  progress_limit := least(9999, coalesce(p_max_episodes, 9999), coalesce(snapshot_limit, 9999));
  if coalesce(current_progress, 0) >= progress_limit then
    return current_progress;
  end if;

  update public.watchlist as w
  set watched_episodes = coalesce(current_progress, 0) + 1
  where w.user_id = owner_id and w.anime_id = p_anime_id
  returning w.watched_episodes into current_progress;

  return current_progress;
end;
$function$;

revoke all on function public.increment_watch_progress(uuid, text, integer) from public, anon, authenticated;
grant execute on function public.increment_watch_progress(uuid, text, integer) to authenticated;
