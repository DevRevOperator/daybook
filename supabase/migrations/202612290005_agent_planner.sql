-- Full planner access is a separate, per-browser grant. Installation changes
-- no existing permissions. Accounts, backups and delegation stay owner-only.
begin;
set local lock_timeout = '5s';
set local statement_timeout = '45s';

alter table daybook_private.agent_sessions
  add column can_plan boolean not null default false,
  add constraint planner_requires_edit_and_numbers check (not can_plan or (can_edit and can_measure));

create function public.daybook_agent_set_planner(session_id uuid, enabled boolean) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access();
begin
  if enabled is null or not daybook_private.agent_owner_allowed(owner_id) then return false; end if;
  update daybook_private.agent_sessions
    set can_plan=enabled, can_edit=enabled, can_measure=enabled
    where user_id=owner_id and id=session_id and token_hash is not null and device_hash is null
      and approved_at is not null and revoked_at is null and expires_at>clock_timestamp();
  return found;
end;
$$;

-- Previously installed owner clients can still remove either permission.
-- Restoring a narrow permission later never reactivates the wider grant.
create or replace function public.daybook_agent_set_editing(session_id uuid, enabled boolean) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access();
begin
  if enabled is null or not daybook_private.agent_owner_allowed(owner_id) then return false; end if;
  update daybook_private.agent_sessions set can_edit=enabled, can_plan=can_plan and enabled
    where user_id=owner_id and id=session_id and token_hash is not null and device_hash is null
      and approved_at is not null and revoked_at is null and expires_at>clock_timestamp();
  return found;
end;
$$;

create or replace function public.daybook_agent_set_measurements(session_id uuid, enabled boolean) returns boolean
language plpgsql volatile security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access();
begin
  if enabled is null or not daybook_private.agent_owner_allowed(owner_id) then return false; end if;
  update daybook_private.agent_sessions set can_measure=enabled, can_plan=can_plan and enabled
    where user_id=owner_id and id=session_id and token_hash is not null and device_hash is null
      and approved_at is not null and revoked_at is null and expires_at>clock_timestamp();
  return found;
end;
$$;

create or replace function public.daybook_agent_sessions() returns jsonb
language plpgsql volatile security definer set search_path = '' as $$
declare owner_id uuid := daybook_private.check_access();
begin
  perform set_config('response.headers', '[{"Cache-Control":"no-store"}]', true);
  return (select coalesce(jsonb_agg(jsonb_build_object(
    'id', id, 'name', label, 'approvedAt', approved_at, 'expiresAt', expires_at,
    'lastReadAt', last_read_at, 'reads', reads, 'revokedAt', revoked_at,
    'canEdit', can_edit, 'canMeasure', can_measure, 'canPlan', can_plan,
    'writes', writes, 'lastWriteAt', last_write_at, 'lastCommand', last_command,
    'pending', device_hash is not null, 'expired', expires_at <= clock_timestamp()
  ) order by approved_at desc), '[]'::jsonb)
  from daybook_private.agent_sessions where user_id=owner_id);
end;
$$;

-- Allowlisted content only. Exclude private table keys, credentials,
-- preferences, backups and unknown extension fields at every level.
create function daybook.agent_keys(obj jsonb, keys text[]) returns jsonb
language sql immutable strict set search_path = '' as $$
  select coalesce(jsonb_object_agg(key,value),'{}') from jsonb_each(obj) where key=any(keys);
$$;

create function daybook.agent_plan_view(owner_id uuid) returns jsonb
language sql stable set search_path = '' as $$
  select jsonb_build_object(
    'groups', coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name) order by position)
      from daybook.groups where user_id=owner_id),'[]'),
    'lists', coalesce((select jsonb_agg(jsonb_build_object('id',id,'name',name,'groupId',group_id) order by position)
      from daybook.lists where user_id=owner_id),'[]'),
    'tasks', coalesce((select jsonb_agg(daybook.agent_keys(item,
      array['id','title','date','listId','waitingOn','notes','color','completed','completedAt','skipped',
            'rolledFrom','ruleId','occurrenceDate','dayOrder','listOrder','order','createdAt']) order by position)
      from daybook.task_documents where user_id=owner_id),'[]'),
    'rules', coalesce((select jsonb_agg(daybook.agent_keys(item,
      array['id','title','notes','listId','start','end','weekdays','frequency','interval','paused','excludedDates'])
      order by position) from daybook.rule_documents where user_id=owner_id),'[]'),
    'habits', coalesce((select jsonb_agg(daybook.agent_keys(h,array['id','name','period','completed','goalHistory'])
      || jsonb_build_object('schedules',(select jsonb_agg(daybook.agent_keys(v,array['from','days','paused']) order by ord)
          from jsonb_array_elements(h->'schedules') with ordinality s(v,ord)))
      || case when h ? 'notes' then jsonb_build_object('notes',
          daybook.agent_keys(h->'notes',array['cue','craving','behaviour','reward','entries'])) else '{}'::jsonb end
      || case when h ? 'measurement' then jsonb_build_object('measurement',
          daybook.agent_keys(h->'measurement',array['unit','goal','values','enabled'])) else '{}'::jsonb end
      order by position) from
      (select position,daybook.habit_item(a,true,true,true) as h from daybook.habits a
        where user_id=owner_id offset 0) habits),'[]')
  );
