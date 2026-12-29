-- Stage 1. Private storage only. The existing planner and RPCs stay live until
-- the separate, transactional cutover. No owner records or grants in this file.
begin;
create schema daybook;
revoke all on schema daybook from public, anon, authenticated;

create table daybook.user_preferences (
  user_id uuid primary key references auth.users(id) on delete cascade,
  planner_name text not null,
  schema_version integer not null check (schema_version = 2),
  last_rollover date not null,
  settings jsonb not null check (jsonb_typeof(settings) = 'object'),
  has_habits boolean not null,
  extra jsonb not null default '{}'
);

-- IDs are local to each owner. Position retains the UI array order independently
-- of the two drag orders a task can have. Unknown optional fields round-trip.
create table daybook.groups (
  user_id uuid references daybook.user_preferences on delete cascade,
  id text, position integer not null, name text not null, extra jsonb not null,
  primary key (user_id, id)
);
create table daybook.lists (
  user_id uuid references daybook.user_preferences on delete cascade,
  id text, position integer not null, name text not null, group_id text not null, extra jsonb not null,
  primary key (user_id, id),
  foreign key (user_id,group_id) references daybook.groups deferrable initially deferred
);
create index lists_group on daybook.lists(user_id, group_id, position);

create table daybook.recurrence_rules (
  user_id uuid references daybook.user_preferences on delete cascade,
  id text, position integer not null, title text not null, notes text not null,
  frequency text not null check (frequency in ('daily','weekdays','weekly','monthly','yearly')),
  repeat_interval integer not null check (repeat_interval between 1 and 365),
  starts_on date not null, paused boolean not null, weekdays smallint[] not null,
  excluded_dates date[] not null, extra jsonb not null,
  list_id text generated always as (extra->>'listId') stored,
  primary key (user_id, id),
  foreign key (user_id,list_id) references daybook.lists deferrable initially deferred
);
create index rules_list on daybook.recurrence_rules(user_id, list_id);

create table daybook.tasks (
  user_id uuid references daybook.user_preferences on delete cascade,
  id text check(id ~ '^[a-zA-Z0-9@_-]{1,100}$'), position integer not null,
  title text not null, notes text not null,
  scheduled_on date, list_id text, completed boolean not null, color text not null,
  sort_order numeric not null, extra jsonb not null,
  rule_id text generated always as (extra->>'ruleId') stored,
  day_order numeric generated always as (coalesce((extra->>'dayOrder')::numeric,sort_order)) stored,
  list_order numeric generated always as (coalesce((extra->>'listOrder')::numeric,sort_order)) stored,
  skipped boolean generated always as (coalesce((extra->>'skipped')::boolean,false)) stored,
  primary key (user_id, id),
  foreign key (user_id,list_id) references daybook.lists deferrable initially deferred
);
create index tasks_day on daybook.tasks(user_id,scheduled_on,day_order);
create index tasks_list on daybook.tasks(user_id,list_id,list_order);
-- Historical occurrences in old backups can outlive their recurring rule.
create index tasks_rule on daybook.tasks(user_id,rule_id) where rule_id is not null;

create table daybook.habits (
  user_id uuid references daybook.user_preferences on delete cascade,
  id text, position integer not null, name text not null,
  period text check (period in ('morning','afternoon','evening','night','other')),
  measurement_extra jsonb,
  extra jsonb not null, primary key (user_id,id)
);
create table daybook.habit_schedules (
  user_id uuid, habit_id text, starts_on date, weekdays smallint[] not null,
  paused boolean not null, extra jsonb not null, primary key (user_id,habit_id,starts_on),
  foreign key (user_id,habit_id) references daybook.habits on delete cascade,
  check (cardinality(weekdays) between 1 and 7 and weekdays <@ array[0,1,2,3,4,5,6]::smallint[])
);
create table daybook.habit_logs (
  user_id uuid, habit_id text, day date,
  completed boolean not null, completion_position integer, amount numeric,
  primary key (user_id,habit_id,day),
  foreign key (user_id,habit_id) references daybook.habits on delete cascade,
  check (completed = (completion_position is not null)),
  check (completed or amount is not null),
  check (amount between 0 and 999999999)
);
create index logs_by_day on daybook.habit_logs(user_id,day);
create table daybook.habit_goals (
  user_id uuid, habit_id text, effective_on date,
  enabled boolean not null, unit text not null, target numeric,
  primary key (user_id,habit_id,effective_on),
  foreign key (user_id,habit_id) references daybook.habits on delete cascade,
  check (length(unit) between 1 and 24 and (target is null or target > 0 and target <= 999999999))
);
create table daybook.habit_notes (
  user_id uuid, habit_id text, cue text, craving text, behaviour text, reward text,
  has_entries boolean not null, extra jsonb not null,
  primary key (user_id,habit_id),
  foreign key (user_id,habit_id) references daybook.habits on delete cascade
);
create table daybook.habit_reflections (
  user_id uuid, habit_id text, day date, body text not null,
  primary key (user_id,habit_id,day),
  foreign key (user_id,habit_id) references daybook.habit_notes on delete cascade
);

