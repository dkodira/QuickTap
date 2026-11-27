-- QuickTap schema. Run this once in the Supabase SQL Editor.
-- Players use Supabase anonymous Auth and the public anon/publishable key.
-- The functions below are intentionally the only game write path.

create table if not exists public.quicktap_rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique check (code ~ '^[0-9]{6}$'),
  host_id uuid not null references auth.users (id) on delete cascade,
  phase text not null default 'lobby'
    check (phase in ('lobby', 'waiting', 'results')),
  round_number integer not null default 0 check (round_number >= 0),
  signal_at timestamptz,
  round_ends_at timestamptz,
  created_at timestamptz not null default now(),
  check (
    (phase = 'lobby' and signal_at is null and round_ends_at is null)
    or (phase in ('waiting', 'results') and signal_at is not null and round_ends_at is not null)
  )
);

create table if not exists public.quicktap_players (
  room_id uuid not null references public.quicktap_rooms (id) on delete cascade,
  user_id uuid not null references auth.users (id) on delete cascade,
  nickname text not null check (char_length(btrim(nickname)) between 1 and 20),
  attempted boolean not null default false,
  reaction_ms integer,
  false_start boolean not null default false,
  joined_at timestamptz not null default now(),
  primary key (room_id, user_id),
  check (
    (not attempted and not false_start and reaction_ms is null)
    or (attempted and false_start and reaction_ms is null)
    or (attempted and not false_start and reaction_ms between 0 and 5000)
  )
);

alter table public.quicktap_rooms enable row level security;
alter table public.quicktap_players enable row level security;

-- Do not inherit project-wide default table write grants.
revoke all on table public.quicktap_rooms, public.quicktap_players from anon, authenticated;
grant select on table public.quicktap_rooms, public.quicktap_players to authenticated;

create schema if not exists private;
revoke all on schema private from public, anon, authenticated;
grant usage on schema private to authenticated;

create or replace function private.is_quicktap_member(p_room_id uuid)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1
    from public.quicktap_players p
    where p.room_id = p_room_id
      and p.user_id = (select auth.uid())
  );
$$;

revoke all on function private.is_quicktap_member(uuid) from public, anon, authenticated;
grant execute on function private.is_quicktap_member(uuid) to authenticated;

drop policy if exists "QuickTap members read rooms" on public.quicktap_rooms;
create policy "QuickTap members read rooms"
  on public.quicktap_rooms for select to authenticated
  using (private.is_quicktap_member(id));

drop policy if exists "QuickTap members read players" on public.quicktap_players;
create policy "QuickTap members read players"
  on public.quicktap_players for select to authenticated
  using (private.is_quicktap_member(room_id));

