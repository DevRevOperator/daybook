-- Stage 2. One transaction. Keep the original table as a recovery copy,
-- verify exact equality, then redirect the existing owner and agent RPCs.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '45s';
set local datestyle = 'ISO, MDY';

-- No writes between copying and comparing. Lock grants first, matching the
-- agent write order. No agent credentials, settings or timestamps are changed.
lock table daybook_private.agent_sessions in share mode;
lock table public.daybook_planners in access exclusive mode;
lock table public.daybook_backups in access exclusive mode;

do $preflight$
begin
  if exists(select from daybook.user_preferences) or to_regclass('daybook.migration_source') is not null then
    raise exception 'Unexpected target state. No migration performed.';
  end if;
  if exists(select from pg_publication_tables where schemaname='daybook'
    or (schemaname='public' and tablename in ('daybook_planners','daybook_backups'))) then
    raise exception 'Review existing publications before migrating.';
  end if;
  -- Only transaction-local fingerprints. No credentials or planner rows are
  -- copied to a client, written to a query result or sent to a log.
  perform set_config('daybook.grants_before',(
    select encode(sha256(convert_to(coalesce(jsonb_agg(s order by id)::text,'[]'),'UTF8')),'hex')
      from daybook_private.agent_sessions s),true);
  perform set_config('daybook.backups_before',(
    select encode(sha256(convert_to(coalesce(string_agg(
      encode(sha256(convert_to(to_jsonb(b)::text,'UTF8')),'hex'),'' order by id),''),'UTF8')),'hex')
      from public.daybook_backups b),true);
end;
$preflight$;

alter table public.daybook_planners set schema daybook;
alter table daybook.daybook_planners rename to migration_source;
revoke all on daybook.migration_source from public, anon, authenticated;
alter table daybook.migration_source enable row level security;

-- Only the revision and timing live in the public header. A change to any
-- collection advances it exactly once, even when several records are affected.
create table public.daybook_planners (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 0 check(revision>=0),
  updated_at timestamptz not null default now(),
  document_bytes bigint not null default 0 check(document_bytes between 0 and 26214400)
);
alter table public.daybook_planners enable row level security;
revoke all on public.daybook_planners from public, anon, authenticated;
grant select on public.daybook_planners to authenticated;
create or replace function public.daybook_is_allowed() returns boolean
language sql stable security definer set search_path = '' as $$
  select daybook_private.agent_owner_allowed(auth.uid());
$$;
create policy planner_owner_read on public.daybook_planners for select to authenticated
  using (user_id = (select auth.uid()) and (select public.daybook_is_allowed()));

alter table public.daybook_backups add column content_digest bytea;
-- A block, the references to it and the parent snapshot all belong to the
-- same account, including when different accounts have identical content.
create unique index daybook_backups_per_owner on public.daybook_backups(user_id,id);
alter table daybook.backup_parts add foreign key(user_id,backup_id)
  references public.daybook_backups(user_id,id) on delete cascade;
do $backfill$
declare source record;
begin
  for source in select * from daybook.migration_source loop
    if source.data is null then raise exception 'Empty source planner. Review before continuing.'; end if;
    perform daybook.store_document(source.user_id,source.data);
    insert into public.daybook_planners(user_id,revision,updated_at,document_bytes)
      values(source.user_id,source.revision,source.updated_at,octet_length(source.data::text));
  end loop;
  if exists(select from daybook.migration_source s full join public.daybook_planners p using(user_id)
    where s.revision is distinct from p.revision or s.updated_at is distinct from p.updated_at
      or s.data is distinct from daybook.document(p.user_id)) then
    raise exception 'Source and reconstructed planners differ. Migration aborted.';
  end if;
end;
$backfill$;

-- Backups from before cutover contain full documents and need no conversion.
-- A new backup stores the header and ordered references to immutable blocks.
create function daybook.snapshot(owner_id uuid, snapshot_id bigint) returns jsonb
language plpgsql stable set search_path = '' as $$
declare saved public.daybook_backups; doc jsonb;
begin
  select * into saved from public.daybook_backups where user_id=owner_id and id=snapshot_id;
  if not found then raise exception 'Backup not found.' using errcode='42501'; end if;
  if saved.content_digest is null then return saved.data; end if;
  select saved.data || coalesce(jsonb_object_agg(section_name,items),'{}') into doc from (
    select p.section_name,jsonb_agg(e.value order by p.position,e.ordinality) as items
      from daybook.backup_parts p join daybook.backup_blocks b on b.user_id=p.user_id and b.id=p.block_id
      cross join lateral jsonb_array_elements(b.content) with ordinality e
      where p.user_id=owner_id and p.backup_id=snapshot_id group by p.section_name
  ) sections;
  if sha256(convert_to(doc::text,'UTF8')) is distinct from saved.content_digest then
    raise exception 'Backup failed integrity verification.';
  end if;
  return doc;