-- New recovery snapshots share identical blocks within one owner only.
-- Earlier full snapshots remain readable in their original form.
create table daybook.backup_blocks (
  user_id uuid references auth.users(id) on delete cascade,
  id bigint generated always as identity, fingerprint bytea not null, content jsonb not null,
  primary key (user_id,id), unique (user_id,fingerprint)
);
create table daybook.backup_parts (
  user_id uuid, backup_id bigint,
  section_name text, position integer, block_id bigint not null,
  primary key (user_id,backup_id,section_name,position),
  foreign key (user_id,block_id) references daybook.backup_blocks deferrable initially deferred
);
create index parts_backup on daybook.backup_parts(backup_id);
create index parts_block on daybook.backup_parts(user_id,block_id);

-- No client-facing policies. The owner-checked functions are the only API.
alter table daybook.user_preferences enable row level security;
alter table daybook.groups enable row level security;
alter table daybook.lists enable row level security;
alter table daybook.recurrence_rules enable row level security;
alter table daybook.tasks enable row level security;
alter table daybook.habits enable row level security;
alter table daybook.habit_schedules enable row level security;
alter table daybook.habit_logs enable row level security;
alter table daybook.habit_goals enable row level security;
alter table daybook.habit_notes enable row level security;
alter table daybook.habit_reflections enable row level security;
alter table daybook.backup_blocks enable row level security;
alter table daybook.backup_parts enable row level security;
revoke all on all tables in schema daybook from public, anon, authenticated;
revoke all on all sequences in schema daybook from public, anon, authenticated;

-- Rebuild the existing version-2 API format at the boundary. The private
-- schema has no client privileges, including on these views and helper functions.
create view daybook.task_documents with (security_invoker=true) as
select user_id, id, position, extra || jsonb_build_object(
  'id',id,'title',title,'notes',notes,'date',scheduled_on,'listId',list_id,
  'completed',completed,'color',color,'order',sort_order) as item
from daybook.tasks;
create view daybook.rule_documents with (security_invoker=true) as
select user_id,id,position,extra || jsonb_build_object(
  'id',id,'title',title,'notes',notes,'frequency',frequency,'interval',repeat_interval,
  'start',starts_on,'paused',paused,'weekdays',weekdays,'excludedDates',excluded_dates) as item
from daybook.recurrence_rules;

create function daybook.habit_item(h daybook.habits, include_private boolean, include_numbers boolean,
  export_goals boolean default false) returns jsonb
language plpgsql stable set search_path = '' as $$
declare
  result jsonb; schedules jsonb; completed jsonb; amounts jsonb; goal daybook.habit_goals;
  note daybook.habit_notes; entries jsonb; history jsonb;
