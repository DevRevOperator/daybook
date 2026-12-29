import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { requestPairing } from '../public/agent-client.js';
import { dateInTimeZone, addDays, newState, habitStreak, validateState } from '../public/model.js';
import { phoneMenu } from '../public/mobile.js';

test('agent page is independent of owner authentication', async () => {
  const source = await Promise.all(['agent.html', 'agent-client.js', 'agent.js'].map(file =>
    readFile(new URL('../public/' + file, import.meta.url), 'utf8')));
  assert.doesNotMatch(source.join(''), /storage\.js['"]|vendor\/supabase|location\.(search|hash)|localStorage|console\.|daybook_load/);
  assert.match(source[0], /Content-Security-Policy/);
  assert.match(source[1], /credentials: 'omit'/);
  assert.match(source[1], /method: 'POST'/);
  assert.match(phoneMenu(true), /Connected agents/);
  assert.doesNotMatch(phoneMenu(false), /Connected agents/);
});

test('browser approval, limited reminder access and revocation in Postgres', async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const alice = crypto.randomUUID(), bob = crypto.randomUUID(), stranger = crypto.randomUUID();
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, deleted_at timestamptz, banned_until timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema auth to authenticated, anon;
    insert into auth.users values ('${alice}','alice@example.test',now()),('${bob}','bob@example.test',now()),('${stranger}','other@example.test',now());
    alter default privileges in schema public grant execute on functions to anon, authenticated;`);
  for (const file of ['202611260001_daybook.sql', '202612230001_agent_pairing.sql', '202612290001_agent_edits.sql']) {
    await db.exec(await readFile(new URL('../supabase/migrations/' + file, import.meta.url), 'utf8'));
  }
  await db.exec("insert into daybook_private.allowed_emails values ('alice@example.test'),('bob@example.test')");
  const login = async id => {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id || '']);
    await db.exec(id ? 'set role authenticated' : 'set role anon');
  };
  const rpc = async (action, args = {}) => {
    const params = Object.keys(args).map((k,i) => k + ' => $' + (i+1));
    return (await db.query(`select public.daybook_agent_${action}(${params}) as result`, Object.values(args))).rows[0].result;
  };
  const approve = code => rpc('approve', { pairing_code: code, agent_name: 'Browser' });
  const claim = device => rpc('claim', { device_secret: device });
  const read = token => rpc('read', { session_secret: token });
  const expire = async () => {
    await db.exec("reset role; update daybook_private.agent_sessions set expires_at = now() - interval '1 second'");
    await login();
  };
  const zone = 'Pacific/Kiritimati', today = dateInTimeZone(new Date(), zone);
  const day = n => addDays(today, n);
  const state = newState(today);
  state.settings.timeZone = zone;
  state.tasks = [
    { title: 'Today', date: today }, { title: 'Past', date: day(-3) }, { title: 'Week', date: day(7) },
    { title: 'Hidden later', date: day(8) }, { title: 'Hidden undated', date: null },
    { title: 'Hidden done', date: today, completed: true }, { title: 'Hidden skipped', date: today, skipped: true }
  ].map((task,i) => ({ id:'t'+i, listId:'projects', color:'', order:i, completed:false, notes:'Hidden notes', ...task }));
  const schedule = (from, paused = false, days = [0,1,2,3,4,5,6]) => ({from, days, paused});
  state.habits = [
    { name: 'Read', schedules: [schedule(day(-6)), schedule(day(-4), true), schedule(day(-1))], completed: [day(-5), day(-1)] },
    { name: 'Walk', period: 'morning', schedules: [schedule(day(-3))], completed: [day(-1),today] },
    { name: 'Weekly', schedules: [schedule(day(-15), false, [new Date(today).getUTCDay()])], completed: [day(-7)] },
    { name: 'Hidden paused', schedules: [schedule(today,true)], completed: [] },
    { name: 'Hidden future', schedules: [schedule(day(1))], completed: [] }
  ];
  state.habits.forEach((h,i) => h.id='h'+i);
  state.habits[0].notes = {cue:'Private cue', entries:{[today]:'Personal reflection'}};
  state.habits[0].measurement = { enabled:true, unit:'private_unit', goal:30, values:{[today]:23847} };
  validateState(state);
  await login(alice);
  await db.query('select daybook_save(0,$1)', [JSON.stringify(state)]);
  await login();
  const p = await requestPairing(rpc);
  assert.match(p.code, /^[A-F0-9]{12}$/);
  assert.notEqual(p.device, p.token);
  assert.ok(Date.parse(p.expiresAt) - Date.now() <= 300000);

  await t.test('only the confirmed owner can approve, and an approved code is single-use', async () => {
    assert.equal(await claim(p.device), false);
    assert.equal(await read(p.token), null);
    for (const op of [() => approve(p.code), () => rpc('sessions'), () => rpc('revoke', {session_id:alice})]) {
      await assert.rejects(op(), /permission denied/);
    }
    await login(stranger);
    await assert.rejects(approve(p.code), /does not have access/);
    await login(alice);
    assert.equal(await approve(p.code.slice(0,10)), false);
    assert.equal(await approve(p.code), true);
    assert.equal(await approve(p.code), false);
    await assert.rejects(read(p.token), /permission denied/);
    const [grant] = await rpc('sessions');
    assert.ok(grant.pending);
    assert.deepEqual(Object.keys(grant).sort(), ['approvedAt','canEdit','expired','expiresAt','id','lastCommand','lastReadAt','lastWriteAt','name','pending','reads','revokedAt','writes']);
    assert.equal(grant.canEdit,false);
    assert.equal(await rpc('set_editing',{session_id:grant.id,enabled:true}),false);
    await login(bob);
    assert.deepEqual(await rpc('sessions'), []);
    assert.equal(await rpc('revoke', { session_id: grant.id }), false);
  });

  await t.test('approval must be claimed once with the independent device secret', async () => {
    await login();
    assert.equal(await read(p.token), null);
    for (const value of [p.code, p.token, '', null]) assert.equal(await claim(value), false);
    assert.equal(await claim(p.device), true);
    assert.equal(await claim(p.device), false);
    for (const value of [p.code, p.device, '', null]) assert.equal(await read(value), null);
    await db.exec('reset role');
    const stored = (await db.query('select * from daybook_private.agent_sessions')).rows[0];
    assert.equal(stored.code_hash, null);
    assert.equal(stored.device_hash, null);
    assert.equal(stored.token_hash.length, 32);
    assert.equal(new Date(stored.expires_at) - new Date(stored.approved_at), 30 * 86400000);
    await login();
  });

  await t.test('only projected data leaves Postgres, with matching timezone and streaks', async () => {
    const data = await read(p.token);
    assert.deepEqual(data, {
      today, timeZone: zone, expiresAt: data.expiresAt,
      tasks: [{title:'Past',date:day(-3)}, {title:'Today',date:today}, {title:'Week',date:day(7)}],
      habits: state.habits.slice(0,3).map(h => ({name:h.name,period:h.period || 'other',
        done:h.completed.includes(today), streak:habitStreak(h,today)}))
    });
    for (const query of ['select daybook_load()', 'select daybook_save(1,null)', "select daybook_capture('x','x')",
      'select daybook_list_backups()', 'select daybook_get_backup(1)', 'select * from daybook_planners',
      'select * from daybook_backups', 'select * from daybook_private.agent_sessions',
      'update daybook_planners set revision=10']) await assert.rejects(db.query(query), /permission denied/);
    await login(alice);
    const [grant] = await rpc('sessions');
    assert.equal(grant.reads, 1);
    assert.ok(grant.lastReadAt);
    assert.deepEqual((await db.query('select daybook_load() as data')).rows[0].data, {revision:1,state});
    await assert.rejects(db.query('select * from daybook_private.agent_sessions'), /permission denied/);
  });

  const change = (command,fields,version,token=p.token,date=today) => rpc('change',{
    session_secret:token, expected_revision:version, planner_day:date, command, fields:JSON.stringify(fields)
  });
  const task = {title:'Read a chapter', date:day(2)};
  const habit = {name:'Breathe', period:'morning', days:[1,3,5], start:day(1)};
  await t.test('editing is owner-controlled per browser, with private notes on both kinds of item', async () => {
    const [grant] = await rpc('sessions');
    const set = enabled => rpc('set_editing',{session_id:grant.id,enabled});
    await login(bob);
    assert.equal(await set(true),false);
    await login();
    await assert.rejects(set(true), /permission denied/);
    assert.deepEqual(await change('create_task',task,1),{error:'denied'});
    await login(alice);
    assert.equal(await set(true),true);
    await login();
    assert.deepEqual(await change('create_task',task,1,p.device),{error:'denied'});
    const view = await read(p.token);
    assert.equal(view.editing.revision,1);
    assert.deepEqual(view.editing.tasks.map(t=>t.id),['t1','t0','t2','t3']);
    assert.deepEqual(view.editing.habits.map(h=>h.id),['h0','h1','h2','h4']);
    assert.doesNotMatch(JSON.stringify(view), /Private cue|Personal reflection|Hidden notes|Hidden paused|Hidden undated|projects|entries|notes|private_unit|23847|measurement/);
    for (const [cmd,fields] of [
      ['create_task',{...task,notes:'secret'}],['create_task',{...task,title:' '}],['create_task',{...task,title:'😃'.repeat(501)}],
      ['create_task',{...task,date:'2027-02-29'}],['create_task',{...task,date:day(-1)}],['create_task',{...task,title:null}],
      ['create_habit',{...habit,days:[2,2]}],['create_habit',{...habit,days:['1']}],['create_habit',{...habit,days:[]}],
      ['create_habit',{...habit,period:'bad'}],['create_habit',{...habit,notes:{}}],['delete_task',{id:'t0'}],
      ['check_habit',{id:'h4',done:true}],['check_habit',{id:'h0',done:true,date:day(-1)}],
      ['edit_habit',{id:'h0',name:'Test',days:[0],period:'night',notes:{}}],
      ['edit_habit',{id:'h0',name:'Test',days:[0],period:'night',measurement:{}}],
      ['edit_task',{id:'t0',...task,completed:false,listId:null}]
    ]) assert.deepEqual(await change(cmd,fields,1),{error:'invalid'},cmd);
    for (const id of ['t4','t5','t6','unknown']) {
      assert.deepEqual(await change('edit_task',{id,...task,completed:true},1),{error:'stale'});
    }
    assert.deepEqual(await change('create_task',task,1,p.token,day(-1)),{error:'stale'});
    assert.deepEqual(await change('create_task',task,1),{ok:true});
    assert.deepEqual(await change('create_task',task,1),{error:'stale'});
    assert.deepEqual(await change('edit_task',{id:'t0',...task,completed:true},2),{ok:true});
    assert.deepEqual(await change('create_habit',habit,3),{ok:true});
    assert.deepEqual(await change('check_habit',{id:'h0',done:true},4),{ok:true});
    assert.deepEqual(await change('check_habit',{id:'h0',done:true},5),{ok:true,unchanged:true});
    assert.deepEqual(await change('edit_habit',{id:'h0',name:'Read nightly',period:'night',days:[0]},5),{ok:true});
    await login(alice);
    const result=(await db.query('select daybook_load() as data')).rows[0].data;
    assert.equal(result.revision,6);
    const saved=validateState(result.state);
    assert.equal(saved.tasks.length,state.tasks.length+1);
    assert.equal(saved.tasks[0].listId,'projects');
    assert.equal(saved.tasks[0].notes,'Hidden notes');
    assert.equal(saved.tasks[0].completed,true);
    assert.equal(saved.tasks[0].date,day(2));
    assert.equal(saved.habits.at(-1).name,'Breathe');
    assert.equal(saved.habits[0].schedules.at(-1).from,day(1));
    assert.deepEqual(saved.habits[0].notes,state.habits[0].notes);
    assert.deepEqual(saved.habits[0].measurement,state.habits[0].measurement);
    assert.deepEqual(saved.habits[0].completed,[day(-5),day(-1),today]);
    assert.deepEqual(saved.settings,state.settings);
    const [audit]=await rpc('sessions');
    assert.equal(audit.writes,5);
    assert.equal(audit.lastCommand,'edit_habit');
    assert.equal(await set(false),true);
    await login();
    assert.equal((await read(p.token)).editing,undefined);
    assert.deepEqual(await change('create_task',task,6),{error:'denied'});
    await login(alice);
    await set(true);
    await login();
  });

  await t.test('disabled accounts, allowlist removal and revocation block working tokens', async () => {
    for (const status of ["banned_until=now() + interval '1 day'",'deleted_at=now()','email_confirmed_at=null']) {
      await db.exec('reset role; update auth.users set ' + status);
      await login();
      assert.equal(await read(p.token), null);
      assert.deepEqual(await change('create_task',task,6),{error:'denied'});
      await db.exec('reset role; update auth.users set banned_until=null, deleted_at=null, email_confirmed_at=now()');
    }
    await db.exec("reset role; delete from daybook_private.allowed_emails where email='alice@example.test'");
    await login();
    assert.equal(await read(p.token), null);
    await db.exec("reset role; insert into daybook_private.allowed_emails values ('alice@example.test')");
    await login(alice);
    const [grant] = await rpc('sessions');
    assert.equal(await rpc('revoke', {session_id:grant.id}), true);
    await login();
    assert.deepEqual(await change('create_task',task,6),{error:'denied'});
    assert.equal(await read(p.token), null);
    assert.equal(await claim(p.device), false);
  });

  await t.test('expired codes, late claims and expired tokens cannot be used', async () => {
    const late = await requestPairing(rpc);
    await expire();
    await login(alice);
    assert.equal(await approve(late.code), false);
    for (const mode of ['expire before claim','expire after claim','disconnect','revoke before claim']) {
      await login();
      const pair = await requestPairing(rpc);
      await login(alice);
      assert.equal(await approve(pair.code), true);
      if (mode === 'revoke before claim') await rpc('revoke', { session_id:(await rpc('sessions'))[0].id });
      await login();
      if (mode === 'expire before claim') await expire();
      if (mode === 'disconnect' || mode === 'expire after claim') {
        assert.equal(await claim(pair.device), true);
        assert.ok(await read(pair.token));
        if (mode === 'disconnect') await rpc('disconnect', {session_secret:pair.token});
        else await expire();
      }
      assert.equal(await claim(pair.device), false);
      assert.equal(await read(pair.token), null);
    }
  });
  await t.test('issuance is bounded', async () => {
    for (let i = 0; i < 60; i++) if (!await requestPairing(rpc)) break;
    assert.equal(await requestPairing(rpc), null);
  });
});
