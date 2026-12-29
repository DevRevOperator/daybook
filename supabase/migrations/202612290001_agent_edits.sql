-- Additive and opt-in. No existing or future pairing is upgraded by this migration.
begin;

alter table daybook_private.agent_sessions
  add column can_edit boolean not null default false,
  add column writes bigint not null default 0,
  add column last_write_at timestamptz,
  add column last_command text;

create function public.daybook_agent_set_editing(session_id uuid, enabled boolean) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access();
begin
  if enabled is null or not daybook_private.agent_owner_allowed(owner_id) then return false; end if;
  update daybook_private.agent_sessions
    set can_edit = enabled
    where user_id = owner_id and id = session_id and token_hash is not null and device_hash is null
      and approved_at is not null and revoked_at is null and expires_at > clock_timestamp();
  return found;
end;
$$;

create function daybook_private.editable_task(item jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select item->>'completed' = 'false' and coalesce(item->>'skipped','false') = 'false'
    and (item->>'date') between '2000-01-01' and '2100-12-31';
$$;

create function daybook_private.editable_habit(item jsonb) returns boolean
language sql immutable set search_path = '' as $$
  select item #>> '{schedules,-1,paused}' = 'false';
$$;

create or replace function public.daybook_agent_sessions() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access();
begin
  perform set_config('response.headers', '[{"Cache-Control":"no-store"}]', true);
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'name', label, 'approvedAt', approved_at, 'expiresAt', expires_at,
    'lastReadAt', last_read_at, 'reads', reads, 'revokedAt', revoked_at,
    'canEdit', can_edit, 'writes', writes, 'lastWriteAt', last_write_at, 'lastCommand', last_command,
    'pending', device_hash is not null, 'expired', expires_at <= clock_timestamp()
  ) order by approved_at desc), '[]'::jsonb)
  from daybook_private.agent_sessions where user_id = owner_id);
end;
$$;

create or replace function public.daybook_agent_read(session_secret text) returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare
  owner_id uuid; deadline timestamptz; planner jsonb; zone text; today date;
  tasks jsonb; habits jsonb; result jsonb; editing boolean; version bigint;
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
    returning user_id, expires_at, can_edit into owner_id, deadline, editing;
  if not found then return null; end if;
  select data, revision into planner, version from public.daybook_planners where user_id = owner_id;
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
      select daybook_private.agent_habit(h, today) ||
        case when editing then jsonb_build_object('id',h->>'id') else '{}'::jsonb end as item, pos
      from jsonb_array_elements(planner->'habits') with ordinality as items(h, pos) offset 0
    ) due;
  result := jsonb_build_object('today', to_char(today,'YYYY-MM-DD'), 'timeZone', zone,
    'expiresAt', deadline, 'tasks', tasks, 'habits', habits);
  if not editing then return result; end if;
  -- Stable identifiers are only returned to editors. Do not pass through
  -- planner objects, task notes, habit notes, lists or check-in history.
  return result || jsonb_build_object('editing', jsonb_build_object(
    'revision', version,
    'tasks', (select coalesce(jsonb_agg(jsonb_build_object(
      'id', t->>'id', 'title', t->>'title', 'date', t->>'date',
      'recurring', t->>'ruleId' is not null) order by t->>'date', pos), '[]'::jsonb)
      from jsonb_array_elements(planner->'tasks') with ordinality a(t, pos)
      where daybook_private.editable_task(t)),
    'habits', (select coalesce(jsonb_agg(jsonb_build_object(
      'id', h->>'id', 'name', h->>'name', 'period', coalesce(h->>'period','other'),
      'days', h #> '{schedules,-1,days}', 'effective', h #>> '{schedules,-1,from}',
      'dueToday', daybook_private.agent_habit(h, today) is not null,
      'doneToday', (h->'completed') ? to_char(today,'YYYY-MM-DD')) order by pos), '[]'::jsonb)
      from jsonb_array_elements(planner->'habits') with ordinality a(h, pos)
      where daybook_private.editable_habit(h))
  ));
end;
$$;