begin
  select jsonb_agg((case when include_private then s.extra else '{}'::jsonb end) ||
    jsonb_build_object('from',s.starts_on,'days',s.weekdays,'paused',s.paused) order by s.starts_on)
    into schedules from daybook.habit_schedules s where s.user_id=h.user_id and s.habit_id=h.id;
  select jsonb_agg(l.day order by l.completion_position) filter(where l.completed),
    jsonb_object_agg(to_char(l.day,'YYYY-MM-DD'),l.amount) filter(where include_numbers and l.amount is not null)
    into completed, amounts from daybook.habit_logs l where l.user_id=h.user_id and l.habit_id=h.id;
  result := jsonb_build_object('id',h.id,'name',h.name,'schedules',coalesce(schedules,'[]'),
    'completed',coalesce(completed,'[]'));
  if h.period is not null then result := result || jsonb_build_object('period',h.period); end if;
  if include_numbers and h.measurement_extra is not null then
    select * into strict goal from daybook.habit_goals where user_id=h.user_id and habit_id=h.id
      order by effective_on desc limit 1;
    if include_private or goal.enabled then
      result := result || jsonb_build_object('measurement',
        (case when include_private then h.measurement_extra else '{}'::jsonb end) ||
        jsonb_build_object('unit',goal.unit,'goal',goal.target,'enabled',goal.enabled,'values',coalesce(amounts,'{}')));
    end if;
    if include_private and export_goals then
      select jsonb_agg(jsonb_build_object('from',effective_on,'unit',unit,'goal',target,'enabled',enabled)
        order by effective_on) into history from daybook.habit_goals where user_id=h.user_id and habit_id=h.id;
      result := result || jsonb_build_object('goalHistory',history);
    end if;
  end if;
  if include_private then
    result := h.extra || result;
    select * into note from daybook.habit_notes where user_id=h.user_id and habit_id=h.id;
    if found then
      entries := '{}'::jsonb;
      if note.has_entries then
        select jsonb_build_object('entries',coalesce(jsonb_object_agg(to_char(day,'YYYY-MM-DD'),body),'{}'))
          into entries from daybook.habit_reflections where user_id=h.user_id and habit_id=h.id;
      end if;
      result := result || jsonb_build_object('notes', note.extra || entries ||
        jsonb_strip_nulls(jsonb_build_object('cue',note.cue,'craving',note.craving,
          'behaviour',note.behaviour,'reward',note.reward)));
    end if;
  end if;
  return result;
end;
$$;

create function daybook.document(owner_id uuid, export_goals boolean default false) returns jsonb
language sql stable set search_path = '' as $$
  select p.extra || jsonb_build_object(
    'schemaVersion',p.schema_version,'name',p.planner_name,'lastRollover',p.last_rollover,'settings',p.settings,
    'groups',coalesce((select jsonb_agg(g.extra || jsonb_build_object('id',g.id,'name',g.name) order by position)
      from daybook.groups g where g.user_id=p.user_id),'[]'),
    'lists',coalesce((select jsonb_agg(l.extra || jsonb_build_object('id',l.id,'name',l.name,'groupId',l.group_id) order by position)
      from daybook.lists l where l.user_id=p.user_id),'[]'),
    'rules',coalesce((select jsonb_agg(r.item order by position)
      from daybook.rule_documents r where r.user_id=p.user_id),'[]'),
    'tasks',coalesce((select jsonb_agg(t.item order by position)
      from daybook.task_documents t where t.user_id=p.user_id),'[]')
  ) || case when p.has_habits then
    jsonb_build_object('habits',coalesce((select jsonb_agg(daybook.habit_item(h,true,true,export_goals) order by position)
      from daybook.habits h where h.user_id=p.user_id),'[]'))
    else '{}'::jsonb end
  from daybook.user_preferences p where p.user_id=owner_id;
$$;

-- Store the small set of top-level preferences separately from collections.
create function daybook.put_preferences(owner_id uuid, doc jsonb) returns void
language plpgsql set search_path = '' as $$
begin
  insert into daybook.user_preferences as p
  values (owner_id,doc->>'name',(doc->>'schemaVersion')::integer,(doc->>'lastRollover')::date,
    doc->'settings',doc ? 'habits',doc - array['schemaVersion','name','lastRollover','settings','groups','lists','rules','tasks','habits'])
  on conflict(user_id) do update set
    planner_name=excluded.planner_name,schema_version=excluded.schema_version,
    last_rollover=excluded.last_rollover,settings=excluded.settings,has_habits=excluded.has_habits,extra=excluded.extra
    where p is distinct from excluded;
end;
$$;

-- Use one statement for large imports and recurring-task maintenance.
-- Unchanged task rows do not acquire new versions on a full planner save.
create function daybook.put_tasks(owner_id uuid, items jsonb, first_position integer default 1) returns void
language sql set search_path = '' as $$
  insert into daybook.tasks as t
    (user_id,id,position,title,notes,scheduled_on,list_id,completed,color,sort_order,extra)
  select owner_id,task->>'id',first_position+ordinality::integer-1,task->>'title',task->>'notes',(task->>'date')::date,
    task->>'listId',(task->>'completed')::boolean,task->>'color',(task->>'order')::numeric,
    task - array['id','title','notes','date','listId','completed','color','order']
  from jsonb_array_elements(items) with ordinality as rows(task,ordinality)
  on conflict(user_id,id) do update set
    position=excluded.position,title=excluded.title,notes=excluded.notes,scheduled_on=excluded.scheduled_on,
    list_id=excluded.list_id,completed=excluded.completed,color=excluded.color,sort_order=excluded.sort_order,extra=excluded.extra
    where (t.position,t.title,t.notes,t.scheduled_on,t.list_id,t.completed,t.color,t.sort_order,t.extra)
      is distinct from (excluded.position,excluded.title,excluded.notes,excluded.scheduled_on,excluded.list_id,
        excluded.completed,excluded.color,excluded.sort_order,excluded.extra);