end;
$$;

create function daybook.save_snapshot(owner_id uuid, version bigint, doc jsonb, label text, day_key date)
returns void language plpgsql set search_path = '' as $$
declare
  shell jsonb := doc; section text; saved_id bigint; block record;
  fingerprint_value bytea; ref bigint;
begin
  foreach section in array array['groups','lists','tasks','rules','habits'] loop
    if doc ? section then shell := jsonb_set(shell,array[section],'[]'); end if;
  end loop;
  insert into public.daybook_backups(user_id,revision,data,reason,daily_key,content_digest)
    values (owner_id,version,shell,label,day_key,sha256(convert_to(doc::text,'UTF8'))) returning id into saved_id;

  for block in
    select key as section_name, ((i.ordinality-1)/case when key='habits' then 1 else 64 end)::integer as pos,
      jsonb_agg(i.value order by i.ordinality) as items
    from jsonb_each(doc) d
    cross join lateral jsonb_array_elements(case when key in ('groups','lists','tasks','rules','habits')
      then d.value else '[]'::jsonb end) with ordinality i
    group by 1,2
  loop
    fingerprint_value := sha256(convert_to(block.items::text,'UTF8'));
    select id into ref from daybook.backup_blocks where user_id=owner_id and fingerprint=fingerprint_value;
    if not found then
      insert into daybook.backup_blocks(user_id,fingerprint,content)
        values (owner_id,fingerprint_value,block.items) returning id into ref;
    end if;
    insert into daybook.backup_parts values(owner_id,saved_id,block.section_name,block.pos,ref);
  end loop;
  if daybook.snapshot(owner_id,saved_id) is distinct from doc then
    raise exception 'Recovery point differs from source. Change aborted.'; end if;
end;
$$;

-- Caller holds the owner's revision lock. Fast path skips all backup work
-- after the first edit each UTC day. Imports always get a recovery point.
create function daybook.backup_if_needed(owner_id uuid, version bigint, importing boolean default false)
returns void language plpgsql set search_path = '' as $$
declare day_key date := (now() at time zone 'UTC')::date; daily boolean; doc jsonb;
begin
  daily := not exists(select from public.daybook_backups where user_id=owner_id and daily_key=day_key);
  if not daily and not importing then return; end if;
  doc := daybook.document(owner_id,true);
  if doc is null then return; end if;
  if daily then perform daybook.save_snapshot(owner_id,version,doc,'daily',day_key); end if;
  if importing then perform daybook.save_snapshot(owner_id,version,doc,'before-import',null); end if;

  delete from public.daybook_backups where user_id=owner_id and id in
    (select id from public.daybook_backups where user_id=owner_id and reason='daily' order by daily_key desc offset 30);
  delete from public.daybook_backups where user_id=owner_id and id in
    (select id from public.daybook_backups where user_id=owner_id and reason='before-import' order by id desc offset 20);
  delete from daybook.backup_blocks b where b.user_id=owner_id and not exists
    (select from daybook.backup_parts p where p.user_id=b.user_id and p.block_id=b.id);
end;
$$;

-- Stable reads see one snapshot of the revision and all related tables.
create or replace function public.daybook_load() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access(); version bigint;
begin
  select revision into version from public.daybook_planners where user_id=owner_id;
  return jsonb_build_object('revision',coalesce(version,0),'state',daybook.document(owner_id));
end;
$$;

create function public.daybook_poll(known_revision bigint default null, known_owner uuid default null) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access(); version bigint;
begin
  select revision into version from public.daybook_planners where user_id=owner_id;
  if version=known_revision and known_owner=owner_id then
    return jsonb_build_object('revision',version,'unchanged',true);
  end if;
  return public.daybook_load() || jsonb_build_object('owner',owner_id);
end;
$$;

create function public.daybook_export() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access(); version bigint;
begin
  select revision into version from public.daybook_planners where user_id=owner_id;
  return jsonb_build_object('revision',coalesce(version,0),'state',daybook.document(owner_id,true));
