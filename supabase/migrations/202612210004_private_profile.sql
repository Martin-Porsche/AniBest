create table public.account_profiles (
  user_id uuid primary key references auth.users (id) on delete cascade,
  bio text not null default '' constraint account_profiles_bio_plain_text check (
    char_length(bio) <= 160 and bio collate "C" !~ U&'[\0001-\0008\000B-\001F\007F-\009F\202A-\202E\2066-\2069]'
  ),
  avatar_jpeg text constraint account_profiles_avatar_jpeg_format check (
    case
      when avatar_jpeg is null then true
      when octet_length(avatar_jpeg) between 31 and 65559
        and (octet_length(avatar_jpeg) - 23) % 4 = 0
        and avatar_jpeg collate "C" ~ '^data:image/jpeg;base64,/9j/[A-Za-z0-9+/]*={0,2}$'
      then replace(encode(decode(substring(avatar_jpeg from 24), 'base64'), 'base64'), chr(10), '')
        = substring(avatar_jpeg from 24)
        and substring(decode(substring(avatar_jpeg from 24), 'base64') from
          octet_length(decode(substring(avatar_jpeg from 24), 'base64')) - 1 for 2) = decode('ffd9', 'hex')
      else false
    end
  )
);

alter table public.account_profiles enable row level security;
alter table public.account_profiles force row level security;

revoke all privileges on table public.account_profiles from public, anon, authenticated, service_role;
grant select, insert, update on table public.account_profiles to authenticated;

create policy account_profiles_select_own
on public.account_profiles for select to authenticated
using ((select auth.uid()) = user_id);

create policy account_profiles_insert_own
on public.account_profiles for insert to authenticated
with check ((select auth.uid()) = user_id);

create policy account_profiles_update_own
on public.account_profiles for update to authenticated
using ((select auth.uid()) = user_id)
with check ((select auth.uid()) = user_id);
