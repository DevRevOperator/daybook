import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { CloudStore } from '../public/cloud-store.js';
import { newState, dateInTimeZone, habitStreak, setWaiting, stopWaiting, waitingTasks } from '../public/model.js';
import { waitingLabel } from '../public/waiting.js';
import { habitCheckIn, habitReading, savePlannerChange } from '../public/sync.js';

test('cloud database isolates accounts and protects revisioned saves, captures, and backups', async t => {
  const db = new PGlite();
  const alice = '00000000-0000-4000-8000-000000000001';
  const bob = '00000000-0000-4000-8000-000000000002';
  const stranger = '00000000-0000-4000-8000-000000000003';
  try {
    await db.exec(`create role anon; create role authenticated; create schema auth;
      create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, deleted_at timestamptz, banned_until timestamptz);
      create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to authenticated, anon;
      insert into auth.users values ('${alice}','alice@example.test',now()),('${bob}','bob@example.test',now()),('${stranger}','stranger@example.test',now());`);
    for (const file of ['202611260001_daybook.sql','202612230001_agent_pairing.sql',
      '202612290001_agent_edits.sql','202612290002_agent_measurements.sql','202612290003_relational_storage.sql',
      '202612290004_relational_cutover.sql','202612290005_agent_planner.sql']) {
      await db.exec(await readFile(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8'));
    }
    await db.exec("insert into daybook_private.allowed_emails values ('alice@example.test'),('bob@example.test');");
    const login = async id => { await db.exec('reset role'); await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id || '']); await db.exec(`set role ${id ? 'authenticated' : 'anon'}`); };
    const rpc = async (name, args = {}) => {
      const entries = Object.entries(args);
      const { rows } = await db.query(`select public.${name}(${entries.map(([key], i) => `${key} => $${i + 1}`).join(',')}) as result`, entries.map(([,v]) => typeof v === 'object' ? JSON.stringify(v) : v));
      return rows[0].result;
    };
    const client = { rpc: async (name,args) => { try { return {data:await rpc(name,args),error:null}; } catch(error) {return {data:null,error};} } };
    const store = new CloudStore(client, { timeZone:'Asia/Kolkata', now:() => new Date('2026-11-26T19:00:00Z') });
    let first;

    await t.test('anonymous and unapproved accounts cannot call the planner API', async () => {
      await login(null); await assert.rejects(rpc('daybook_load'), /permission denied/);
      await login(stranger); await assert.rejects(rpc('daybook_load'), /does not have access/);
    });
    await t.test('initialization uses the planner timezone and survives stale writes', async () => {
      await login(alice);first=await store.load();
      assert.equal(first.state.lastRollover,'2026-11-27');
      assert.equal(first.state.settings.timeZone,'Asia/Kolkata');
      const changed=structuredClone(first.state);changed.name='Alice planner';
      const saved=await rpc('daybook_save',{expected_revision:first.revision,next_state:changed});
      const stale=await rpc('daybook_save',{expected_revision:first.revision,next_state:first.state});
      assert.equal(stale.conflict,true);assert.equal(stale.state.name,'Alice planner');
      assert.equal(stale.revision,saved.revision);
      await assert.rejects(db.query('update public.daybook_planners set revision = 0'),/permission denied/);
    });
    await t.test('habit history syncs through the private planner and survives a stale task save', async () => {
      const current = await store.load();
      const next = structuredClone(current.state);
      next.habits.push({id:'reading',name:'Read',schedules:[{from:'2026-11-27',days:[5],paused:false}],completed:['2026-11-27'],
        measurement:{enabled:true,unit:'pages',goal:20,values:{'2026-11-27':21}},notes:{cue:'Coffee',entries:{'2026-11-27':'Read outside'}}});
      const saved = await store.handle('/api/state', {method:'PUT', body: JSON.stringify({revision:current.revision,state:next})});
      assert.equal(saved.status, 200);
      const stale = await store.handle('/api/state', {method:'PUT', body: JSON.stringify(current)});
      assert.equal(stale.status, 409);
      assert.deepEqual(stale.body.state.habits, next.habits);
      assert.deepEqual((await store.load()).state.habits, next.habits);
      const [exported] = (await store.handle('/api/export')).body.state.habits;
      const {goalHistory, ...original} = exported;
      assert.deepEqual(original, next.habits[0]);
      assert.equal(goalHistory[0].goal, 20);
      assert.equal(goalHistory[0].unit, 'pages');
    });
    await t.test('capture retries add exactly one task and preserve a concurrent edit', async () => {
      const capture={capture_id:'capture-00000000-0000-4000-8000-000000000010',capture_title:'Inbox task',capture_notes:'A note'};
      const added=await rpc('daybook_capture',capture);const retry=await rpc('daybook_capture',capture);
      assert.equal(added.created,true);assert.equal(retry.created,false);assert.equal(retry.state.tasks.length,1);
      assert.equal(retry.state.name,'Alice planner');assert.equal(retry.state.tasks[0].date,null);
      assert.deepEqual(retry.state.habits[0].completed,['2026-11-27']);
      await assert.rejects(rpc('daybook_capture',{...capture,capture_title:'Changed retry'}),/different text/);
      await assert.rejects(rpc('daybook_capture',{...capture,capture_id:'invalid'}),/1–1,000/);
    });
    await t.test('backups are created before imports and are isolated by owner', async () => {
      const current=await rpc('daybook_load');const replacement=newState('2026-11-27');
      await rpc('daybook_save',{expected_revision:current.revision,next_state:replacement,reason:'before-import'});
      const list=await rpc('daybook_list_backups');assert.ok(list.some(b=>b.reason==='before-import'));
      const before=list.find(b=>b.reason==='before-import');
      const backup=await rpc('daybook_get_backup',{backup_id:before.id});assert.equal(backup.state.tasks[0].title,'Inbox task');
      assert.deepEqual(backup.state.habits[0].completed,['2026-11-27']);
      assert.deepEqual(backup.state.habits[0].measurement.values,{'2026-11-27':21});
      assert.equal(backup.state.habits[0].notes.entries['2026-11-27'],'Read outside');
      await login(bob);assert.equal((await rpc('daybook_load')).state,null);
      assert.equal((await db.query('select * from public.daybook_planners')).rows.length,0);
      assert.equal((await db.query('select * from public.daybook_backups')).rows.length,0);
      await assert.rejects(rpc('daybook_get_backup',{backup_id:before.id}),/Backup not found/);
      const b=await store.load();assert.equal(b.state.tasks.length,0);
      await login(alice);assert.equal((await rpc('daybook_load')).state.tasks.length,0);
    });
    await t.test('cloud transport validates state and keeps dates linked to lists', async () => {
      const current=await store.load();const next=structuredClone(current.state);next.lastRollover='2026-11-26';
      next.tasks.push({id:'linked-task',title:'Linked',notes:'Keep this note',date:'2026-11-26',listId:'projects',completed:false,completedAt:null,color:'',order:0,ruleId:null,occurrenceDate:null,createdAt:'2026-11-26T10:00:00Z'});
      const saved=await store.handle('/api/state',{method:'PUT',body:JSON.stringify({revision:current.revision,state:next})});
      assert.equal(saved.status,200);assert.equal(saved.body.state.tasks[0].date,'2026-11-27');assert.equal(saved.body.state.tasks[0].listId,'projects');
      const stale=await store.handle('/api/state',{method:'PUT',body:JSON.stringify({revision:current.revision,state:next})});assert.equal(stale.status,409);
      next.settings.timeZone='invalid';const bad=await store.handle('/api/state',{method:'PUT',body:JSON.stringify({revision:saved.body.revision,state:next})});assert.equal(bad.status,400);
      const exported=await store.handle('/api/export');assert.equal(exported.body.format,'daybook');assert.equal(exported.body.state.tasks[0].notes,'Keep this note');
    });
    await t.test('independent browsers share dated check-ins across time zones, conflicts, undo and reload', async () => {
      const now = () => new Date('2026-11-26T19:00:00Z');
      const other = () => new CloudStore({ rpc: client.rpc }, { timeZone: 'America/Los_Angeles', now });
      const second = other();
      const today = () => dateInTimeZone(now(), 'Asia/Kolkata');
      const writer = browser => async (state, revision) => {
        const { status, body } = await browser.handle('/api/state', { method: 'PUT', body: JSON.stringify({ state, revision }) });
        if (status !== 200) throw Object.assign(new Error(body.error), { status, latest: body });
        return body;
      };
      const start = await store.load();
      start.state.habits = [{
        id: 'walk', name: 'Walk', schedules: [{ from: '2026-11-25', days: [1,2,3,4,5], paused: false }],
        completed: ['2026-11-25']
      }];
      const a = await writer(store)(start.state, start.revision);
      const b = await second.load();
      assert.equal(b.state.settings.timeZone, 'Asia/Kolkata');
      assert.equal(b.state.lastRollover, today());
      assert.notEqual(dateInTimeZone(now(), second.timeZone), today());
      const mark = (copy, date, done = true) => habitCheckIn(copy.state, 'walk', date, done);
      const first = await savePlannerChange(a, mark(a, today()), writer(store), today);
      const combined = await savePlannerChange(b, mark(b, '2026-11-26'), writer(second), today);
      assert.deepEqual(combined.before, first.saved.state);
      assert.equal(habitStreak(combined.saved.state.habits[0], today()), 3);
      assert.equal(habitStreak((await other().load()).state.habits[0], today()), 3);
      const repeat = await savePlannerChange(b, mark(b, today()), writer(second), today);
      assert.equal(repeat.before, null);
      assert.equal(repeat.saved.revision, combined.saved.revision);
      const restored = await writer(second)(combined.before, combined.saved.revision);
      assert.deepEqual(restored.state.habits[0].completed, ['2026-11-25', today()]);
      await rpc('daybook_capture', {capture_id: 'capture-00000000-0000-4000-8000-000000000099', capture_title: 'Keep this task'});
      const removal = await savePlannerChange(restored, mark(restored, today(), false), writer(store), today);
      assert.deepEqual(removal.saved.state.habits[0].completed, ['2026-11-25']);
      const fresh = await other().load();
      assert.deepEqual(fresh.state, removal.saved.state);
      assert.equal(fresh.state.tasks.at(-1).title, 'Keep this task');
      assert.equal(habitStreak(fresh.state.habits[0], today()), 0);

      // Two browsers start with the same layout. One checks in immediately
      // before the other moves a habit, then after a second move.
      fresh.state.habits.push({ ...fresh.state.habits[0], id: 'tea', name: 'Tea', period: 'morning', completed: [] });
      const shared = await writer(store)(fresh.state, fresh.revision);
      const stale = await second.load();
      await savePlannerChange(shared, mark(shared, today()), writer(store), today);
      const move = { type: 'move-habit', id: 'walk', period: 'morning', targetId: 'tea', after: true };
      const reordered = await savePlannerChange(stale, move, writer(second), today);
      assert.deepEqual(reordered.saved.state.habits.map(item => item.id), ['tea', 'walk']);
      assert.deepEqual(reordered.before.habits[0].completed, ['2026-11-25', today()]);
      const another = await other().load();
      await savePlannerChange(reordered.saved, { ...move, period: 'night', targetId: null }, writer(store), today);
      const backfill = await savePlannerChange(another, mark(another, '2026-11-26'), writer(second), today);
      const persisted = (await other().handle('/api/export')).body.state;
      assert.deepEqual(persisted.habits, backfill.saved.state.habits);
      assert.equal(persisted.habits[1].period, 'night');
      assert.equal(habitStreak(persisted.habits[1], today()), 3);
      await assert.rejects(savePlannerChange(another, { ...move, period: 'afternoon', targetId: null }, writer(second), today), /another device/);
      assert.deepEqual((await store.load()).state.habits, persisted.habits);

      // One device edits the number while another updates a checkmark.
      const walk = persisted.habits[1];
      walk.measurement = {enabled:true,unit:'steps',goal:5000,values:{}};
      const ready = await writer(store)(persisted, backfill.saved.revision);
      const initial = await second.load();
      const reading = { ...habitReading(initial.state, 'walk', today()), value:4800 };
      await savePlannerChange(ready, mark(ready, today(), false), writer(store), today);
      const logged = await savePlannerChange(initial, reading, writer(second), today);
      const synced = (await other().load()).state.habits[1];
      assert.equal(synced.completed.includes(today()), false);
      assert.deepEqual(synced.measurement.values, { [today()]:4800 });
      assert.deepEqual(logged.saved.state.habits[1], synced);
      const repeatReading = await savePlannerChange(initial, reading, writer(second), today);
      assert.equal(repeatReading.before, null);
      await assert.rejects(savePlannerChange(initial, { ...reading, value:7500 }, writer(second), today), /value changed/);
      const otherDate = { ...habitReading(initial.state, 'walk', '2026-11-26'), value:0 };
      await savePlannerChange(initial, otherDate, writer(second), today);
      assert.deepEqual((await store.load()).state.habits[1].measurement.values, { [today()]:4800, '2026-11-26':0 });
    });
    await t.test('an unchanged poll still maintains future dates and rolls over at planner midnight', async () => {
      await login(alice);
      let time = '2026-11-27T18:29:00Z';
      const browser = new CloudStore(client,{owner:alice,now:() => new Date(time),timeZone:'UTC'});
      const start = await browser.load();
      const state = newState('2026-11-27');
      state.settings.timeZone = 'Asia/Kolkata';
      state.rules.push({id:'r1',title:'Daily',notes:'',start:state.lastRollover,frequency:'daily',
        interval:1,weekdays:[],excludedDates:[],paused:false,listId:'projects'});
      state.tasks.push({id:'unsent',title:'Carry over',date:state.lastRollover,notes:'',order:0,
        completed:false,color:'',listId:'projects'});
      const initial = await browser.handle('/api/state',{method:'PUT',body:JSON.stringify({state,revision:start.revision})});
      assert.equal(initial.status,200);
      const current = initial.body;
      const unchanged = await browser.load(null,current.revision);
      assert.deepEqual(unchanged,{unchanged:true,revision:current.revision});
      const future = await browser.load('2027-02-08',current.revision);
      assert.equal(future.state.rules[0].generatedThrough,'2027-02-08');
      time = '2026-11-27T18:31:00Z';
      const rolled = await browser.load('2027-02-08',future.revision);
      assert.equal(rolled.state.lastRollover,'2026-11-28');
      assert.equal(rolled.state.tasks[0].date,'2026-11-28');
      assert.equal(rolled.state.tasks[0].listId,'projects');
      assert.equal(rolled.state.tasks.filter(task => task.id==='r1@2026-11-28').length,1);
      assert.deepEqual(await browser.load(null,rolled.revision),{unchanged:true,revision:rolled.revision});
    });
    await t.test('a single waiting occurrence becomes due at planner midnight on both devices and survives recovery', async () => {
      await login(alice);
      let time = '2026-11-28T18:29:59Z';
      const device = timeZone => new CloudStore(client,{owner:alice,now:() => new Date(time),timeZone});
      const desktop = device('America/Los_Angeles'), phone = device('Asia/Tokyo');
      const start = await desktop.load();
      const id = 'r1@2026-11-28';
      const update = async (snapshot, importing = false) => {
        const saved = await desktop.handle('/api/state',{method:'PUT',body:JSON.stringify({...snapshot, importing})});
        assert.equal(saved.status,200);
        return saved.body;
      };
      const item = start.state.tasks.find(task => task.id === id);
      item.notes = 'Only this review';
      setWaiting(start.state,item,'Review team','2026-11-29');
      const saved = await update(start);
      const before = await phone.load();
      assert.deepEqual(waitingTasks(before.state),[item]);
      assert.equal(waitingLabel(item,before.state.lastRollover),'Waiting on Review team');
      time = '2026-11-28T18:30:00Z';
      const [a,b] = await Promise.all([desktop.load(null,saved.revision),phone.load(null,before.revision)]);
      assert.equal(a.state.lastRollover,'2026-11-29');
      assert.equal(a.revision,saved.revision+1);
      assert.deepEqual(a.state,b.state);
      const [due] = waitingTasks(a.state);
      assert.equal(waitingLabel(due,a.state.lastRollover),'Follow up with Review team');
      assert.equal(a.state.tasks.filter(t => t.id===id).length,1);
      assert.equal(a.state.tasks.filter(t => t.ruleId==='r1' && t.date===due.date && !t.skipped).length,1);
      stopWaiting(due,a.state.lastRollover);
      const cleared = await update(a,true);
      assert.deepEqual(waitingTasks((await phone.load()).state),[]);
      const point = (await rpc('daybook_list_backups')).find(b=>b.reason==='before-import');
      const backup = await rpc('daybook_get_backup',{backup_id:point.id});
      assert.deepEqual(waitingTasks(backup.state),[item]);
      await update({revision:cleared.revision,state:backup.state},true);
      assert.deepEqual(waitingTasks((await phone.load()).state),[item]);
      await login(bob);
      await assert.rejects(rpc('daybook_get_backup',{backup_id:point.id}),/Backup not found/);
    });
  } finally { await db.close(); }
});

test('timezone dates do not inherit the cloud server timezone', () => {
  const now=new Date('2026-11-26T20:00:00Z');
  assert.equal(dateInTimeZone(now,'Asia/Kolkata'),'2026-11-27');
  assert.equal(dateInTimeZone(now,'America/Los_Angeles'),'2026-11-26');
});