$$;

-- Use the same lock order and verification as the original reminder reader.
-- A scope change must invalidate a cached feed, even at the same revision.
create function daybook.agent_scoped_feed(secret text, rev bigint, day_key text, numbers boolean, planning boolean)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare s daybook_private.agent_sessions; result jsonb; dated jsonb; upcoming jsonb;
begin
  perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
  if secret is null or secret !~ '^[0-9a-f]{64}$' then return null; end if;
  select * into s from daybook_private.agent_sessions
    where token_hash=daybook_private.agent_digest(secret) and approved_at is not null and device_hash is null
      and revoked_at is null and expires_at>clock_timestamp() and daybook_private.agent_owner_allowed(user_id)
    for update;
  if not found then return null; end if;
  result := daybook.agent_feed(secret,case when s.can_plan=planning then rev end,day_key,numbers);
  if result is null or result ? 'unchanged' or not s.can_plan then return result; end if;
  select coalesce(jsonb_agg(jsonb_build_object('id',id,'title',title,'date',scheduled_on,
    'recurring',rule_id is not null) || daybook.agent_keys(extra,array['waitingOn'])
    order by scheduled_on,position),'[]'),
    coalesce(jsonb_agg(jsonb_build_object('title',title,'date',scheduled_on)
      || daybook.agent_keys(extra,array['waitingOn']) order by scheduled_on,position)
      filter(where scheduled_on <= (result->>'today')::date+7),'[]')
    into dated,upcoming from daybook.tasks
    where user_id=s.user_id and not completed and not skipped and scheduled_on is not null;
  result := jsonb_set(result,'{editing,tasks}',dated);
  return result || jsonb_build_object('tasks',upcoming,'canPlan',true,'planner',daybook.agent_plan_view(s.user_id));
end;
$$;

create or replace function public.daybook_agent_read(session_secret text) returns jsonb
language sql volatile security definer set search_path = '' as $$
  select daybook.agent_scoped_feed(session_secret,null,null,null,false);
$$;

create or replace function public.daybook_agent_poll(session_secret text, known_revision bigint, known_day text, known_measuring boolean)
returns jsonb language sql volatile security definer set search_path = '' as $$
  select daybook.agent_scoped_feed(session_secret,known_revision,known_day,known_measuring,false);
$$;

create function public.daybook_agent_plan_poll(session_secret text, known_revision bigint, known_day text, known_measuring boolean)
returns jsonb language sql volatile security definer set search_path = '' as $$
  select daybook.agent_scoped_feed(session_secret,known_revision,known_day,known_measuring,true);
$$;

-- Validate text in JavaScript UTF-16 units, including emoji. Preserve note
-- formatting and reject hidden control characters in single-line fields.
create function daybook.agent_text(v jsonb, max_len integer, single_line boolean default false)
returns text language plpgsql immutable set search_path = '' as $$
declare t text := v #>> '{}';
begin
  if jsonb_typeof(v) is distinct from 'string' then raise sqlstate '22023'; end if;
  if single_line then
    t := btrim(t, E' \t\r\n\f\013' || U&'\00A0\1680\2000\2001\2002\2003\2004\2005\2006\2007\2008\2009\200A\2028\2029\202F\205F\3000\FEFF');
    if t='' or t ~ '[[:cntrl:]]' then raise sqlstate '22023'; end if;
  end if;
  if length(t)+length(regexp_replace(t,'[^\U00010000-\U0010FFFF]','','g'))>max_len then raise sqlstate '22023'; end if;
  return t;
end;
$$;

create function daybook.agent_weekdays(days jsonb, required boolean) returns jsonb
language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(days) is distinct from 'array' or jsonb_array_length(days)>7
    or (required and days='[]'::jsonb) or exists (select from jsonb_array_elements(days)
      where jsonb_typeof(value)<>'number' or value::text !~ '^[0-6]$')
    or (select count(distinct value) from jsonb_array_elements(days))<>jsonb_array_length(days)
    then raise sqlstate '22023'; end if;
  return days;
