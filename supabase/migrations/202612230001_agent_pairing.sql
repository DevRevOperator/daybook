-- A browser is never an auth.users account. The code can approve a request
-- but cannot claim it. Only the two independent browser secrets can do that
-- and read reminders, respectively. All grants change atomically.
begin;

create table daybook_private.agent_sessions (
  id uuid primary key default gen_random_uuid(),
  requested_at timestamptz not null default clock_timestamp(),
  expires_at timestamptz not null default clock_timestamp() + interval '5 minutes',
  code_hash bytea unique,
  device_hash bytea unique,
  token_hash bytea unique,
  user_id uuid references auth.users(id) on delete cascade,
  label text,
  approved_at timestamptz,
  revoked_at timestamptz,
  last_read_at timestamptz,
  reads bigint not null default 0
);
alter table daybook_private.agent_sessions enable row level security;
revoke all on daybook_private.agent_sessions from public, anon, authenticated;
create index on daybook_private.agent_sessions (requested_at);

create function daybook_private.agent_owner_allowed(owner_id uuid) returns boolean
language sql stable set search_path = '' as $$
  select exists (
    select 1 from auth.users u join daybook_private.allowed_emails a on a.email = lower(u.email)
    where u.id = owner_id and u.email_confirmed_at is not null and u.deleted_at is null
      and (u.banned_until is null or u.banned_until <= now())
  );
$$;

create function daybook_private.agent_digest(secret text) returns bytea
language sql immutable strict set search_path = '' as $$
  select sha256(convert_to(secret, 'UTF8'));
$$;

-- The browser generates two 256-bit secrets. Send only digests at
-- registration. The second secret is never sent until the first read.
create function public.daybook_agent_start(device_digest text, token_digest text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare code text; deadline timestamptz;
begin
  if device_digest is null or token_digest is null or device_digest = token_digest
    or device_digest !~ '^[0-9a-f]{64}$' or token_digest !~ '^[0-9a-f]{64}$' then
    return null;
  end if;
  perform pg_advisory_xact_lock(17703653, 1);
  delete from daybook_private.agent_sessions
    where (user_id is null and expires_at <= clock_timestamp())
       or least(expires_at, revoked_at) < clock_timestamp() - interval '30 days';
  -- Bound public request storage and issuance even without an IP address.
  if (select count(*) from daybook_private.agent_sessions
      where requested_at > clock_timestamp() - interval '5 minutes') >= 60 then return null; end if;
  code := upper(left(replace(gen_random_uuid()::text, '-', ''), 12));
  insert into daybook_private.agent_sessions (code_hash, device_hash, token_hash)
    values (daybook_private.agent_digest(code), decode(device_digest, 'hex'), decode(token_digest, 'hex'))
    returning expires_at into deadline;
  perform set_config('response.headers', '[{"Cache-Control":"no-store"}]', true);
  return jsonb_build_object('code', code, 'expiresAt', deadline);
end;
$$;

create function public.daybook_agent_approve(pairing_code text, agent_name text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access();
begin
  if not daybook_private.agent_owner_allowed(owner_id)
    or agent_name is null or length(trim(agent_name)) not between 1 and 48
    or agent_name ~ '[[:cntrl:]]' or pairing_code is null or pairing_code !~ '^[A-F0-9]{12}$' then
    return false;
  end if;
  update daybook_private.agent_sessions
    set user_id = owner_id, label = trim(agent_name), approved_at = clock_timestamp(), code_hash = null
    where code_hash = daybook_private.agent_digest(pairing_code) and user_id is null
      and expires_at > clock_timestamp() and revoked_at is null;
  return found;
end;
$$;

create function public.daybook_agent_claim(device_secret text) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
begin
  if device_secret is null or device_secret !~ '^[0-9a-f]{64}$' then return false; end if;
  update daybook_private.agent_sessions s
    set device_hash = null, expires_at = approved_at + interval '30 days'
    where device_hash = daybook_private.agent_digest(device_secret)
      and approved_at is not null and expires_at > clock_timestamp() and revoked_at is null
      and daybook_private.agent_owner_allowed(s.user_id);
  return found;
end;
$$;

create function public.daybook_agent_sessions() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access();
begin
  perform set_config('response.headers', '[{"Cache-Control":"no-store"}]', true);
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'name', label, 'approvedAt', approved_at, 'expiresAt', expires_at,
    'lastReadAt', last_read_at, 'reads', reads, 'revokedAt', revoked_at,
    'pending', device_hash is not null, 'expired', expires_at <= clock_timestamp()
  ) order by approved_at desc), '[]'::jsonb)
  from daybook_private.agent_sessions where user_id = owner_id);
end;
$$;

create function public.daybook_agent_revoke(session_id uuid) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access();
begin
  update daybook_private.agent_sessions
    set revoked_at = clock_timestamp(), token_hash = null, device_hash = null
    where id = session_id and user_id = owner_id and revoked_at is null;
  return found;