$$;

create function daybook.put_rule(owner_id uuid, r jsonb, ord integer) returns void
language sql set search_path = '' as $$
  insert into daybook.recurrence_rules as a
    (user_id,id,position,title,notes,frequency,repeat_interval,starts_on,paused,weekdays,excluded_dates,extra)
  values (owner_id,r->>'id',ord,r->>'title',r->>'notes',r->>'frequency',(r->>'interval')::integer,
    (r->>'start')::date,(r->>'paused')::boolean,array(select jsonb_array_elements_text(r->'weekdays')::smallint),
    array(select jsonb_array_elements_text(r->'excludedDates')::date),
    r - array['id','title','notes','frequency','interval','start','paused','weekdays','excludedDates'])
  on conflict(user_id,id) do update set
    position=excluded.position,title=excluded.title,notes=excluded.notes,frequency=excluded.frequency,
    repeat_interval=excluded.repeat_interval,starts_on=excluded.starts_on,paused=excluded.paused,weekdays=excluded.weekdays,
    excluded_dates=excluded.excluded_dates,extra=excluded.extra
    where (a.position,a.title,a.notes,a.frequency,a.repeat_interval,a.starts_on,a.paused,a.weekdays,a.excluded_dates,a.extra)
      is distinct from (excluded.position,excluded.title,excluded.notes,excluded.frequency,excluded.repeat_interval,
        excluded.starts_on,excluded.paused,excluded.weekdays,excluded.excluded_dates,excluded.extra);
$$;