-- Match the app's UTF-16 input lengths, including supplementary characters.
create function daybook_private.agent_label(val jsonb, max_units integer) returns text
language plpgsql immutable set search_path = '' as $$
declare label text := trim(val #>> '{}');
begin
  if jsonb_typeof(val) is distinct from 'string' or label !~ '[^[:space:]]'
    or label ~ '[[:cntrl:]]' or length(label) + length(regexp_replace(label, '[^\U00010000-\U0010FFFF]', '', 'g')) > max_units
    then raise exception 'invalid label' using errcode='22023'; end if;
  return label;
end;
$$;

create function daybook_private.agent_date(val jsonb) returns date
language plpgsql stable set search_path = '' as $$
declare d text := val #>> '{}';
begin
  if jsonb_typeof(val) is distinct from 'string' or d !~ '^[0-9]{4}-[0-9]{2}-[0-9]{2}$'
     or d < '2000-01-01' or d > '2100-12-31' or to_char(d::date,'YYYY-MM-DD') <> d
    then raise exception 'invalid date' using errcode='22023'; end if;
  return d::date;
end;
$$;

-- One authenticated browser operation per request. Lock the session before
-- the planner, so revocation and permission changes serialize with every edit.
create function public.daybook_agent_change(
  session_secret text, expected_revision bigint, planner_day text, command text, fields jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  grant_row daybook_private.agent_sessions;
  original public.daybook_planners;
  planner jsonb; item jsonb; collection text; pos integer; allowed text[];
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
  select * into original from public.daybook_planners where user_id = grant_row.user_id for update;
  if not found or original.data is null or original.data->>'schemaVersion' is distinct from '2' then return denied; end if;
  planner := original.data;
  today := timezone(coalesce(planner #>> '{settings,timeZone}', 'UTC'), clock_timestamp())::date;
  iso := to_char(today, 'YYYY-MM-DD');
  if expected_revision is distinct from original.revision or planner_day is distinct from iso then return stale; end if;

  -- Only explicitly supported fields can cross the permission boundary.
  allowed := case command
    when 'create_task' then array['title','date']
    when 'edit_task' then array['id','title','date','completed']
    when 'create_habit' then array['name','period','days','start']
    when 'edit_habit' then array['id','name','period','days']
    when 'check_habit' then array['id','done']
  end;
  if allowed is null or jsonb_typeof(fields) is distinct from 'object' or octet_length(fields::text) > 10000
    then return invalid; end if;
  if not (fields ?& allowed) or fields - allowed <> '{}'::jsonb then return invalid; end if;

  task := command in ('edit_task','create_task');
  created := command in ('create_task','create_habit');
  collection := case when task then 'tasks' else 'habits' end;
  if not task and not planner ? 'habits' then planner := planner || '{"habits":[]}'::jsonb; end if;
  if created then
    pos := jsonb_array_length(planner->collection);
    if (task and pos >= 100000) or (not task and pos >= 1000) then return invalid; end if;
  else
    if jsonb_typeof(fields->'id') is distinct from 'string' then return invalid; end if;
    select value, (ordinality - 1)::integer into item, pos
      from jsonb_array_elements(planner->collection) with ordinality where value->>'id' = fields->>'id';
    if not found or (task and daybook_private.editable_task(item) is not true)
      or (not task and daybook_private.editable_habit(item) is not true) then return stale; end if;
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
  planner := jsonb_set(planner,array[collection,pos::text],item,true);
  if planner = original.data then return jsonb_build_object('ok',true,'unchanged',true); end if;
  if octet_length(planner::text) > 26214400 then return invalid; end if;
  if grant_row.expires_at <= clock_timestamp() then return denied; end if;
  perform daybook_private.backup_planner(grant_row.user_id, original.data, original.revision, 'edit');
  update public.daybook_planners set data=planner, revision=revision+1, updated_at=clock_timestamp()
    where user_id=grant_row.user_id;
  update daybook_private.agent_sessions set writes=writes+1, last_command=command, last_write_at=clock_timestamp()
    where id=grant_row.id;
  return jsonb_build_object('ok',true);
exception when data_exception then return invalid;
end;
$$;

comment on function public.daybook_agent_change(text,bigint,text,text,jsonb) is
  'Editor only. Use current revision and planner day. One dated task or active habit per save. Sunday=0. Stale responses require review. No notes, deletion, archives, recurring series or historical check-ins.';

revoke all on function daybook_private.editable_task(jsonb), daybook_private.editable_habit(jsonb),
  daybook_private.agent_label(jsonb,integer), daybook_private.agent_date(jsonb),
  public.daybook_agent_set_editing(uuid,boolean), public.daybook_agent_change(text,bigint,text,text,jsonb)
  from public, anon, authenticated;
grant execute on function public.daybook_agent_set_editing(uuid,boolean) to authenticated;
grant execute on function public.daybook_agent_change(text,bigint,text,text,jsonb) to anon;
notify pgrst, 'reload schema';
commit;