end;
$$;

create function public.daybook_usage() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access();
begin
  -- Only this owner's payload sizes, never cluster-wide or other users' data.
  return jsonb_build_object(
    'plannerBytes',coalesce((select document_bytes from public.daybook_planners where user_id=owner_id),0),
    'snapshotBytes',coalesce((select sum(pg_column_size(data)) from public.daybook_backups where user_id=owner_id),0) +
      coalesce((select sum(pg_column_size(content)) from daybook.backup_blocks where user_id=owner_id),0) +
      coalesce((select pg_column_size(data) from daybook.migration_source where user_id=owner_id),0),
    'snapshots',(select count(*) from public.daybook_backups where user_id=owner_id) +
      (select count(*) from daybook.migration_source where user_id=owner_id)
  );
end;
$$;

create or replace function public.daybook_list_backups() returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access();
begin
  return (select coalesce(jsonb_agg(x order by x.id desc),'[]') from (
    (select id,revision,reason,created_at from public.daybook_backups where user_id=owner_id order by id desc limit 50)
    union all select 0,revision,'before-relational',updated_at from daybook.migration_source where user_id=owner_id
  ) x);
end;
$$;

create or replace function public.daybook_get_backup(backup_id bigint) returns jsonb
language plpgsql stable security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access(); result jsonb;
begin
  if backup_id=0 then
    select jsonb_build_object('revision',revision,'state',data,'exportedAt',updated_at)
      into result from daybook.migration_source where user_id=owner_id;
  else
    select jsonb_build_object('revision',revision,'state',daybook.snapshot(owner_id,id),'exportedAt',created_at)
      into result from public.daybook_backups where user_id=owner_id and id=backup_id;
  end if;
  if result is null then raise exception 'Backup not found.' using errcode='42501'; end if;
  return result;
end;
$$;

create or replace function public.daybook_save(expected_revision bigint, next_state jsonb, reason text default 'edit') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access(); version bigint; stored jsonb;
begin
  if reason is null or reason not in ('edit','maintenance','before-import') then
    raise exception 'Invalid save reason.' using errcode='22023';
  end if;
  if expected_revision=0 then
    insert into public.daybook_planners(user_id) values(owner_id) on conflict do nothing;
  end if;
  select revision into version from public.daybook_planners where user_id=owner_id for update;
  if version is null or version is distinct from expected_revision then
    return public.daybook_load() || '{"conflict":true}'::jsonb;
  end if;
  perform daybook.backup_if_needed(owner_id,version,reason='before-import');
  stored := daybook.store_document(owner_id,next_state,reason='before-import');
  update public.daybook_planners set revision=revision+1,updated_at=clock_timestamp(),document_bytes=octet_length(stored::text)
    where user_id=owner_id returning revision into version;
  return jsonb_build_object('revision',version,'state',stored);
end;
$$;

-- The revision lock is short on ordinary writes: one entity is read and
-- updated. Full-document saves and old clients share the same revision clock.
create function daybook.bump(owner_id uuid, delta bigint) returns bigint
language plpgsql set search_path = '' as $$
declare version bigint; size_now bigint;
begin
  update public.daybook_planners set revision=revision+1,updated_at=clock_timestamp(),
    document_bytes=document_bytes+delta where user_id=owner_id returning revision,document_bytes into strict version,size_now;
  if size_now > 26214400 then raise exception 'Planner exceeds 25 MiB.' using errcode='22023'; end if;
  return version;
end;
$$;