-- Completion and measurement are independent. Removing one leaves the other
-- intact. Only dates that actually changed are inserted, updated or removed.
create function daybook.put_logs(owner_id uuid, h jsonb) returns void
language sql set search_path = '' as $$
  merge into daybook.habit_logs as target
  using (
    select coalesce(c.day,v.day) as day, c.ord, v.amount from
      (select value::date as day, ordinality::integer as ord
       from jsonb_array_elements_text(h->'completed') with ordinality) c
      full join (select key::date as day,value::numeric as amount
       from jsonb_each(h #> '{measurement,values}')) v on v.day=c.day
  ) as incoming
  on target.user_id=owner_id and target.habit_id=h->>'id' and target.day=incoming.day
  when matched and (target.completion_position,target.amount) is distinct from (incoming.ord,incoming.amount)
    then update set completed=incoming.ord is not null,completion_position=incoming.ord,amount=incoming.amount
  when not matched by target then
    insert values (owner_id,h->>'id',incoming.day,incoming.ord is not null,incoming.ord,incoming.amount)
  when not matched by source and target.user_id=owner_id and target.habit_id=h->>'id' then delete;
$$;

create function daybook.put_habit(owner_id uuid, h jsonb, ord integer, planner_day date, restoring boolean)
returns void language plpgsql set search_path = '' as $$
declare
  hid text := h->>'id'; n jsonb := h->'notes'; m jsonb := h->'measurement';
  previous daybook.habit_goals; new_goal numeric; new_unit text; tracking boolean;
begin
  insert into daybook.habits as a
    values (owner_id,hid,ord,h->>'name',h->>'period',m - array['enabled','unit','goal','values'],
      h - array['id','name','period','schedules','completed','measurement','notes','goalHistory'])
  on conflict(user_id,id) do update set position=excluded.position,name=excluded.name,period=excluded.period,
    measurement_extra=excluded.measurement_extra,extra=excluded.extra where a is distinct from excluded;

  merge into daybook.habit_schedules as s using (
    select (value->>'from')::date as day,array(select jsonb_array_elements_text(value->'days')::smallint) as days,
      (value->>'paused')::boolean as paused,value - array['from','days','paused'] as extra
      from jsonb_array_elements(h->'schedules')
  ) as inc on s.user_id=owner_id and s.habit_id=hid and s.starts_on=inc.day
  when matched and (s.weekdays,s.paused,s.extra) is distinct from (inc.days,inc.paused,inc.extra)
    then update set weekdays=inc.days,paused=inc.paused,extra=inc.extra
  when not matched by target then insert values (owner_id,hid,inc.day,inc.days,inc.paused,inc.extra)
  when not matched by source and s.user_id=owner_id and s.habit_id=hid then delete;

  perform daybook.put_logs(owner_id,h);
  if m is null then
    delete from daybook.habit_goals where user_id=owner_id and habit_id=hid;
  else
    new_goal := (m->>'goal')::numeric;
    new_unit := m->>'unit';
    tracking := (m->>'enabled')::boolean;
    if restoring and h ? 'goalHistory' then
      -- Older exports do not contain this history. Retain known dates for
      -- those imports, including when a task-only import leaves habits alone.
      delete from daybook.habit_goals where user_id=owner_id and habit_id=hid;
      insert into daybook.habit_goals
        select owner_id,hid,(v->>'from')::date,(v->>'enabled')::boolean,v->>'unit',(v->>'goal')::numeric
        from jsonb_array_elements(h->'goalHistory') v;
    end if;
    select * into previous from daybook.habit_goals where user_id=owner_id and habit_id=hid
      order by effective_on desc limit 1;
    if (previous.enabled,previous.unit,previous.target) is distinct from (tracking,new_unit,new_goal) then
      -- Existing settings are first observed on migration day. Never invent
      -- earlier targets. Multiple edits on a given local day use its final goal.
      insert into daybook.habit_goals values
        (owner_id,hid,greatest(planner_day,previous.effective_on),tracking,new_unit,new_goal)
      on conflict (user_id,habit_id,effective_on) do update set
        enabled=excluded.enabled,unit=excluded.unit,target=excluded.target;
    end if;
  end if;

  if n is null then
    delete from daybook.habit_notes where user_id=owner_id and habit_id=hid;
  else
    insert into daybook.habit_notes as a values (owner_id,hid,n->>'cue',n->>'craving',n->>'behaviour',n->>'reward',
      n ? 'entries',n - array['cue','craving','behaviour','reward','entries'])
    on conflict(user_id,habit_id) do update set cue=excluded.cue,craving=excluded.craving,behaviour=excluded.behaviour,
      reward=excluded.reward,has_entries=excluded.has_entries,extra=excluded.extra where a is distinct from excluded;
    merge into daybook.habit_reflections as r using (
      select key::date as day,value as body from jsonb_each_text(n->'entries')
    ) as inc on r.user_id=owner_id and r.habit_id=hid and r.day=inc.day
    when matched and r.body is distinct from inc.body then update set body=inc.body
    when not matched by target then insert values (owner_id,hid,inc.day,inc.body)
    when not matched by source and r.user_id=owner_id and r.habit_id=hid then delete;
  end if;
end;
$$;

create function daybook.put_item(owner_id uuid, kind text, item jsonb, ord integer, planner_day date,
  restoring boolean default false) returns void language plpgsql set search_path = '' as $$
begin
  if jsonb_typeof(item->'id') is distinct from 'string' or item->>'id' !~ '^[a-zA-Z0-9@_-]{1,100}$'
     or ord is null or ord < 1 then raise exception 'Invalid item identifier or position.' using errcode='22023'; end if;
  case kind
    when 'groups' then
      insert into daybook.groups as g values (owner_id,item->>'id',ord,item->>'name',item-array['id','name'])
        on conflict(user_id,id) do update set name=excluded.name,position=excluded.position,extra=excluded.extra
        where g is distinct from excluded;
    when 'lists' then
      insert into daybook.lists as l values (owner_id,item->>'id',ord,item->>'name',item->>'groupId',item-array['id','name','groupId'])
        on conflict(user_id,id) do update set name=excluded.name,position=excluded.position,
          group_id=excluded.group_id,extra=excluded.extra where l is distinct from excluded;
    when 'tasks' then perform daybook.put_tasks(owner_id,jsonb_build_array(item),ord);
    when 'rules' then perform daybook.put_rule(owner_id,item,ord);
    when 'habits' then perform daybook.put_habit(owner_id,item,ord,planner_day,restoring);
    else raise exception 'Invalid collection.' using errcode='22023';
  end case;
end;
$$;

-- Full writes are the migration, imports, and the compatibility path for
-- older clients. An invalid or lossy reconstruction aborts the entire write.
create function daybook.store_document(owner_id uuid, doc jsonb, restoring boolean default false)
returns jsonb language plpgsql set search_path = '' as $$
declare kind text; r record; planner_day date; stored jsonb; expected jsonb := doc;
begin
  if doc is null or jsonb_typeof(doc) is distinct from 'object'
    or doc->>'schemaVersion' is distinct from '2' or octet_length(doc::text)>26214400
    or not doc ?& array['groups','lists','tasks','rules','settings','name','lastRollover']
    or coalesce(doc->>'name','')='' or jsonb_array_length(doc->'groups') not between 1 and 500
    or jsonb_array_length(doc->'lists')>5000 or jsonb_array_length(doc->'tasks')>100000
    or jsonb_array_length(doc->'rules')>1000 or jsonb_array_length(doc->'habits')>1000
    then raise exception 'Invalid Daybook planner.' using errcode='22023'; end if;
  planner_day := timezone(coalesce(doc#>>'{settings,timeZone}','UTC'),clock_timestamp())::date;
  perform daybook.put_preferences(owner_id,doc);

  foreach kind in array array['groups','lists','rules','habits'] loop
    for r in select value,ordinality::integer as ord from jsonb_array_elements(doc->kind) with ordinality loop
      perform daybook.put_item(owner_id,kind,r.value,r.ord,planner_day,restoring);
    end loop;
  end loop;
  perform daybook.put_tasks(owner_id,doc->'tasks');
  delete from daybook.tasks t where user_id=owner_id and t.id not in
    (select i->>'id' from jsonb_array_elements(doc->'tasks') i);
  delete from daybook.recurrence_rules rule where user_id=owner_id and not exists
    (select from jsonb_array_elements(doc->'rules') i where i->>'id'=rule.id);
  delete from daybook.habits h where user_id=owner_id and not exists
    (select from jsonb_array_elements(doc->'habits') i where i->>'id'=h.id);
  delete from daybook.lists l where user_id=owner_id and not exists
    (select from jsonb_array_elements(doc->'lists') i where i->>'id'=l.id);
  delete from daybook.groups g where user_id=owner_id and not exists
    (select from jsonb_array_elements(doc->'groups') i where i->>'id'=g.id);

  stored := daybook.document(owner_id);
  if restoring and doc ? 'habits' then
    -- A history sidecar is restored into dated rows, not routine UI state.
    expected := jsonb_set(doc,'{habits}',coalesce((
      select jsonb_agg(value-'goalHistory' order by ordinality) from jsonb_array_elements(doc->'habits') with ordinality
    ),'[]'));
    if exists(select from jsonb_array_elements(doc->'habits') as inc(h)
        left join daybook.habits a on a.user_id=owner_id and a.id=h->>'id'
        where h ? 'goalHistory' and daybook.habit_item(a,true,true,true) is distinct from h) then
      raise exception 'Goal history failed verification, nothing saved.' using errcode='22023';
    end if;
  end if;
  if stored is distinct from expected then
    raise exception 'Planner failed lossless reconstruction, nothing saved.' using errcode='22023';
  end if;
  return stored;
end;
$$;

-- Row-level check-in operation shared by owner and paired editor. A missing
-- reading is SQL NULL. Deleting the final value removes an otherwise empty log.
create function daybook.set_log(owner_id uuid, hid text, log_day date, done boolean, reading numeric)
returns void language plpgsql set search_path = '' as $$
declare ord integer;
begin
  if not done and reading is null then
    delete from daybook.habit_logs where user_id=owner_id and habit_id=hid and day=log_day;
    return;
  end if;
  if done then
    select completion_position into ord from daybook.habit_logs
      where user_id=owner_id and habit_id=hid and day=log_day;
    if ord is null then
      select coalesce(max(completion_position),0)+1 into ord from daybook.habit_logs
        where user_id=owner_id and habit_id=hid;
    end if;
  end if;
  insert into daybook.habit_logs as l values(owner_id,hid,log_day,done,ord,reading)
    on conflict(user_id,habit_id,day) do update set
      completed=excluded.completed,completion_position=excluded.completion_position,amount=excluded.amount
    where l is distinct from excluded;
end;
$$;

revoke all on all tables in schema daybook from public, anon, authenticated;
revoke all on all functions in schema daybook from public, anon, authenticated;
commit;