end;
$$;

create function daybook.agent_bool(v jsonb) returns boolean
language plpgsql immutable set search_path = '' as $$
begin
  if jsonb_typeof(v) is distinct from 'boolean' then raise sqlstate '22023'; end if;
  return v::boolean;
end;
$$;

create function daybook.agent_amount(v jsonb, target boolean) returns jsonb
language plpgsql immutable set search_path = '' as $$
begin
  if v='null'::jsonb then return v; end if;
  if jsonb_typeof(v) is distinct from 'number' or v::numeric not between 0 and 999999999
     or (target and v::numeric=0) then raise sqlstate '22023'; end if;
  return v;
end;
$$;

create function daybook.agent_task(prior jsonb, f jsonb, new_id text, today date) returns jsonb
language plpgsql volatile set search_path = '' as $$
declare stamp timestamptz := clock_timestamp(); seq bigint := floor(extract(epoch from stamp)*1000);
  item jsonb := coalesce(prior,jsonb_build_object('id',new_id,'notes','','listId',null,'date',null,
    'completed',false,'completedAt',null,'color','','order',seq,'dayOrder',seq,'listOrder',seq,
    'ruleId',null,'occurrenceDate',null,'createdAt',stamp));
  d date; person text; done boolean; field text;
begin
  if f-array['title','date','notes','listId','color','waitingOn','completed','dayOrder','listOrder'] <> '{}'::jsonb
    then raise sqlstate '22023'; end if;
  if prior is null or f ? 'title' then
    item := item || jsonb_build_object('title',daybook.agent_text(f->'title',1000,true));
  end if;
  if f ? 'notes' then item := item || jsonb_build_object('notes',daybook.agent_text(f->'notes',50000)); end if;
  if f ? 'color' then
    if f->>'color' is null or f->>'color' not in ('','yellow','blue','pink','green') then raise sqlstate '22023'; end if;
    item := item || daybook.agent_keys(f,array['color']);
  end if;
  foreach field in array array['dayOrder','listOrder'] loop
    if f ? field then
      if jsonb_typeof(f->field)<>'number' or abs((f->>field)::numeric)>9007199254740991 then raise sqlstate '22023'; end if;
      item := item || daybook.agent_keys(f,array[field]);
    end if;
  end loop;
  if f ? 'date' then
    if f->'date'<>'null'::jsonb then d := daybook_private.agent_date(f->'date'); end if;
    if item->'date' is distinct from f->'date' then item := item-'rolledFrom'; end if;
    if d is null or item->>'date' is null then item := item-'waitingOn'; end if;
  end if;
  item := item || daybook.agent_keys(f,array['listId','date']);
  done := (item->>'completed')::boolean;
  if f ? 'waitingOn' then
    if f->'waitingOn'='null'::jsonb then
      item := item-'waitingOn';
    else
      person := daybook.agent_text(f->'waitingOn',100,true);
      perform daybook_private.agent_date(item->'date');
      if prior->>'waitingOn' is null or prior->>'date' is null then done := false; end if;
      -- An explicitly scheduled follow-up must appear even when converted
      -- from a skipped occurrence. It is independent of the remaining series.
      item := (item-'skipped') || jsonb_build_object('waitingOn',person,'ruleId',null,'occurrenceDate',null);
    end if;
  end if;
  if item->>'waitingOn' is not null and item->>'date' is not null
    and (item->>'date')::date<today and (prior->>'waitingOn' is null or item->>'date' is distinct from prior->>'date')
    then raise sqlstate '22023'; end if;
  if f ? 'completed' then done := daybook.agent_bool(f->'completed'); end if;
  if done is distinct from (item->>'completed')::boolean then
    item := item || jsonb_build_object('completed',done,'completedAt',case when done then stamp end);
  end if;
  return item;
end;
$$;

-- Change one check-in, amount and/or reflection on one date. Missing fields
-- stay untouched. A recorded zero is independent of the completion checkbox.
create function daybook.agent_habit_day(item jsonb, f jsonb, today date) returns jsonb
language plpgsql stable set search_path = '' as $$
declare d date := daybook_private.agent_date(f->'date'); iso text := to_char(d,'YYYY-MM-DD');
  entry text; done boolean; amount jsonb; notes jsonb;