create or replace function public.daybook_capture(capture_id text, capture_title text, capture_notes text default '') returns jsonb
language plpgsql security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access(); version bigint; existing jsonb; task jsonb; pos integer;
begin
  if capture_id is null or capture_id !~* '^capture-[a-f0-9-]{36}$'
    or capture_title is null or length(trim(capture_title)) not between 1 and 1000
    or capture_notes is null or length(capture_notes)>50000 then
    raise exception 'A task needs 1–1,000 characters and valid notes.';
  end if;
  select revision into version from public.daybook_planners where user_id=owner_id for update;
  if not found then raise exception 'Open your planner before capturing a task.'; end if;
  select item into existing from daybook.task_documents where user_id=owner_id and id=capture_id;
  if existing is not null then
    if existing->>'title' is distinct from trim(capture_title) or existing->>'notes' is distinct from capture_notes then
      raise exception 'This capture has already been saved with different text. Find it in your planner.';
    end if;
    return public.daybook_load() || jsonb_build_object('created',false,'taskId',capture_id);
  end if;
  select coalesce(max(position),0)+1 into pos from daybook.tasks where user_id=owner_id;
  if pos>100000 then raise exception 'Planner task limit reached.'; end if;
  task := jsonb_build_object('id',capture_id,'title',trim(capture_title),'notes',capture_notes,
    'date',null,'listId',null,'completed',false,'completedAt',null,'color','',
    'order',extract(epoch from clock_timestamp())*1000,'dayOrder',pos-1,
    'listOrder',pos-1,'ruleId',null,'occurrenceDate',null,
    'createdAt',to_char(now() at time zone 'UTC','YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'));
  perform daybook.backup_if_needed(owner_id,version);
  perform daybook.put_tasks(owner_id,jsonb_build_array(task),pos);
  perform daybook.bump(owner_id,octet_length(task::text) + case when pos>1 then 2 else 0 end);
  return public.daybook_load() || jsonb_build_object('created',true,'taskId',capture_id);
end;
$$;

-- A client never supplies the owner of a row. Every lookup uses the caller
-- from check_access() or the owner of a currently approved, locked pairing.
create function daybook.item_at(owner_id uuid, kind text, item_id text)
returns table(item jsonb, pos integer) language sql stable set search_path = '' as $$
  select t.item,t.position from daybook.task_documents t
    where kind='tasks' and t.user_id=owner_id and t.id=item_id
  union all
  select daybook.habit_item(h,true,true),h.position from daybook.habits h
    where kind='habits' and h.user_id=owner_id and h.id=item_id;
$$;

create function daybook.next_position(owner_id uuid, kind text) returns integer
language sql stable set search_path = '' as $$
  select 1+coalesce(case kind
    when 'tasks' then (select max(position) from daybook.tasks where user_id=owner_id)
    when 'habits' then (select max(position) from daybook.habits where user_id=owner_id)
  end,0);
$$;

-- The caller holds the revision lock and has validated the proposed change.
-- Check that the one edited row reassembles exactly. Record its byte delta
-- without building or transferring the rest of the planner.
create function daybook.write_item(owner_id uuid, version bigint, kind text, previous jsonb, proposed jsonb,
  ord integer, today date, log_day date default null) returns bigint