end;
$$;

create function public.daybook_agent_disconnect(session_secret text) returns void
language plpgsql volatile security definer set search_path = '' as $$
begin
  if session_secret is null or session_secret !~ '^[0-9a-f]{64}$' then return; end if;
  update daybook_private.agent_sessions
    set revoked_at = clock_timestamp(), token_hash = null, device_hash = null
    where token_hash = daybook_private.agent_digest(session_secret) and revoked_at is null;
end;
$$;

-- Mirror habitStreak in model.js. Only today's scheduled habits leave
-- the database. Ignore rest days, pauses and today's unfinished check-in.
create function daybook_private.agent_habit(h jsonb, today date) returns jsonb
language plpgsql stable set search_path = '' as $$
declare d date := today; schedule jsonb; streak integer := 0; due boolean;
begin
  while d >= date '2000-01-01' loop
    select value into schedule from jsonb_array_elements(h->'schedules')
      where value->>'from' <= to_char(d, 'YYYY-MM-DD') order by value->>'from' desc limit 1;
    if schedule is null then
      if d = today then return null; end if;
      exit;
    end if;
    due := schedule->>'paused' = 'false' and (schedule->'days') @> jsonb_build_array(extract(dow from d)::integer);
    if d = today and due is not true then return null; end if;
    if due then
      if (h->'completed') ? to_char(d, 'YYYY-MM-DD') then streak := streak + 1;
      elsif d <> today then exit;
      end if;
    elsif schedule->>'paused' = 'true' then
      d := (schedule->>'from')::date;
    end if;
    d := d - 1;
  end loop;
  return jsonb_build_object('name', h->>'name', 'period', coalesce(h->>'period','other'),
    'done', (h->'completed') ? to_char(today, 'YYYY-MM-DD'), 'streak', streak);
end;
$$;

create function public.daybook_agent_read(session_secret text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  owner_id uuid; deadline timestamptz; planner jsonb; zone text; today date;
  tasks jsonb; habits jsonb;
begin
  perform set_config('response.headers', '[{"Cache-Control":"no-store"}]', true);
  if session_secret is null or session_secret !~ '^[0-9a-f]{64}$' then return null; end if;
  -- Lock the grant, serialize with revocation and recheck owner eligibility
  -- on every read. An unclaimed token is never valid, even after approval.
  update daybook_private.agent_sessions s set last_read_at = clock_timestamp(), reads = reads + 1
    where token_hash = daybook_private.agent_digest(session_secret)
      and device_hash is null and approved_at is not null and revoked_at is null
      and expires_at > clock_timestamp()
      and daybook_private.agent_owner_allowed(s.user_id)
    returning user_id, expires_at into owner_id, deadline;
  if not found then return null; end if;
  select data into planner from public.daybook_planners where user_id = owner_id;
  if planner is null then return null; end if;
  zone := coalesce(planner #>> '{settings,timeZone}', 'UTC');
  today := timezone(zone, clock_timestamp())::date;

  -- Explicit field allowlist. Never return a task, habit or planner object.
  select coalesce(jsonb_agg(jsonb_build_object('title', t->>'title', 'date', t->>'date')
    order by t->>'date', pos), '[]'::jsonb) into tasks
    from jsonb_array_elements(planner->'tasks') with ordinality as items(t, pos)
    where t->>'completed' = 'false' and coalesce(t->>'skipped','false') = 'false'
      and t->>'date' between '2000-01-01' and to_char(today + 7, 'YYYY-MM-DD');
  select coalesce(jsonb_agg(item order by pos) filter (where item is not null), '[]'::jsonb)
    into habits from (
      select daybook_private.agent_habit(h, today) as item, pos
      from jsonb_array_elements(planner->'habits') with ordinality as items(h, pos) offset 0
    ) due;
  return jsonb_build_object('today', to_char(today,'YYYY-MM-DD'), 'timeZone', zone,
    'expiresAt', deadline, 'tasks', tasks, 'habits', habits);
end;
$$;

revoke all on function daybook_private.agent_digest(text), daybook_private.agent_habit(jsonb,date),
  daybook_private.agent_owner_allowed(uuid),
  public.daybook_agent_start(text,text), public.daybook_agent_claim(text),
  public.daybook_agent_read(text), public.daybook_agent_disconnect(text),
  public.daybook_agent_approve(text,text), public.daybook_agent_sessions(), public.daybook_agent_revoke(uuid)
  from public, anon, authenticated;
grant execute on function public.daybook_agent_start(text,text), public.daybook_agent_claim(text),
  public.daybook_agent_read(text), public.daybook_agent_disconnect(text) to anon;
grant execute on function public.daybook_agent_approve(text,text), public.daybook_agent_sessions(),
  public.daybook_agent_revoke(uuid) to authenticated;
notify pgrst, 'reload schema';
commit;