create or replace function public.create_room(p_nickname text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.quicktap_rooms%rowtype;
  v_code text;
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in anonymously before creating a room';
  end if;
  if p_nickname is null or char_length(btrim(p_nickname)) not between 1 and 20 then
    raise exception 'Nickname must be between 1 and 20 characters';
  end if;

  loop
    v_code := lpad(floor(random() * 1000000)::integer::text, 6, '0');
    insert into public.quicktap_rooms (code, host_id)
    values (v_code, (select auth.uid()))
    on conflict (code) do nothing
    returning * into v_room;
    exit when found;
  end loop;

  insert into public.quicktap_players (room_id, user_id, nickname)
  values (v_room.id, (select auth.uid()), btrim(p_nickname));

  return v_room.id;
end;
$$;

create or replace function public.join_room(p_code text, p_nickname text)
returns uuid
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.quicktap_rooms%rowtype;
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in anonymously before joining a room';
  end if;
  if p_code is null or p_code !~ '^[0-9]{6}$' then
    raise exception 'Room code must contain six digits';
  end if;
  if p_nickname is null or char_length(btrim(p_nickname)) not between 1 and 20 then
    raise exception 'Nickname must be between 1 and 20 characters';
  end if;

  select * into v_room
  from public.quicktap_rooms
  where code = p_code
  for update;
  if not found then
    raise exception 'Room not found';
  end if;

  if exists (
    select 1 from public.quicktap_players p
    where p.room_id = v_room.id and p.user_id = (select auth.uid())
  ) then
    return v_room.id;
  end if;
  if v_room.phase <> 'lobby' then
    raise exception 'This room has already started';
  end if;

  insert into public.quicktap_players (room_id, user_id, nickname)
  values (v_room.id, (select auth.uid()), btrim(p_nickname));
  return v_room.id;
end;
$$;

create or replace function public.start_round(p_room_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.quicktap_rooms%rowtype;
  v_signal_at timestamptz;
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in anonymously before starting a round';
  end if;

  select * into v_room
  from public.quicktap_rooms
  where id = p_room_id
  for update;
  if not found or v_room.host_id <> (select auth.uid()) then
    raise exception 'Only the host can start a round';
  end if;
  if v_room.phase not in ('lobby', 'results') then
    raise exception 'A round is already in progress';
  end if;

  update public.quicktap_players
  set attempted = false, reaction_ms = null, false_start = false
  where room_id = p_room_id;

  v_signal_at := clock_timestamp()
    + make_interval(secs => 2 + floor(random() * 9)::integer);

  update public.quicktap_rooms
  set phase = 'waiting',
      round_number = round_number + 1,
      signal_at = v_signal_at,
      round_ends_at = v_signal_at + interval '5 seconds'
  where id = p_room_id;
end;
$$;

-- Remove the previous signature if this setup script is reapplied after an upgrade.
drop function if exists public.submit_attempt(uuid, integer, boolean);

create or replace function public.submit_attempt(
  p_room_id uuid,
  p_round_number integer,
  p_reaction_ms integer,
  p_false_start boolean
)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.quicktap_rooms%rowtype;
begin
  if (select auth.uid()) is null then
    raise exception 'Sign in before submitting an attempt';
  end if;
  if not private.is_quicktap_member(p_room_id) then
    raise exception 'You are not a member of this room';
  end if;

  select * into v_room
  from public.quicktap_rooms
  where id = p_room_id
  for update;
  if not found or v_room.phase <> 'waiting' then
    raise exception 'There is no active round';
  end if;
  if v_room.round_number <> p_round_number then
    raise exception 'This attempt belongs to another round';
  end if;

  if p_false_start is distinct from true then
    if p_reaction_ms is null or p_reaction_ms not between 0 and 5000 then
      raise exception 'Reaction time must be between 0 and 5000 ms';
    end if;
    if clock_timestamp() < v_room.signal_at then
      raise exception 'The signal has not started';
    end if;
    if clock_timestamp() > v_room.round_ends_at then
      raise exception 'The result window has closed';
    end if;
  end if;

  update public.quicktap_players
  set attempted = true,
      false_start = (p_false_start is true),
      reaction_ms = case when p_false_start is true then null else p_reaction_ms end
  where room_id = p_room_id
    and user_id = (select auth.uid())
    and attempted = false;

  if not found then
    raise exception 'An attempt has already been recorded';
  end if;

  if clock_timestamp() >= v_room.signal_at and not exists (
    select 1 from public.quicktap_players p
    where p.room_id = p_room_id and p.attempted = false
  ) then
    update public.quicktap_rooms set phase = 'results' where id = p_room_id;
  end if;
end;
$$;

create or replace function public.finalize_round(p_room_id uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_room public.quicktap_rooms%rowtype;
  v_now timestamptz;
begin
  if (select auth.uid()) is null or not private.is_quicktap_member(p_room_id) then
    raise exception 'You are not a member of this room';
  end if;

  select * into v_room
  from public.quicktap_rooms
  where id = p_room_id
  for update;
  v_now := clock_timestamp();
  if not found or v_room.phase <> 'waiting' then
    return;
  end if;

  if v_now >= v_room.round_ends_at
    or (v_now >= v_room.signal_at and not exists (
      select 1 from public.quicktap_players p
      where p.room_id = p_room_id and p.attempted = false
    )) then
    update public.quicktap_rooms set phase = 'results' where id = p_room_id;
  end if;
end;
$$;

revoke all on function public.create_room(text) from public, anon, authenticated;
revoke all on function public.join_room(text, text) from public, anon, authenticated;
revoke all on function public.start_round(uuid) from public, anon, authenticated;
revoke all on function public.submit_attempt(uuid, integer, integer, boolean) from public, anon, authenticated;
revoke all on function public.finalize_round(uuid) from public, anon, authenticated;
grant execute on function public.create_room(text) to authenticated;
grant execute on function public.join_room(text, text) to authenticated;
grant execute on function public.start_round(uuid) to authenticated;
grant execute on function public.submit_attempt(uuid, integer, integer, boolean) to authenticated;
grant execute on function public.finalize_round(uuid) to authenticated;

do $$
begin
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'quicktap_rooms'
  ) then
    alter publication supabase_realtime add table public.quicktap_rooms;
  end if;
  if not exists (
    select 1 from pg_publication_tables
    where pubname = 'supabase_realtime'
      and schemaname = 'public'
      and tablename = 'quicktap_players'
  ) then
    alter publication supabase_realtime add table public.quicktap_players;
  end if;
end;
$$;