begin
  if d>today or f-array['date','done','unit','value','reflection'] <> '{}'::jsonb
    or not f ?| array['done','value','reflection'] or (f ? 'value') <> (f ? 'unit') then raise sqlstate '22023'; end if;
  if f ?| array['done','value'] and daybook_private.agent_habit(item,d) is null then raise sqlstate '22023'; end if;
  if f ? 'done' then
    done := daybook.agent_bool(f->'done');
    if done <> ((item->'completed') ? iso) then
      item := jsonb_set(item,'{completed}',case when done then (item->'completed') || jsonb_build_array(iso)
        else (item->'completed') - iso end);
    end if;
  end if;
  if f ? 'value' then
    if item#>'{measurement,enabled}' is distinct from 'true'::jsonb or
      f->'unit' is distinct from item#>'{measurement,unit}' then raise sqlstate '22023'; end if;
    amount := daybook.agent_amount(f->'value',false);
    item := case when amount='null'::jsonb then item #- array['measurement','values',iso]
      else jsonb_set(item,array['measurement','values',iso],amount) end;
  end if;
  if f ? 'reflection' then
    entry := daybook.agent_text(f->'reflection',4000);
    notes := coalesce(item->'notes','{}'::jsonb);
    notes := jsonb_set(notes,'{entries}',coalesce(notes->'entries','{}'::jsonb));
    notes := case when btrim(entry)='' then notes #- array['entries',iso]
      else jsonb_set(notes,array['entries',iso],to_jsonb(entry)) end;
    item := jsonb_set(item,'{notes}',notes);
  end if;
  return item;
end;
$$;

create function daybook.agent_plan_habit(prior jsonb, f jsonb, new_id text, today date) returns jsonb
language plpgsql stable set search_path = '' as $$
declare item jsonb := coalesce(prior,jsonb_build_object('id',new_id,'completed','[]'::jsonb,'period','other'));
  days jsonb; paused boolean; effective date; schedules jsonb; field text; notes jsonb; tracking jsonb;
  unit_name text; goal jsonb; enabled boolean;
