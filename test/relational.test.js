import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';
import { requestPairing } from '../public/agent-client.js';
import { addDays, dateInTimeZone, newState, validateState, maintain, habitStreak, waitingTasks } from '../public/model.js';
import { CloudStore, singleChange } from '../public/cloud-store.js';
import { savePlannerChange } from '../public/sync.js';

const migration = name => readFile(new URL('../supabase/migrations/' + name + '.sql', import.meta.url), 'utf8');
const today = dateInTimeZone(new Date(), 'UTC');
const day = offset => addDays(today, offset);
const json = JSON.stringify;

function sample() {
  const state = newState(today);
  state.settings.timeZone = 'UTC';
  state.settings.extension = 'keep';
  state.extension = { revision: 3 };
  state.lists[0].color = 'indigo';
  state.rules.push({
    id: 'rule', listId: 'projects', title: 'Daily review', notes: 'series note', color: 'yellow',
    start: day(-2), end: null, frequency: 'daily', weekdays: [], interval: 1, paused: false,
    excludedDates: [day(2)], generatedThrough: null
  });
  state.tasks = Array.from({ length: 150 }, (_, i) => ({
    id: 't' + i, title: 'Synthetic task ' + i, date: i % 4 === 0 ? today : null,
    color: '', order: i, dayOrder: i + .25, listOrder: 200 - i, listId: i % 2 ? null : 'projects',
    notes: 'private task note 🍵\n' + 'text '.repeat(85), completed: i % 3 === 0,
    skipped: i % 5 === 0, completedAt: null, extension: { index: i }
  }));
  const everyDay = [0,1,2,3,4,5,6];
  state.habits = [{
    id:'walk', name:'Walk', period:'morning', schedules: [
      { from:day(-500), days:everyDay, paused:false }, { from:day(-455), days:[3], paused:true },
      { from:day(-420), days:everyDay, paused:false }
    ],
    completed: [day(-466), day(-3), day(-1), day(-2)],
    measurement: { enabled:true, unit:'steps', goal:5000, values: {
      [day(-1)]:0, [day(-2)]:5100, [day(-15)]:7024.25, [day(-100)]:4220
    } },
    notes: { cue:'private cue', craving:'private craving', behaviour:'private action', reward:'private reward',
      entries:{ [day(-1)]:'private reflection 🗒️', [day(-9)]:'' } }
  }, { id:'rest', name:'Rest', completed:[], schedules:[{from:day(-60), days:[1,4], paused:true}],
    measurement:{ enabled:false, unit:'minutes', goal:null, values:{[day(-50)]:0} }, notes:{} }];
  maintain(state, today);
  return validateState(state);
}

test('a patch represents exactly one change, with the full write path for structural changes', () => {
  const before = sample();
  const diff = fn => { const after = structuredClone(before); fn(after); return singleChange(before, after); };
  assert.deepEqual(diff(s => s.habits[0].completed.push(today)), { kind:'log', id:'walk', day:today, done:true, amount:null });
  assert.deepEqual(diff(s => { s.habits[0].measurement.values[today]=0; }),
    { kind:'log', id:'walk', day:today, done:false, amount:0 });
  assert.equal(diff(s => { s.habits[0].notes.cue='another cue'; s.habits[0].completed.push(today); }).kind, 'habits');
  assert.equal(diff(s => { s.tasks[0].title='changed'; }).kind, 'tasks');
  assert.equal(diff(s => { s.tasks[0].title='changed'; s.habits[0].name='changed'; }), undefined);
  assert.equal(diff(s => { s.tasks.pop(); }), undefined);
  assert.equal(diff(s => { s.habits.reverse(); }), undefined);
  assert.equal(diff(s => { s.settings.days=3; }), undefined);
  assert.equal(diff(s => s.habits[0].completed.reverse()).kind, 'habits');
});

test('offline verification checks habit history without printing private assertion diffs',async t => {
  const folder = await mkdtemp(join(tmpdir(),'daybook-test-'));
  t.after(() => rm(folder,{recursive:true,force:true}));
  const from = join(folder,'from.json'), to = join(folder,'to.json');
  const state = sample();
  const verify = () => spawnSync(process.execPath,[
    fileURLToPath(new URL('../scripts/verify-migration.mjs',import.meta.url)),from,to
  ],{encoding:'utf8'});
  await writeFile(from,json({state}));
  state.habits[0].goalHistory = [{from:today,goal:5000,unit:'steps',enabled:true}];
  await writeFile(to,json({state}));
  assert.equal(verify().status,0);
  state.habits[0].notes.cue = 'replacement private cue';
  await writeFile(to,json({state}));
  const mismatch = verify();
  assert.notEqual(mismatch.status,0);
  assert.match(mismatch.stderr,/habit data/);
  assert.doesNotMatch(mismatch.stderr + mismatch.stdout,/private cue|private task note/);
});