language plpgsql set search_path = '' as $$
declare actual jsonb; delta bigint; iso text := to_char(log_day,'YYYY-MM-DD');
begin
  if previous=proposed then return version; end if;
  if kind not in ('tasks','habits') or ord not between 1 and (case kind when 'tasks' then 100000 else 1000 end) then
    raise exception 'Invalid collection or position.' using errcode='22023';
  end if;
  perform daybook.backup_if_needed(owner_id,version);
  if log_day is not null then
    perform daybook.set_log(owner_id,proposed->>'id',log_day,(proposed->'completed') ? iso,
      (proposed #>> array['measurement','values',iso])::numeric);
  else
    perform daybook.put_item(owner_id,kind,proposed,ord,today);
  end if;
  select i.item into actual from daybook.item_at(owner_id,kind,proposed->>'id') i;
  if actual is distinct from proposed then
    raise exception 'Change failed lossless reconstruction, nothing saved.' using errcode='22023';
  end if;
  delta := octet_length(actual::text) - coalesce(octet_length(previous::text),0);
  if previous is null then
    if ord>1 then delta := delta+2; end if;
    if kind='habits' then
      update daybook.user_preferences set has_habits=true where user_id=owner_id and not has_habits;
      if found then delta := delta+octet_length(', "habits": []'); end if;
    end if;
  end if;
  return daybook.bump(owner_id,delta);
end;
$$;

-- The owner check also binds the in-memory cache to the signed-in account.
-- A stale browser gets the newest state before it can overwrite another save.
create function public.daybook_apply(expected_owner uuid, expected_revision bigint, changes jsonb) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := daybook_private.check_access(); version bigint; today date;
  kind text := changes->>'kind'; proposed jsonb := changes->'item'; previous jsonb;
  ord integer; log_day date; iso text; done boolean; reading jsonb;
begin
  if expected_owner is distinct from owner_id then
    raise exception 'The signed-in account changed.' using errcode='42501';
  end if;
  if kind='planner' then
    return public.daybook_save(expected_revision,changes->'state',changes->>'reason');
  end if;
  select p.revision,timezone(coalesce(u.settings->>'timeZone','UTC'),clock_timestamp())::date
    into version,today from public.daybook_planners p join daybook.user_preferences u using(user_id)
    where p.user_id=owner_id for update of p;
  if not found or version is distinct from expected_revision then
    return public.daybook_load() || '{"conflict":true}'::jsonb;
  end if;
  if kind='log' then
    kind := 'habits';
    select i.item,i.pos into previous,ord from daybook.item_at(owner_id,kind,changes->>'id') i;
    log_day := daybook_private.agent_date(changes->'day');
    iso := changes->>'day';
    reading := changes->'amount';
    if previous is null or log_day>today or daybook_private.agent_habit(previous,log_day) is null
      or jsonb_typeof(changes->'done') is distinct from 'boolean'
      or reading is null or jsonb_typeof(reading) not in ('number','null')
      or (reading <> 'null'::jsonb and ((previous#>'{measurement,values}') is null
        or reading::numeric not between 0 and 999999999)) then
      raise exception 'Invalid habit entry.' using errcode='22023';
    end if;
    done := (changes->>'done')::boolean;
    proposed := previous;
    if done <> ((previous->'completed') ? iso) then
      proposed := jsonb_set(proposed,'{completed}',case when done then previous->'completed' || jsonb_build_array(iso)
        else (previous->'completed') - iso end);
    end if;
    if reading='null'::jsonb then proposed := proposed #- array['measurement','values',iso];
    else proposed := jsonb_set(proposed,array['measurement','values',iso],reading); end if;
  elsif kind in ('tasks','habits') and jsonb_typeof(proposed)='object' then
    select i.item,i.pos into previous,ord from daybook.item_at(owner_id,kind,proposed->>'id') i;
    if not found then ord := daybook.next_position(owner_id,kind); end if;
    if ord is distinct from (changes->>'position')::integer then
      raise exception 'Item moved. Refresh before saving.' using errcode='22023';
    end if;
  else
    raise exception 'Invalid planner change.' using errcode='22023';
  end if;
  version := daybook.write_item(owner_id,version,kind,previous,proposed,ord,today,log_day);
  return jsonb_build_object('revision',version);
end;
$$;

create function daybook.agent_feed(session_secret text, known_revision bigint, known_day text, known_measuring boolean) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare
  owner_id uuid; deadline timestamptz; habit_data jsonb; zone text; today date;
  tasks jsonb; habits jsonb; result jsonb; editing boolean; measuring boolean; version bigint;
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
    returning user_id, expires_at, can_edit, can_measure into owner_id, deadline, editing, measuring;
  if not found then return null; end if;
  select p.revision,coalesce(u.settings->>'timeZone','UTC') into version,zone
    from public.daybook_planners p join daybook.user_preferences u using(user_id)
    where p.user_id=owner_id for share of p;
  if not found or deadline <= clock_timestamp() then return null; end if;
  today := timezone(zone, clock_timestamp())::date;
  -- Only editors already have a revision. Always revalidate the token,
  -- approval, permissions and date, including on a lightweight refresh.
  if editing and version=known_revision and known_day=to_char(today,'YYYY-MM-DD')
     and known_measuring=measuring then return '{"unchanged":true}'::jsonb; end if;

  -- Project only open, dated tasks. No private fields enter the habit feed.
  select coalesce(jsonb_agg(jsonb_build_object('title',title,'date',scheduled_on)
    order by scheduled_on,position),'[]') into tasks from daybook.tasks
    where user_id=owner_id and not completed and not skipped
      and scheduled_on between date '2000-01-01' and today+7;
  select coalesce(jsonb_agg(daybook.habit_item(h,false,measuring) order by h.position),'[]')
    into habit_data from daybook.habits h where h.user_id=owner_id;
  select coalesce(jsonb_agg(item order by pos) filter (where item is not null), '[]'::jsonb)
    into habits from (
      select daybook_private.agent_habit(h, today) ||
        case when editing then jsonb_build_object('id',h->>'id')
             when measuring then daybook_private.agent_measurement(h, today)
             else '{}'::jsonb end as item, pos
      from jsonb_array_elements(habit_data) with ordinality as items(h, pos) offset 0
    ) due;
  result := jsonb_build_object('today', to_char(today,'YYYY-MM-DD'), 'timeZone', zone,
    'expiresAt', deadline, 'tasks', tasks, 'habits', habits);
  if measuring then result := result || '{"canMeasure":true}'::jsonb; end if;
  if not editing then return result; end if;
  -- Stable identifiers are only returned to editors. Do not pass through
  -- planner objects, task notes, habit notes, lists or check-in history.
  -- Editors get a single summary per active habit beside its edit controls.
  return result || jsonb_build_object('editing', jsonb_build_object(
    'revision', version,
    'tasks', (select coalesce(jsonb_agg(jsonb_build_object(
      'id',id,'title',title,'date',scheduled_on,'recurring',rule_id is not null)
      order by scheduled_on,position),'[]') from daybook.tasks
      where user_id=owner_id and not completed and not skipped
        and scheduled_on between date '2000-01-01' and date '2100-12-31'),
    'habits', (select coalesce(jsonb_agg(jsonb_build_object(
      'id', h->>'id', 'name', h->>'name', 'period', coalesce(h->>'period','other'),
      'days', h #> '{schedules,-1,days}', 'effective', h #>> '{schedules,-1,from}',
      'dueToday', daybook_private.agent_habit(h, today) is not null,
      'doneToday', (h->'completed') ? to_char(today,'YYYY-MM-DD')) ||
      case when measuring then daybook_private.agent_measurement(h, today) else '{}'::jsonb end
      order by pos), '[]'::jsonb)
      from jsonb_array_elements(habit_data) with ordinality a(h, pos)
      where daybook_private.editable_habit(h))
  ));
end;
$$;

create or replace function public.daybook_agent_read(session_secret text) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select daybook.agent_feed(session_secret,null,null,null);
$$;

create function public.daybook_agent_poll(session_secret text, known_revision bigint, known_day text, known_measuring boolean)
returns jsonb language sql volatile security definer set search_path = '' as $$
  select daybook.agent_feed(session_secret,known_revision,known_day,known_measuring);
$$;

-- One authenticated browser operation per request. Lock the session before
-- the planner, so revocation and permission changes serialize with every edit.
create or replace function public.daybook_agent_change(
  session_secret text, expected_revision bigint, planner_day text, command text, fields jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  grant_row daybook_private.agent_sessions;
  original public.daybook_planners;
  zone text; previous jsonb; item jsonb; collection text; pos integer; allowed text[];
  today date; target date; effective date; iso text; label text; period text;
  days jsonb; schedules jsonb; checked boolean; created boolean; task boolean;
  new_id text := gen_random_uuid()::text;
  stamp timestamptz := clock_timestamp();
  sequence_no bigint := floor(extract(epoch from stamp)*1000);
  invalid constant jsonb := '{"error":"invalid"}';
  denied constant jsonb := '{"error":"denied"}';
  stale constant jsonb := '{"error":"stale"}';
begin
  perform set_config('response.headers', '[{"Cache-Control":"no-store"}]', true);
  if session_secret is null or session_secret !~ '^[0-9a-f]{64}$' then return denied; end if;
  select * into grant_row from daybook_private.agent_sessions s
    where s.token_hash = daybook_private.agent_digest(session_secret) and s.can_edit
      and s.device_hash is null and s.approved_at is not null and s.revoked_at is null
      and s.expires_at > clock_timestamp() and daybook_private.agent_owner_allowed(s.user_id)
    for update;
  if not found then return denied; end if;
  if command = 'log_habit_value' and not grant_row.can_measure then return denied; end if;
  select * into original from public.daybook_planners where user_id = grant_row.user_id for update;
  if not found or grant_row.expires_at <= clock_timestamp() then return denied; end if;
  select coalesce(settings->>'timeZone','UTC') into zone from daybook.user_preferences where user_id=grant_row.user_id;
  if not found then return denied; end if;
  today := timezone(zone, clock_timestamp())::date;
  iso := to_char(today, 'YYYY-MM-DD');
  if expected_revision is distinct from original.revision or planner_day is distinct from iso then return stale; end if;

  -- Only explicitly supported fields can cross the permission boundary.
  allowed := case command
    when 'create_task' then array['title','date']
    when 'edit_task' then array['id','title','date','completed']
    when 'create_habit' then array['name','period','days','start']
    when 'edit_habit' then array['id','name','period','days']
    when 'check_habit' then array['id','done']
    when 'log_habit_value' then array['id','unit','value']
  end;
  if allowed is null or jsonb_typeof(fields) is distinct from 'object' or octet_length(fields::text) > 10000
    then return invalid; end if;
  if not (fields ?& allowed) or fields - allowed <> '{}'::jsonb then return invalid; end if;

  task := command in ('edit_task','create_task');
  created := command in ('create_task','create_habit');
  collection := case when task then 'tasks' else 'habits' end;
  if created then
    pos := daybook.next_position(grant_row.user_id,collection);
    if (task and pos > 100000) or (not task and pos > 1000) then return invalid; end if;
  else
    if jsonb_typeof(fields->'id') is distinct from 'string' then return invalid; end if;
    select i.item,i.pos into item,pos from daybook.item_at(grant_row.user_id,collection,fields->>'id') i;
    if not found or (task and daybook_private.editable_task(item) is not true)
      or (not task and daybook_private.editable_habit(item) is not true) then return stale; end if;
    previous := item;
  end if;

  if task then
    label := daybook_private.agent_label(fields->'title',1000);
    target := daybook_private.agent_date(fields->'date');
    if target < today and (created or fields->>'date' is distinct from item->>'date') then return invalid; end if;
    if created then
      item := jsonb_build_object('id',new_id,'notes','','listId',null,'completed',false,
        'completedAt',null,'color','','order',sequence_no,'dayOrder',sequence_no,'listOrder',sequence_no,
        'ruleId',null,'occurrenceDate',null,'createdAt',stamp);
    else
      if jsonb_typeof(fields->'completed') is distinct from 'boolean' then return invalid; end if;
      if fields->'completed' = 'true'::jsonb then
        item := item || jsonb_build_object('completed',true,'completedAt',stamp);
      end if;
    end if;
    item := item || jsonb_build_object('title',label,'date',to_char(target,'YYYY-MM-DD'));
  elsif command = 'log_habit_value' then
    -- Absolute total, never an increment. The server chooses the only writable
    -- date. No clearing, unit/goal changes, historical writes or implicit check-in.
    if daybook_private.agent_habit(item,today) is null
      or item #> '{measurement,enabled}' is distinct from 'true'::jsonb
      or jsonb_typeof(item #> '{measurement,values}') is distinct from 'object'
      or jsonb_typeof(fields->'unit') is distinct from 'string'
      or fields->'unit' is distinct from item #> '{measurement,unit}'
      or jsonb_typeof(fields->'value') is distinct from 'number'
      or (fields->>'value')::numeric not between 0 and 999999999 then return invalid; end if;
    item := jsonb_set(item, array['measurement','values',iso], fields->'value');
  elsif command = 'check_habit' then
    if jsonb_typeof(fields->'done') is distinct from 'boolean'
      or daybook_private.agent_habit(item,today) is null then return invalid; end if;
    checked := fields->'done' = 'true'::jsonb;
    if checked <> ((item->'completed') ? iso) then
      item := jsonb_set(item,'{completed}',case when checked then (item->'completed') || jsonb_build_array(iso)
        else (item->'completed') - iso end);
    end if;
  else
    label := daybook_private.agent_label(fields->'name',120);
    period := fields->>'period';
    days := fields->'days';
    if period is null or period not in ('morning','afternoon','evening','night','other')
      or jsonb_typeof(days) is distinct from 'array' then return invalid; end if;
    if jsonb_array_length(days) not between 1 and 7 or exists (
      select 1 from jsonb_array_elements(days) where jsonb_typeof(value) <> 'number' or value::text !~ '^[0-6]$')
      or (select count(distinct value) from jsonb_array_elements(days)) <> jsonb_array_length(days)
      then return invalid; end if;
    if created then
      effective := daybook_private.agent_date(fields->'start');
      if effective < today then return invalid; end if;
      item := jsonb_build_object('id',new_id,'completed','[]'::jsonb);
      schedules := '[]'::jsonb;
    elsif not (item #> '{schedules,-1,days}' @> days and days @> (item #> '{schedules,-1,days}')) then
      -- Same as changeHabitSchedule. Preserve every previous check-in and
      -- never change today's schedule after a completion.
      effective := greatest((item #>> '{schedules,0,from}')::date,
        today + case when (item->'completed') ? iso then 1 else 0 end);
      select coalesce(jsonb_agg(value order by ordinality),'[]'::jsonb) into schedules
        from jsonb_array_elements(item->'schedules') with ordinality where (value->>'from')::date < effective;
    end if;
    if effective is not null then
      schedules := schedules || jsonb_build_array(jsonb_build_object('from',to_char(effective,'YYYY-MM-DD'),
        'days',days,'paused',false));
      item := item || jsonb_build_object('schedules',schedules);
    end if;
    item := item || jsonb_build_object('name',label,'period',period);
  end if;
  if previous=item then return jsonb_build_object('ok',true,'unchanged',true); end if;
  if grant_row.expires_at <= clock_timestamp() then return denied; end if;
  if timezone(zone,clock_timestamp())::date <> today then return stale; end if;
  perform daybook.write_item(grant_row.user_id,original.revision,collection,previous,item,pos,today,
    case when command in ('check_habit','log_habit_value') then today end);
  update daybook_private.agent_sessions set writes=writes+1, last_command=command, last_write_at=clock_timestamp()
    where id=grant_row.id;
  return jsonb_build_object('ok',true);
exception when data_exception or integrity_constraint_violation then return invalid;
end;
$$;


-- Default privileges differ between Postgres installs. Client roles get no
-- private tables, sequences, views or functions, even through PUBLIC.
revoke all on all tables in schema daybook from public, anon, authenticated;
revoke all on all sequences in schema daybook from public, anon, authenticated;
revoke all on all functions in schema daybook from public, anon, authenticated;

revoke all on function public.daybook_poll(bigint,uuid), public.daybook_export(), public.daybook_usage(),
  public.daybook_apply(uuid,bigint,jsonb), public.daybook_agent_poll(text,bigint,text,boolean)
  from public, anon, authenticated;
grant execute on function public.daybook_poll(bigint,uuid), public.daybook_export(), public.daybook_usage(),
  public.daybook_apply(uuid,bigint,jsonb) to authenticated;
grant execute on function public.daybook_agent_poll(text,bigint,text,boolean) to anon;

do $verify$
declare role_name text; api record; agent_call boolean;
begin
  if current_setting('daybook.grants_before') is distinct from (
      select encode(sha256(convert_to(coalesce(jsonb_agg(s order by id)::text,'[]'),'UTF8')),'hex')
        from daybook_private.agent_sessions s)
    or current_setting('daybook.backups_before') is distinct from (
      select encode(sha256(convert_to(coalesce(string_agg(
        encode(sha256(convert_to((to_jsonb(b)-'content_digest')::text,'UTF8')),'hex'),'' order by id),''),'UTF8')),'hex')
        from public.daybook_backups b)
    or exists (select from public.daybook_backups b where content_digest is not null
        or daybook.snapshot(b.user_id,b.id) is distinct from b.data) then
    raise exception 'Existing backups or agent grants differ. Migration aborted.';
  end if;
  foreach role_name in array array['anon','authenticated'] loop
    if has_schema_privilege(role_name,'daybook','usage,create')
      or has_schema_privilege(role_name,'daybook_private','usage,create')
      or exists (select from pg_class c where c.relnamespace='daybook'::regnamespace and c.relkind in ('r','v')
        and ((c.relkind='r' and not c.relrowsecurity)
          or has_table_privilege(role_name,c.oid,'select,insert,update,delete,truncate,references,trigger')))
      or exists (select from pg_proc p where p.pronamespace='daybook'::regnamespace
        and has_function_privilege(role_name,p.oid,'execute'))
      or exists (select from pg_class c where c.relnamespace='public'::regnamespace
        and c.relname in ('daybook_planners','daybook_backups')
        and (not c.relrowsecurity or has_table_privilege(role_name,c.oid,'insert,update,delete,truncate')
          or (role_name='anon' and has_table_privilege(role_name,c.oid,'select')))) then
      raise exception 'Unexpected client privileges. Migration aborted.';
    end if;
  end loop;
  for api in select oid,proname,prosecdef from pg_proc
      where pronamespace='public'::regnamespace and starts_with(proname,'daybook_') loop
    agent_call := api.proname in ('daybook_agent_start','daybook_agent_claim','daybook_agent_read',
      'daybook_agent_poll','daybook_agent_change','daybook_agent_disconnect');
    if not api.prosecdef or has_function_privilege('anon',api.oid,'execute') <> agent_call
       or has_function_privilege('authenticated',api.oid,'execute') = agent_call then
      raise exception 'Unexpected access to %. Migration aborted.',api.proname;
    end if;
  end loop;
end;
$verify$;

notify pgrst, 'reload schema';
commit;
