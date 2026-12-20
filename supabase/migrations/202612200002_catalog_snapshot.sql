alter table public.watchlist
  add column anime jsonb,
  add constraint watchlist_catalog_snapshot_check check (
    case
      when anime is null then true
      when jsonb_typeof(anime) <> 'object' then false
      else coalesce(
        octet_length(anime::text) <= 8192
        and anime ?& array['id', 'title', 'genre', 'episodes', 'description', 'poster', 'accent']
        and (anime - array['id', 'title', 'genre', 'episodes', 'description', 'poster', 'sourceUrl', 'accent']) = '{}'::jsonb
        and jsonb_typeof(anime->'id') = 'string'
        and anime->>'id' = anime_id
        and anime_id ~ '^kitsu-[1-9][0-9]{0,15}$'
        and jsonb_typeof(anime->'title') = 'string'
        and char_length(btrim(anime->>'title')) between 1 and 160
        and char_length(anime->>'title') <= 160
        and jsonb_typeof(anime->'genre') = 'string'
        and char_length(anime->>'genre') <= 100
        and jsonb_typeof(anime->'description') = 'string'
        and char_length(anime->>'description') <= 1400
        and (
          jsonb_typeof(anime->'episodes') = 'null'
          or (jsonb_typeof(anime->'episodes') = 'number' and anime->>'episodes' ~ '^[1-9][0-9]{0,3}$')
        )
        and (
          jsonb_typeof(anime->'poster') = 'null'
          or (
            jsonb_typeof(anime->'poster') = 'string'
            and char_length(anime->>'poster') <= 500
            and anime->>'poster' ~* '^https://media[.]kitsu[.]app/[a-z0-9_./-]+[.](avif|gif|jpe?g|png|webp)([?][0-9]{1,20})?$'
          )
        )
        and (
          not (anime ? 'sourceUrl')
          or (
            jsonb_typeof(anime->'sourceUrl') = 'string'
            and char_length(anime->>'sourceUrl') <= 260
            and anime->>'sourceUrl' ~* '^https://kitsu[.]app/anime/[a-z0-9][a-z0-9-]{0,159}/?$'
          )
        )
        and jsonb_typeof(anime->'accent') = 'string'
        and anime->>'accent' = '#586f75',
        false
      )
    end
  );