test('upgrade a populated legacy database without replacing credentials, content or backups', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const alice = crypto.randomUUID(), bob = crypto.randomUUID(), outsider = crypto.randomUUID();
  const scalar = async (sql, params=[]) => Object.values((await db.query(sql, params)).rows[0])[0];
  const login = async id => {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)", [id || '']);
    await db.exec(id ? 'set role authenticated' : 'set role anon');
  };
  const rpc = (name, args={}) => scalar(`select public.daybook_${name}(${Object.keys(args).map((k,i) => k+' => $'+(i+1))})`,
    Object.values(args).map(v => v && typeof v === 'object' ? json(v) : v));
  const agent = (action, args) => rpc('agent_'+action, args);
  const get = () => rpc('load');
  const save = (revision, state, reason='edit') => rpc('save', { expected_revision:revision, next_state:state, reason });
  const patch = (revision, changes) => rpc('apply', { expected_owner:alice, expected_revision:revision, changes });
  const checkSize = async owner => {
    await db.exec('reset role');
    assert.equal(await scalar('select document_bytes=octet_length(daybook.document(user_id)::text) from public.daybook_planners where user_id=$1', [owner]),true);
    await login(owner);
  };

  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, deleted_at timestamptz, banned_until timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;
    insert into auth.users values ('${alice}','a@example.test',now()),('${bob}','b@example.test',now()),('${outsider}','c@example.test',now());
    alter default privileges in schema public grant execute on functions to anon, authenticated;
    alter default privileges in schema public grant all on tables to anon, authenticated;`);
  for (const file of ['202611260001_daybook','202612230001_agent_pairing','202612290001_agent_edits','202612290002_agent_measurements']) {
    await db.exec(await migration(file));
  }
  await db.exec("insert into daybook_private.allowed_emails values ('a@example.test'),('b@example.test')");
  const original = sample();
  const older = structuredClone(original);
  older.name = 'Legacy copy';
  const second = structuredClone(older);
  delete second.habits;
  second.tasks[0].notes = 'another owner';
  await login(alice);
  await save(0,older);
  await save(1,original,'before-import');
  const backups = await rpc('list_backups');
  const download = id => rpc('get_backup',{backup_id:id});
  const oldBackup = await download(backups[0].id);
  assert.deepEqual(oldBackup.state,older);
  await login(bob);
  await save(0,second);
  await save(1,second);
  await login();
  const pair = await requestPairing(agent);
  await login(alice);
  assert.equal(await agent('approve',{pairing_code:pair.code,agent_name:'Test agent'}),true);
  await login();
  assert.equal(await agent('claim',{device_secret:pair.device}), true);
  await login(alice);
  const [session] = await agent('sessions');
  const permit = (feature,enabled) => agent('set_'+feature,{session_id:session.id,enabled});
  await permit('editing', true);
  await permit('measurements', true);
  const read = () => agent('read',{session_secret:pair.token});
  const poll = (rev, d=today, measuring=true) => agent('poll',{session_secret:pair.token, known_revision:rev, known_day:d, known_measuring:measuring});
  const change = (rev,command,fields) => agent('change',{session_secret:pair.token, expected_revision:rev, planner_day:today, command, fields});
  await login();
  const oldFeed = await read();
  assert.equal(oldFeed.editing.revision,2);
  await db.exec('reset role');
  await db.exec(await migration('202612290003_relational_storage'));
  const cutover = await migration('202612290004_relational_cutover');

  await t.test('a non-round-tripping source aborts the entire cutover', async () => {
    await db.query("update public.daybook_planners set data=jsonb_set(data,'{groups}',(data->'groups')||(data#>'{groups,0}')) where user_id=$1",[bob]);
    await assert.rejects(db.exec(cutover), /lossless reconstruction/);
    await db.exec('rollback');
    assert.equal(await scalar("select to_regclass('daybook.migration_source') is null"),true);
    assert.equal(await scalar('select count(*) from daybook.tasks'),0);
    await login(alice);
    assert.deepEqual(await get(), {revision:2,state:original});
    assert.deepEqual(await download(backups[0].id),oldBackup);
    await login();
    assert.deepEqual(await read(),oldFeed);
    await db.exec('reset role');
    await db.query('update public.daybook_planners set data=$2 where user_id=$1',[bob,json(second)]);
  });

  await t.test('both planners, database timestamps, old backups and every pairing field survive', async () => {
    await db.exec('create temporary table initial_grants as table daybook_private.agent_sessions');
    await db.exec(cutover);
    const [summary] = (await db.query(await readFile(new URL('../supabase/verify-relational.sql',import.meta.url),'utf8'))).rows;
    assert.equal(summary.exact_at_cutover,true);
    assert.equal(summary.sizes_match,true);
    assert.equal(summary.access_checks,true);
    assert.equal(summary.active_pairings,1);
    assert.equal(summary.readable_backups,3);
    assert.equal(await scalar(`select not exists (
      (table initial_grants except all table daybook_private.agent_sessions) union all
      (table daybook_private.agent_sessions except all table initial_grants))`),true);
    assert.equal(await scalar(`select count(*) from daybook.migration_source s join public.daybook_planners p
      using(user_id,revision,updated_at) where daybook.document(s.user_id)=s.data`),2);
    assert.equal(await scalar("select count(*) from daybook.habit_logs where amount=0"),2);
    assert.equal(await scalar('select count(*) from daybook.habit_reflections'),2);
    assert.equal(await scalar('select count(*) from daybook.habit_goals'),2);
    assert.equal(await scalar("select count(*) from daybook.habit_logs where not completed and amount is not null"),3);
    await login(alice);
    assert.deepEqual(await get(), {revision:2,state:original});
    assert.deepEqual((await download(0)).state,original);
    assert.deepEqual(await download(backups[0].id),oldBackup);
    assert.deepEqual((await rpc('list_backups')).filter(s => s.id),backups);
    await login(bob);
    assert.deepEqual(await get(), {revision:2,state:second});
    assert.deepEqual((await download(0)).state,second);
    await assert.rejects(download(backups[0].id), /Backup not found/);
    await login();
    assert.deepEqual(await read(),oldFeed);
    assert.equal(oldFeed.habits[0].streak,habitStreak(original.habits[0],today));
    assert.doesNotMatch(json(oldFeed), /private|reflection|series note|extension|goalHistory/);
  });

  await t.test('client roles cannot read private objects or bypass owner boundaries', async () => {
    const ownerOnly = ['daybook_load()', 'daybook_poll()', 'daybook_usage()', 'daybook_export()',
      'daybook_get_backup(0)', 'daybook_list_backups()', "daybook_apply(null,2,'{}')", 'daybook_save(2,null)'];
    for (const role of [null, outsider, alice]) {
      await login(role);
      for (const name of ['migration_source','tasks','groups','lists','habits','habit_logs','habit_reflections','habit_goals',
        'habit_notes','task_documents','habit_schedules','user_preferences','recurrence_rules','backup_parts','backup_blocks']) {
        await assert.rejects(db.query('select * from daybook.'+name),/permission denied/);
      }
      await assert.rejects(db.query("select daybook.document($1)",[alice]),/permission denied/);
      await assert.rejects(db.query("update public.daybook_planners set revision=0"),/permission denied/);
      if (role !== alice) {
        for (const call of ownerOnly) await assert.rejects(db.query('select '+call),/permission denied|does not have access/);
      }
    }
    await login(bob);
    await assert.rejects(patch(2,{kind:'planner',state:original,reason:'edit'}), /account changed/);
    assert.deepEqual((await rpc('poll',{known_revision:2,known_owner:alice})).state,second);
    await login();
    assert.equal(await agent('poll',{session_secret:'invalid',known_revision:2,known_day:today,known_measuring:true}),null);
    await db.exec('reset role');
    await db.query("update auth.users set banned_until=now()+interval '1 day' where id=$1",[alice]);
    await login(alice);
    await assert.rejects(get(), /does not have access/);
    assert.equal(await scalar('select count(*) from daybook_backups'),0);
    await login();
    assert.equal(await poll(2),null);
    assert.deepEqual(await change(2,'check_habit',{id:'walk',done:true}),{error:'denied'});
    await db.exec('reset role');
    await db.query("update auth.users set banned_until=null where id=$1",[alice]);
  });

  await t.test('same-revision owner refresh is tiny, account-bound and never uses local storage', async () => {
    const calls = [];
    const client = { rpc:async(name,args) => {
      const data = await rpc(name.slice('daybook_'.length),args);
      calls.push({ name, args, bytes:Buffer.byteLength(json(data)) });
      return {data, error:null};
    } };
    const store = new CloudStore(client,{owner:alice});
    await login(alice);
    const snapshot = await store.load();
    snapshot.state.tasks[0].title = 'unsaved local edit';
    const refreshed = await store.load(null, snapshot.revision);
    assert.deepEqual(refreshed,{unchanged:true,revision:2});
    assert.equal(calls[1].name,'daybook_poll');
    assert.ok(calls[0].bytes > 50000 && calls[1].bytes < 100);
    assert.deepEqual((await store.load()).state,original);
    t.diagnostic(`Full planner ${calls[0].bytes} bytes, unchanged response ${calls[1].bytes} bytes`);
    await login(bob);
    await assert.rejects(store.load(), /account changed/);
    const other = new CloudStore(client);
    assert.deepEqual((await other.load()).state,second);
    await login(alice);
    assert.deepEqual((await other.load()).state,original);
  });

  await t.test('the original editor can change only permitted records and loses access immediately on downgrade',async () => {
    await login();
    assert.deepEqual(await poll(2),{unchanged:true});
    assert.deepEqual(await poll(2,day(-1)),oldFeed);
    assert.deepEqual(await change(2,'log_habit_value',{id:'walk',unit:'steps',value:0}),{ok:true});
    assert.deepEqual(await change(2,'check_habit',{id:'walk',done:true}),{error:'stale'});
    assert.deepEqual(await change(3,'check_habit',{id:'walk',done:true}),{ok:true});
    const refreshed = await poll(2);
    assert.equal(refreshed.editing.revision,4);
    assert.equal(refreshed.editing.habits[0].measurement.todayValue,0);
    assert.equal(refreshed.habits[0].done,true);
    assert.doesNotMatch(json(refreshed), /private|reflection|extension|goalHistory/);
    assert.deepEqual(await change(4,'edit_task',{id:'t4',date:today,title:'Renamed',completed:false}),{ok:true});
    await login(alice);
    const current = await get();
    assert.equal(current.state.tasks[4].title,'Renamed');
    assert.equal(current.state.tasks[4].notes,original.tasks[4].notes);
    assert.equal(current.state.tasks[4].listId,'projects');
    assert.deepEqual(current.state.habits[0].notes,original.habits[0].notes);
    await checkSize(alice);
    await permit('measurements',false);
    await login();
    const redacted = await poll(5);
    assert.equal(redacted.editing.revision,5);
    assert.doesNotMatch(json(redacted),/measurement|private/);
    assert.deepEqual(await change(5,'log_habit_value',{id:'walk',unit:'steps',value:9}),{error:'denied'});
    await login(alice);
    await permit('editing',false);
    await login();
    const reader = await poll(5,today,false);
    assert.ok(reader.habits.length);
    assert.equal(reader.editing,undefined);
    assert.doesNotMatch(json(reader),/editing|measurement|private|revision/);
    await login(alice);
    await permit('editing',true);
    await permit('measurements',true);
  });

  await t.test('an owner check-in touches one log, handles zero, and preserves private and unrelated rows',async () => {
    await db.exec('reset role');
    const rowVersions = () => scalar(`select jsonb_build_array(
      (select jsonb_agg(t.xmin::text order by t.id) from daybook.tasks t where user_id=$1),
      (select jsonb_agg(h.xmin::text order by h.id) from daybook.habits h where user_id=$1),
      (select jsonb_agg(n.xmin::text order by n.habit_id) from daybook.habit_notes n where user_id=$1),
      (select jsonb_agg(l.xmin::text order by l.day,l.habit_id) from daybook.habit_logs l where user_id=$1 and day<>$2))`,[alice,today]);
    const before = await rowVersions();
    await login(alice);
    const entry = {kind:'log',id:'walk',day:today,done:false,amount:0};
    assert.deepEqual(await patch(5,entry),{revision:6});
    assert.equal((await get()).state.habits[0].measurement.values[today],0);
    assert.deepEqual(await patch(6,{...entry,done:true,amount:null}),{revision:7});
    assert.equal((await get()).state.habits[0].measurement.values[today],undefined);
    assert.deepEqual(await patch(7,{...entry,amount:null}),{revision:8});
    for (const fields of [{day:day(1)}, {amount:-1}, {amount:1000000000}, {id:'rest'}, {day:day(-439)}, {done:null}]) {
      await assert.rejects(patch(8,{...entry,...fields}),/Invalid habit entry/);
    }
    const current = await get();
    assert.deepEqual(current.state.habits[0],original.habits[0]);
    assert.equal(current.revision,8);
    await db.exec('reset role');
    assert.deepEqual(await rowVersions(),before);
    assert.equal(await scalar("select count(*) from daybook.habit_logs where user_id=$1 and day=$2",[alice,today]),0);
    await checkSize(alice);
  });

  await t.test('goal changes preserve prior dates, exports and imports restore history exactly',async () => {
    await db.exec('reset role');
    await db.query("update daybook.habit_goals set effective_on=$2 where user_id=$1 and habit_id='walk'",[alice,day(-2)]);
    await login(alice);
    const next = (await get()).state.habits[0];
    next.measurement.goal = 6000;
    assert.deepEqual(await patch(8,{kind:'habits',item:next,position:1}), {revision:9});
    next.measurement.goal = 7500;
    assert.deepEqual(await patch(9,{kind:'habits',item:next,position:1}), {revision:10});
    await checkSize(alice);
    const exported = (await rpc('export')).state;
    validateState(exported);
    assert.deepEqual(exported.habits[0].goalHistory,[
      {from:day(-2),unit:'steps',goal:5000,enabled:true}, {from:today,unit:'steps',goal:7500,enabled:true}
    ]);
    assert.equal((await get()).state.habits[0].goalHistory,undefined);
    const malformed = structuredClone(exported);
    malformed.habits[0].goalHistory.reverse();
    assert.throws(() => validateState(malformed), /goal history/);
    await assert.rejects(save(10,malformed,'before-import'),/Goal history failed/);
    assert.equal((await get()).revision,10);
    const replaced = await save(10,newState(today),'before-import');
    const point = (await rpc('list_backups')).find(b => b.reason==='before-import');
    const downloaded = await download(point.id);
    assert.deepEqual(downloaded.state,exported);
    const restored = await save(replaced.revision,downloaded.state,'before-import');
    assert.equal(restored.revision,12);
    assert.deepEqual((await rpc('export')).state,exported);
    assert.deepEqual((await download(0)).state,original);
    assert.deepEqual(await download(backups[0].id),oldBackup);
    await checkSize(alice);
  });

  await t.test('snapshots share unchanged blocks and integrity failures cannot return a partial backup',async () => {
    await login(alice);
    const state = (await get()).state;
    const repeated = (await rpc('export')).state;
    await save(12,state,'before-import');
    const [last] = await rpc('list_backups');
    assert.deepEqual((await download(last.id)).state,repeated);
    await db.exec('reset role');
    const stats = await scalar(`select jsonb_build_array(count(*),count(distinct block_id)) from daybook.backup_parts
      where user_id=$1 and section_name='tasks'`,[alice]);
    assert.ok(stats[0] >= 6 && stats[0] === stats[1]*2);
    await db.exec('begin');
    try {
      await db.query("delete from daybook.backup_parts where user_id=$1 and backup_id=$2 and section_name='tasks'",[alice,last.id]);
      await assert.rejects(scalar("select daybook.snapshot($1,$2)",[alice,last.id]), /integrity verification/);
    } finally { await db.exec('rollback'); }
    await login(alice);
    assert.deepEqual((await download(last.id)).state,repeated);
    const usage = await rpc('usage');
    assert.equal(usage.snapshots,(await rpc('list_backups')).length);
    assert.ok(usage.plannerBytes>50000 && usage.snapshotBytes>0);
    await checkSize(alice);
  });

  await t.test('new tasks and the first habit on an older planner respect revision, position and byte counts',async () => {
    await login(bob);
    const task = {...second.tasks[0],id:'new-id',title:'One more'};
    const push = changes => rpc('apply',{expected_owner:bob,expected_revision:2,changes});
    await assert.rejects(push({kind:'tasks',item:task,position:1}),/Item moved/);
    assert.deepEqual(await push({kind:'tasks',item:task,position:second.tasks.length+1}),{revision:3});
    assert.equal((await push({kind:'tasks',item:task,position:1})).conflict,true);
    await checkSize(bob);
    const appended = await rpc('apply',{expected_owner:bob,expected_revision:3,changes:{kind:'habits',position:1,item:original.habits[0]}});
    assert.equal(appended.revision,4);
    assert.deepEqual((await get()).state.habits,[original.habits[0]]);
    await checkSize(bob);
    await login(alice);
    assert.deepEqual((await download(0)).state,original);
    assert.equal((await get()).state.habits[0].measurement.goal,7500);
  });

  await t.test('waiting tasks round-trip across two cloud clients and exports while paired agents see only existing fields', async () => {
    await login(alice);
    const client = { rpc:async(name,args) => ({ data: await rpc(name.slice('daybook_'.length),args), error:null }) };
    const desktop = new CloudStore(client,{owner:alice}), phone = new CloudStore(client,{owner:alice});
    const snapshot = await desktop.load();
    const mobile = await phone.load();
    const capture = { type: 'capture', id: 'capture-' + crypto.randomUUID(), title: 'Ask for an update',
      date: day(2), waitingOn: 'Private reviewer', listId: 'projects', notes: 'Private context' };
    const write = async (state,revision) => {
      const result = await desktop.handle('/api/state', { method:'PUT', body:json({ state, revision }) });
      assert.equal(result.status,200);
      return result.body;
    };
    const {saved} = await savePlannerChange(snapshot,capture,write,()=>today);
    const seen = await phone.load(null,mobile.revision);
    assert.deepEqual(seen.state, saved.state);
    const [task] = waitingTasks(seen.state);
    assert.equal(task.waitingOn,capture.waitingOn);
    assert.equal(task.notes,capture.notes);
    assert.equal(task.listId,capture.listId);
    assert.deepEqual((await rpc('export')).state.tasks.at(-1), task);
    const stale = await phone.handle('/api/state',{method:'PUT',body:json(mobile)});
    assert.equal(stale.status,409);
    assert.deepEqual(waitingTasks(stale.body.state),[task]);
    await checkSize(alice);
    await login(bob);
    assert.equal(waitingTasks((await get()).state).length,0);
    await login();
    const feed = await read();
    assert.deepEqual(feed.tasks.find(x=>x.title===capture.title),{title:capture.title,date:day(2)});
    assert.doesNotMatch(json(feed), /waitingOn|Private reviewer|Private context/);
    const edit = { id:task.id, title:task.title, date:day(5), completed:false };
    assert.ok((await change(seen.revision,'edit_task',{...edit,waitingOn:'Other'})).error);
    assert.deepEqual(await change(seen.revision,'edit_task',edit), {ok:true});
    await login(alice);
    const moved = await desktop.load();
    assert.deepEqual(waitingTasks(moved.state),[{...task,date:day(5)}]);
    await permit('editing',false);
    await login();
    const readonly = await read();
    assert.deepEqual(readonly.tasks.find(x=>x.title===capture.title),{title:capture.title,date:day(5)});
    assert.doesNotMatch(json(readonly), /waitingOn|Private reviewer|Private context|editing/);
    assert.deepEqual(await change(moved.revision,'edit_task',edit),{error:'denied'});
    await login(alice);
    await permit('editing',true);
    await login();
    assert.deepEqual(await change(moved.revision,'edit_task',{...edit,completed:true}),{ok:true});
    assert.ok(!(await read()).tasks.some(t => t.title === task.title));
    await login(alice);
    const completed = await phone.load();
    assert.deepEqual(waitingTasks(completed.state),[]);
    assert.equal(completed.state.tasks.at(-1).waitingOn,task.waitingOn);
    assert.deepEqual(completed.state.habits,snapshot.state.habits);
    await checkSize(alice);
  });

  await t.test('snapshot rotation removes only expired, unreferenced blocks and keeps the migration copy',async () => {
    await login(bob);
    const tiny = newState(today);
    let current = await save(4,tiny,'before-import');
    for (let i=0; i<22; i++) {
      tiny.groups[0].name = 'Group '+i;
      current = await save(current.revision,tiny,'before-import');
    }
    const entries = await rpc('list_backups');
    assert.equal(entries.filter(b => b.reason==='before-import').length,20);
    assert.equal(entries.filter(b => b.reason==='daily').length,1);
    assert.deepEqual((await download(0)).state,second);
    assert.equal((await download(entries[0].id)).state.groups[0].name,'Group 20');
    await db.exec('reset role');
    assert.equal(await scalar(`select count(*) from daybook.backup_blocks b where not exists (
      select from daybook.backup_parts p where p.user_id=b.user_id and p.block_id=b.id)`),0);
    await login(alice);
    assert.deepEqual(await download(backups[0].id),oldBackup);
    assert.deepEqual((await download(0)).state,original);
    const latest = (await get()).revision;
    await agent('revoke',{session_id:session.id});
    await login();
    assert.equal(await poll(latest),null);
    assert.deepEqual(await change(latest,'check_habit',{id:'walk',done:true}),{error:'denied'});
  });
});