begin
  if f-array['name','period','days','start','paused','notes','measurement']<>'{}'::jsonb
    or (prior is not null and f ? 'start') then raise sqlstate '22023'; end if;
  if prior is null or f ? 'name' then item := item || jsonb_build_object('name',daybook.agent_text(f->'name',120,true)); end if;
  if f ? 'period' then
    if f->>'period' is null or f->>'period' not in ('morning','afternoon','evening','night','other')
      then raise sqlstate '22023'; end if;
    item := item || daybook.agent_keys(f,array['period']);
  end if;
  days := daybook.agent_weekdays(coalesce(f->'days',prior#>'{schedules,-1,days}'),true);
  paused := daybook.agent_bool(coalesce(f->'paused',prior#>'{schedules,-1,paused}','false'::jsonb));
  if prior is null then
    effective := daybook_private.agent_date(f->'start');
    schedules := '[]';
  elsif paused is distinct from (prior#>>'{schedules,-1,paused}')::boolean or
    not (prior#>'{schedules,-1,days}' @> days and prior#>'{schedules,-1,days}' <@ days) then
    effective := greatest((prior#>>'{schedules,0,from}')::date,
      today + case when (prior->'completed') ? to_char(today,'YYYY-MM-DD') then 1 else 0 end);
    select coalesce(jsonb_agg(value order by ordinality),'[]') into schedules
      from jsonb_array_elements(prior->'schedules') with ordinality where (value->>'from')::date < effective;
  end if;
  if effective is not null then
    if effective>date '2100-12-31' then raise sqlstate '22023'; end if;
    item := item || jsonb_build_object('schedules',schedules || jsonb_build_array(
      jsonb_build_object('from',to_char(effective,'YYYY-MM-DD'),'days',days,'paused',paused)));
  end if;
  if f ? 'notes' then
    if jsonb_typeof(f->'notes')<>'object' or (f->'notes')-array['cue','craving','behaviour','reward']<>'{}'::jsonb
      then raise sqlstate '22023'; end if;
    notes := coalesce(item->'notes','{}'::jsonb);
    for field in select jsonb_object_keys(f->'notes') loop
      notes := notes || jsonb_build_object(field,daybook.agent_text(f->'notes'->field,500));
    end loop;
    item := jsonb_set(item,'{notes}',notes);
  end if;
  if f ? 'measurement' then
    tracking := f->'measurement';
    if jsonb_typeof(tracking)<>'object' or tracking-array['enabled','unit','goal']<>'{}'::jsonb
      then raise sqlstate '22023'; end if;
    enabled := daybook.agent_bool(coalesce(tracking->'enabled',item#>'{measurement,enabled}'));
    unit_name := daybook.agent_text(coalesce(tracking->'unit',item#>'{measurement,unit}'),24,true);
    goal := daybook.agent_amount(coalesce(tracking->'goal',item#>'{measurement,goal}','null'::jsonb),true);
    if item#>'{measurement,values}'<>'{}'::jsonb and unit_name is distinct from item#>>'{measurement,unit}'
      then raise sqlstate '22023'; end if;
    item := jsonb_set(item,'{measurement}',coalesce(item->'measurement','{"values":{}}'::jsonb)
      || jsonb_build_object('enabled',enabled,'unit',unit_name,'goal',goal));
  end if;
  return item;
end;
$$;

-- Schedule changes materialize the owner's normal 35-day horizon so an
-- agent can see new occurrences without waiting for the owner to sign in.
create function daybook.agent_occurs(r jsonb, d date) returns boolean
language plpgsql immutable set search_path = '' as $$
declare starts date := (r->>'start')::date; step integer := (r->>'interval')::integer;
  last_day integer := extract(day from date_trunc('month',d::timestamp)+interval '1 month - 1 day');
  dom boolean := extract(day from d)=least(extract(day from starts),last_day);
begin
  if r->'excludedDates' ? to_char(d,'YYYY-MM-DD') then return false; end if;
  return case r->>'frequency'
    when 'daily' then (d-starts)%step=0
    when 'weekdays' then extract(isodow from d)<=5
    when 'weekly' then ((d-starts+extract(isodow from starts)::integer-1)/7)%step=0
      and (r->'weekdays') @> jsonb_build_array(extract(dow from d)::integer)
    when 'monthly' then dom and ((extract(year from d)-extract(year from starts))*12
      +extract(month from d)-extract(month from starts))%step=0
    when 'yearly' then dom and extract(month from d)=extract(month from starts)
      and (extract(year from d)-extract(year from starts))%step=0
    else false end;
end;
$$;

create function daybook.agent_rule(doc jsonb, prior jsonb, f jsonb, rid text, today date, stopping boolean)
returns jsonb language plpgsql volatile set search_path = '' as $$
declare r jsonb; starts date; ends date; thru date; seq integer; tasks jsonb; generated jsonb; remaining jsonb;
begin
  select coalesce(jsonb_agg(value order by ordinality),'[]') into remaining
    from jsonb_array_elements(doc->'rules') with ordinality where value->>'id'<>rid;
  if not stopping then
    if f-array['title','notes','start','end','weekdays','frequency','interval','listId','paused']<>'{}'::jsonb
      then raise sqlstate '22023'; end if;
    r := coalesce(prior,jsonb_build_object('id',rid,'excludedDates','[]'::jsonb,'weekdays','[]'::jsonb,
      'notes','','interval',1,'listId',null,'paused',false,'end','')) || f;
    starts := daybook_private.agent_date(r->'start');
    if (prior is null or prior->'start'<>r->'start') and starts<today then raise sqlstate '22023'; end if;
    if r->'end' is null or r->'end' in ('null'::jsonb,'""'::jsonb) then r:=r||'{"end":""}';
    else ends := daybook_private.agent_date(r->'end'); end if;
    if ends<starts or r->>'frequency' is null or r->>'frequency' not in ('daily','weekly','monthly','weekdays','yearly')
      or jsonb_typeof(r->'interval') is distinct from 'number' or r->>'interval' !~ '^[1-9][0-9]{0,2}$'
      or (r->>'interval')::integer>365 then raise sqlstate '22023'; end if;
    r := r || jsonb_build_object('title',daybook.agent_text(r->'title',1000,true),
      'notes',daybook.agent_text(r->'notes',50000),'paused',daybook.agent_bool(r->'paused'),
      'weekdays',daybook.agent_weekdays(r->'weekdays',r->>'frequency'='weekly'));
    if r=prior then return doc; end if;
    thru := least(today+35,ends,date '2100-12-31');
    r := r || jsonb_build_object('generatedThrough',case when (r->>'paused')::boolean then today else thru end);
    remaining := remaining || jsonb_build_array(r);
  end if;
  -- Preserve completed work, history, and any occurrence already detached for a follow-up.
  select coalesce(jsonb_agg(case when stopping and value->>'ruleId'=rid then value||'{"ruleId":null}' else value end
    order by ordinality),'[]') into tasks from jsonb_array_elements(doc->'tasks') with ordinality
    where value->>'ruleId' is distinct from rid or value->'completed'='true'::jsonb or
      (value->>'occurrenceDate')::date < today + case when stopping or (r->>'paused')::boolean
        or (prior->>'paused')::boolean then 1 else 0 end;
  if not stopping and not (r->>'paused')::boolean then
    seq := jsonb_array_length(tasks);
    select coalesce(jsonb_agg(jsonb_build_object('id',occ_id,'title',r->>'title','notes',r->>'notes',
      'date',d,'listId',r->'listId','completed',false,'completedAt',null,'color','','order',ord,
      'ruleId',rid,'occurrenceDate',d,'createdAt',statement_timestamp()) order by d),'[]') into generated
    from (select d,occ_id,seq+row_number() over (order by d)-1 as ord from
      (select today+i as d,rid||'@'||to_char(today+i,'YYYY-MM-DD') as occ_id
        from generate_series(greatest(starts-today,0),thru-today) i) candidates
      where daybook.agent_occurs(r,d) and not exists(select from jsonb_array_elements(tasks) x where x->>'id'=occ_id)
    ) fresh;
    tasks := tasks || generated;
  end if;
  return doc || jsonb_build_object('rules',remaining,'tasks',tasks);
end;
$$;

-- This helper only accepts fields for a single group/list or the removal
-- of one task. Moving or removing a list must never erase its tasks.
create function daybook.agent_structure(doc jsonb, kind text, prior jsonb, f jsonb, item_id text, removing boolean)
returns jsonb language plpgsql stable set search_path = '' as $$
declare items jsonb; item jsonb; lost text[]; section text;
begin
  if removing then
    select coalesce(jsonb_agg(value order by ordinality),'[]') into items
      from jsonb_array_elements(doc->kind) with ordinality where value->>'id'<>item_id;
    doc := jsonb_set(doc,array[kind],items);
    if kind='groups' then
      if jsonb_array_length(items)=0 then raise sqlstate '22023'; end if;
      select array_agg(value->>'id') filter(where value->>'groupId'=item_id),
        coalesce(jsonb_agg(value order by ordinality) filter(where value->>'groupId'<>item_id),'[]')
        into lost,items from jsonb_array_elements(doc->'lists') with ordinality;
      doc := jsonb_set(doc,'{lists}',items);
    elsif kind='lists' then lost := array[item_id]; end if;
    if lost is not null then
      foreach section in array array['tasks','rules'] loop
        select coalesce(jsonb_agg(case when value->>'listId'=any(lost) then value||'{"listId":null}' else value end
          order by ordinality),'[]') into items from jsonb_array_elements(doc->section) with ordinality;
        doc := jsonb_set(doc,array[section],items);
      end loop;
    end if;
  else
    if f-array['name','groupId']<>'{}'::jsonb or (kind='groups' and f ? 'groupId') then raise sqlstate '22023'; end if;
    item := coalesce(prior,jsonb_build_object('id',item_id)) || f;
    item := item || jsonb_build_object('name',daybook.agent_text(item->'name',80,true));
    if kind='lists' and (jsonb_typeof(item->'groupId') is distinct from 'string'
      or not exists(select from jsonb_array_elements(doc->'groups') where value->'id'=item->'groupId'))
      then raise sqlstate '22023'; end if;
    if prior is null then doc := jsonb_set(doc,array[kind],(doc->kind)||jsonb_build_array(item));
    else
      select jsonb_agg(case when value->>'id'=item_id then item else value end order by ordinality)
        into items from jsonb_array_elements(doc->kind) with ordinality;
      doc := jsonb_set(doc,array[kind],items);
    end if;
  end if;
  return doc;
end;
$$;

-- Retain a small rotating set of owner-only recovery points for destructive
-- operations. Rotation is separate from daily, migration and import backups.
create function daybook.agent_checkpoint(owner_id uuid, version bigint)
returns void language plpgsql volatile set search_path = '' as $$
begin
  perform daybook.save_snapshot(owner_id,version,daybook.document(owner_id,true),'before-agent',null);
  delete from public.daybook_backups where user_id=owner_id and id in
    (select id from public.daybook_backups where user_id=owner_id and reason='before-agent'
      order by id desc offset 10);
  delete from daybook.backup_blocks b where b.user_id=owner_id and not exists
    (select from daybook.backup_parts p where p.user_id=owner_id and p.block_id=b.id);
end;
$$;

-- Preserve the exact original command set for limited pairings and older clients.
alter function public.daybook_agent_change(text,bigint,text,text,jsonb) set schema daybook;
alter function daybook.daybook_agent_change(text,bigint,text,text,jsonb) rename to agent_basic_change;
revoke all on function daybook.agent_basic_change(text,bigint,text,text,jsonb) from public,anon,authenticated;

create function public.daybook_agent_change(
  session_secret text, expected_revision bigint, planner_day text, command text, fields jsonb
) returns jsonb language plpgsql volatile security definer set search_path = '' as $$
declare
  s daybook_private.agent_sessions; version bigint; zone text; today date;
  kind text; creating boolean; removing boolean; pos integer; item_id text; f jsonb;
  prior jsonb; item jsonb; doc jsonb; original jsonb; rows_new jsonb; sequence_pos integer;
  detach boolean; ordering boolean; destructive boolean; edit_time timestamptz;
  invalid constant jsonb := '{"error":"invalid"}';
  denied constant jsonb := '{"error":"denied"}';
  stale constant jsonb := '{"error":"stale"}';
begin
  perform set_config('response.headers','[{"Cache-Control":"no-store"}]',true);
  if session_secret is null or session_secret !~ '^[0-9a-f]{64}$' then return denied; end if;
  select * into s from daybook_private.agent_sessions
    where token_hash=daybook_private.agent_digest(session_secret) and can_edit and device_hash is null
      and approved_at is not null and revoked_at is null and expires_at>clock_timestamp()
      and daybook_private.agent_owner_allowed(user_id) for update;
  if not found then return denied; end if;
  if not s.can_plan or command in ('check_habit','log_habit_value') then
    return daybook.agent_basic_change(session_secret,expected_revision,planner_day,command,fields);
  end if;
  if not s.can_measure then return denied; end if;
  select p.revision,coalesce(u.settings->>'timeZone','UTC') into version,zone from public.daybook_planners p
    join daybook.user_preferences u using(user_id) where p.user_id=s.user_id for update of p;
  if not found or s.expires_at<=clock_timestamp() then return denied; end if;
  today := timezone(zone,clock_timestamp())::date;
  if expected_revision is distinct from version or planner_day is distinct from to_char(today,'YYYY-MM-DD')
    then return stale; end if;
  if jsonb_typeof(fields) is distinct from 'object' or octet_length(fields::text)>350000 then return invalid; end if;

  kind := case
    when command in ('create_task','edit_task','delete_task') then 'tasks'
    when command in ('create_habit','edit_habit','edit_habit_day') then 'habits'
    when command in ('create_rule','edit_rule','stop_rule') then 'rules'
    when command in ('create_list','edit_list','delete_list') then 'lists'
    when command in ('create_group','edit_group','delete_group') then 'groups'
    end;
  if kind is null then return invalid; end if;
  creating := starts_with(command,'create_');
  removing := starts_with(command,'delete_') or command='stop_rule';
  ordering := fields ? 'position';
  if ordering and (removing or kind not in ('lists','groups','habits') or command='edit_habit_day'
     or jsonb_typeof(fields->'position')<>'number' or fields->>'position' !~ '^[1-9][0-9]{0,4}$') then return invalid; end if;
  if removing and fields-array['id']<>'{}'::jsonb then return invalid; end if;
  f := fields-array['id','position'];
  if creating then
    if fields ? 'id' then return invalid; end if;
    item_id := gen_random_uuid()::text;
    if kind in ('tasks','habits') then pos := daybook.next_position(s.user_id,kind); end if;
  else
    if jsonb_typeof(fields->'id') is distinct from 'string' then return invalid; end if;
    item_id := fields->>'id';
    if kind in ('tasks','habits') then
      select i.item,i.pos into prior,pos from daybook.item_at(s.user_id,kind,item_id) i;
    else
      select value,ordinality::int into prior,pos
        from jsonb_array_elements(daybook.document(s.user_id)->kind) with ordinality where value->>'id'=item_id;
    end if;
    if prior is null then return stale; end if;
  end if;
  if f ? 'listId' and f->'listId'<>'null'::jsonb and
    (jsonb_typeof(f->'listId')<>'string' or not exists(select 1 from daybook.lists
      where user_id=s.user_id and id=f->>'listId')) then return invalid; end if;
  if kind='tasks' and not removing then
    item := daybook.agent_task(prior,f,item_id,today);
  elsif kind='habits' then
    if command='edit_habit_day' then item := daybook.agent_habit_day(prior,f,today);
    else item := daybook.agent_plan_habit(prior,f,item_id,today); end if;
  end if;
  detach := kind='tasks' and prior->>'ruleId' is not null and (removing or item->>'ruleId' is null);
  destructive := removing or command='edit_rule';
  if kind in ('groups','lists','rules') or removing or detach or ordering then
    original := daybook.document(s.user_id);
    doc := original;
    if detach then
      select coalesce(jsonb_agg(case when value->'id'=prior->'ruleId'
        and not ((value->'excludedDates') ? (prior->>'occurrenceDate'))
        then jsonb_set(value,'{excludedDates}',(value->'excludedDates')||jsonb_build_array(prior->'occurrenceDate'))
        else value end order by ordinality),'[]') into rows_new
        from jsonb_array_elements(doc->'rules') with ordinality;
      doc := jsonb_set(doc,'{rules}',rows_new);
    end if;
    if kind='rules' then
      doc := daybook.agent_rule(doc,prior,f,item_id,today,removing);
    elsif removing or kind in ('lists','groups') then
      doc := daybook.agent_structure(doc,kind,prior,f,item_id,removing);
    else
      if kind='habits' and not doc ? 'habits' then doc := doc||'{"habits":[]}'; end if;
      doc := jsonb_set(doc,array[kind,(pos-1)::text],item);
    end if;
    if ordering then
      sequence_pos := (fields->>'position')::int;
      if sequence_pos>jsonb_array_length(doc->kind) then return invalid; end if;
      select value into item from jsonb_array_elements(doc->kind) where value->>'id'=item_id;
      select coalesce(jsonb_agg(value order by ordinality),'[]') into rows_new from jsonb_array_elements(doc->kind)
        with ordinality where value->>'id'<>item_id;
      doc := jsonb_set(doc,array[kind],jsonb_insert(rows_new,array[(sequence_pos-1)::text],item));
    end if;
    if doc=original then return '{"ok":true,"unchanged":true}'::jsonb; end if;
  elsif prior=item then return '{"ok":true,"unchanged":true}'::jsonb;
  end if;

  edit_time := clock_timestamp();
  if s.expires_at<=edit_time or not daybook_private.agent_owner_allowed(s.user_id) then return denied; end if;
  if timezone(zone,edit_time)::date<>today then return stale; end if;
  if doc is null then
    perform daybook.write_item(s.user_id,version,kind,prior,item,pos,today);
  else
    perform daybook.backup_if_needed(s.user_id,version);
    if destructive then perform daybook.agent_checkpoint(s.user_id,version); end if;
    perform daybook.store_document(s.user_id,doc);
    update public.daybook_planners set revision=revision+1,updated_at=clock_timestamp(),
      document_bytes=octet_length(doc::text) where user_id=s.user_id;
  end if;
  update daybook_private.agent_sessions set writes=writes+1,last_command=command,last_write_at=edit_time where id=s.id;
  return jsonb_build_object('ok',true,'id',item_id);
exception when data_exception or integrity_constraint_violation then return invalid;
end;
$$;

revoke all on all functions in schema daybook from public,anon,authenticated;
revoke all on function public.daybook_agent_set_planner(uuid,boolean),
  public.daybook_agent_plan_poll(text,bigint,text,boolean),public.daybook_agent_change(text,bigint,text,text,jsonb)
  from public,anon,authenticated;
grant execute on function public.daybook_agent_set_planner(uuid,boolean) to authenticated;
grant execute on function public.daybook_agent_plan_poll(text,bigint,text,boolean),
  public.daybook_agent_change(text,bigint,text,text,jsonb) to anon;

do $$
declare f record;
begin
  if exists(select from daybook_private.agent_sessions where can_plan) then
    raise exception 'Unexpected change to a pairing'; end if;
  for f in select p.oid, p.proname, n.nspname, p.prosecdef from pg_proc p join pg_namespace n on n.oid=p.pronamespace
    where n.nspname='daybook' or (n.nspname='public' and p.proname like 'daybook_agent_%')
  loop
    if f.nspname='daybook' then
      if has_function_privilege('anon',f.oid,'execute') or has_function_privilege('authenticated',f.oid,'execute') then
        raise exception 'Unexpected private function grant'; end if;
    else
      if not f.prosecdef or has_function_privilege('anon',f.oid,'execute') <>
        (f.proname in ('daybook_agent_start','daybook_agent_claim','daybook_agent_disconnect','daybook_agent_read',
          'daybook_agent_poll','daybook_agent_plan_poll','daybook_agent_change')) or
        has_function_privilege('authenticated',f.oid,'execute') <>
        (f.proname in ('daybook_agent_approve','daybook_agent_revoke','daybook_agent_set_editing',
          'daybook_agent_set_measurements','daybook_agent_set_planner','daybook_agent_sessions'))
        then raise exception 'Unexpected agent API grant'; end if;
    end if;
  end loop;
end;
$$;
notify pgrst, 'reload schema';
commit;
