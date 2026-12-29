import test from 'node:test';
import assert from 'node:assert/strict';
import { agentDatabase } from '../test-support/agent-db.js';
import { addDays, occursOn, validateState, waitingTasks } from '../public/model.js';

test('full planner grants keep the original pairing, validate single changes and protect recovery',async t=>{
  const {alice,bob,db,migration,today,day,login,rpc,agent,pair} = await agentDatabase({beforePlanner:true});
  t.after(()=>db.close());
  const a = await pair('First');
  const b = await pair('Second');
  const permit = async (action,enabled,session=a,owner=alice)=>{
    await login(owner);
    const ok=await agent('set_'+action,{session_id:session.id,enabled});
    await login();
    return ok;
  };
  for (const s of [a,b]) {
    await permit('editing',true,s);
    await permit('measurements',true,s);
  }
  const read = (s=a)=>agent('read',{session_secret:s.token});
  const poll = (action,rev)=>agent(action,{session_secret:a.token,known_revision:rev,known_day:today,known_measuring:true});
  const load = async (who=alice)=>{
    await login(who);
    const snapshot = await rpc('load');
    validateState(snapshot.state);
    assert.equal((await rpc('usage')).plannerBytes,(await db.query('select octet_length($1::jsonb::text) as n',[JSON.stringify(snapshot.state)])).rows[0].n);
    await login();
    return snapshot;
  };
  const initial = await load(), unrelated = await load(bob);
  const before=await read();
  let revision=before.editing.revision;
  const change=(command,fields,version=revision,s=a,date=today)=>agent('change',{
    session_secret:s.token,expected_revision:version,planner_day:date,command,fields});
  const save=async(command,fields)=>{
    const result=await change(command,fields);
    assert.equal(result.ok,true,command+': '+JSON.stringify(result));
    if (!result.unchanged) revision++;
    const doc=await load();
    assert.equal(doc.revision,revision);
    return result.id || fields.id;
  };
  await t.test('rollback rehearsal, installation and permission upgrades preserve content, expiry and other sessions',async()=>{
    await db.exec('reset role');
    await db.exec(migration.replace(/commit;\s*$/,'rollback;'));
    await login();
    assert.deepEqual(await read(),before);
    await db.exec('reset role');
    await db.exec(migration);
    await login();
    assert.deepEqual(await read(),before);
    await assert.rejects(agent('set_planner',{session_id:a.id,enabled:true}),/permission denied/);
    await assert.rejects(db.query('select daybook.agent_plan_view($1)',[alice]),/permission denied/);
    await assert.rejects(rpc('list_backups'),/permission denied/);
    assert.equal(await permit('planner',true,a,bob),false);
    assert.equal(await permit('planner',true),true);
    const view=await poll('poll',revision);
    assert.equal(view.canPlan,true);
    assert.equal(view.expiresAt,before.expiresAt);
    assert.deepEqual(view.tasks,[{title:'Proposal',date:day(2),waitingOn:'Review team'}]);
    assert.equal(view.editing.tasks[1].waitingOn,'Design team');
    assert.equal(view.planner.tasks[0].notes,'Existing notes');
    assert.equal(view.planner.habits[0].notes.entries[day(-2)],'A good walk');
    assert.equal(view.planner.habits[0].measurement.values[day(-1)],5301);
    assert.doesNotMatch(JSON.stringify(view),/Only extension|Only settings|Other account|token_hash|user_id|agent_sessions/);
    assert.deepEqual(await poll('plan_poll',revision),{unchanged:true});
    assert.doesNotMatch(JSON.stringify(await read(b)),/waitingOn|Review team|Design team|Existing notes|After breakfast|Unscheduled/);
    assert.deepEqual(await load(),initial);
    assert.deepEqual(await change('edit_task',{id:'proposal',waitingOn:'New'},revision,b),{error:'invalid'});
  });
  await t.test('creation, partial edits, following up, clearing and reopening retain linked notes and reject stale writes',async()=>{
    const skipped=await save('create_task',{title:'Missed occurrence',date:today});
    await login(alice);
    const previous=await rpc('load');
    previous.state.tasks.find(t=>t.id===skipped).skipped=true;
    await rpc('save',{expected_revision:revision,next_state:previous.state});
    revision++;
    await login();
    await save('edit_task',{id:skipped,waitingOn:'Printing',date:day(10)});
    assert.ok(waitingTasks((await load()).state).some(t=>t.id===skipped));
    const id=await save('create_task',{title:'New wait',date:day(1),waitingOn:'  Devon  ',notes:'One\nTwo',listId:'projects',color:'green'});
    assert.deepEqual((await read()).tasks[0],{title:'New wait',date:day(1),waitingOn:'Devon'});
    assert.deepEqual(await change('edit_task',{id,date:day(6)},revision-1),{error:'stale'});
    assert.deepEqual(await change('edit_task',{id,date:day(6)},revision,a,day(-1)),{error:'stale'});
    await save('edit_task',{id,date:today,waitingOn:'Logistics',dayOrder:-1,listOrder:9});
    const due=(await read()).planner.tasks.find(item=>item.id===id);
    assert.equal(due.notes,'One\nTwo');
    assert.equal(due.listId,'projects');
    assert.equal(due.waitingOn,'Logistics');
    assert.equal(due.dayOrder,-1);
    assert.equal(due.listOrder,9);
    await save('edit_task',{id,completed:true});
    assert.ok(!(await read()).tasks.some(t=>t.title==='New wait'));
    await save('edit_task',{id,completed:false});
    assert.ok(waitingTasks((await load()).state).some(t=>t.id===id));
    await save('edit_task',{id,waitingOn:null});
    assert.equal((await read()).planner.tasks.find(t=>t.id===id).waitingOn,undefined);
    await save('edit_task',{id:'inbox',date:day(9),waitingOn:'Ops'});
    await save('edit_task',{id:'inbox',date:null});
    assert.equal((await read()).planner.tasks.find(t=>t.id==='inbox').waitingOn,undefined);
    await save('create_task',{title:'No date',date:null});
  });
  await t.test('the server rejects unknown, oversized, invalid and cross-boundary fields without changing the planner',async()=>{
    const snapshot=await load();
    for (const fields of [{waitingOn:' '},{waitingOn:'A\nB'},{waitingOn:'😃'.repeat(51)},
      {waitingOn:'Ops',date:null},{date:'2027-02-29'},{listId:'missing'},{completed:'true'},
      {notes:'a'.repeat(50001)},{title:'x'.repeat(1001)},{waitingOn:{name:'a'}},{user_id:bob},
      {ruleId:'r'},{color:'<svg>'},{canPlan:true},{skipped:true},{notes:3},{title:'\u00a0'},{date:day(-1)}]) {
      assert.deepEqual(await change('edit_task',{id:'proposal',...fields}),{error:'invalid'});
    }
    for (const command of ['set_planner','export','daybook_save','save','import','delete_all','edit_settings','revoke','approve','delete_habit']) {
      assert.deepEqual(await change(command,{}),{error:'invalid'});
    }
    assert.deepEqual(await change('create_task',{id:'custom',title:'bad'}),{error:'invalid'});
    assert.deepEqual(await change('delete_task',{id:'proposal',state:{}}),{error:'invalid'});
    assert.deepEqual(await load(),snapshot);
  });

  await t.test('historical readings, notes, check-ins, goals, scheduling, archive and restore protect previous days',async()=>{
    const id=await save('create_habit',{name:'Pages',period:'evening',days:[0,1,2,3,4,5,6],start:day(-4),position:1,
      notes:{cue:'Tea',behaviour:'Read'},measurement:{enabled:true,goal:20,unit:'pages'}});
    const get=async()=>(await read()).planner.habits.find(h=>h.id===id);
    assert.equal((await read()).planner.habits[0].id,id);
    await save('edit_habit_day',{id,date:day(-1),value:0,done:true,unit:'pages',reflection:'Zero'});
    await save('edit_habit_day',{id,date:today,value:3,unit:'pages'});
    assert.deepEqual((await get()).completed,[day(-1)]);
    await save('check_habit',{id,done:true});
    await save('log_habit_value',{id,value:22,unit:'pages'});
    await save('edit_habit',{id,notes:{reward:'Fresh start'},measurement:{goal:23},days:[1],period:'night',paused:true});
    const h=await get();
    assert.equal(h.schedules.at(-1).from,day(1));
    assert.equal(h.schedules.at(-1).paused,true);
    assert.equal(h.notes.cue,'Tea');
    assert.equal(h.notes.entries[day(-1)],'Zero');
    assert.equal(h.notes.reward,'Fresh start');
    assert.equal(h.measurement.values[day(-1)],0);
    assert.equal(h.measurement.values[today],22);
    assert.equal(h.goalHistory.at(-1).goal,23);
    await save('edit_habit_day',{id,date:day(-1),value:null,unit:'pages',reflection:''});
    assert.deepEqual((await get()).measurement.values,{[today]:22});
    assert.equal((await get()).notes.entries[day(-1)],undefined);
    await save('edit_habit',{id,paused:false,position:2});
    assert.equal((await get()).schedules.at(-1).paused,false);
    for(const patch of [{unit:'minutes'},{enabled:null},{goal:0},{values:{[today]:0}},{goal:-1}]){
      assert.deepEqual(await change('edit_habit',{id,measurement:patch}),{error:'invalid'});
    }
    for(const patch of [{date:day(1),done:true},{date:day(-6),done:true},{date:today,done:'true'},
      {date:today,unit:'pages',value:-2},{date:today,value:5},{date:today,unit:'minutes',value:5},
      {date:today,reflection:'x'.repeat(4001)}]){
      assert.deepEqual(await change('edit_habit_day',{id,...patch}),{error:'invalid'});
    }
    for (const patch of [{notes:{entries:{}}},{notes:{cue:'x'.repeat(501)}},{days:[]},{days:[0,0]},
      {period:'late'},{start:today},{schedules:[]}]) assert.deepEqual(await change('edit_habit',{id,...patch}),{error:'invalid'});
  });
  await t.test('groups and lists can be created, moved and removed while preserving the original task',async()=>{
    const groupId=await save('create_group',{name:'Launch',position:1});
    const listId=await save('create_list',{name:'Drafts',groupId,position:1});
    await save('edit_group',{id:groupId,name:'Launch updates',position:2});
    await save('edit_list',{id:listId,name:'Review',groupId:'work',position:2});
    assert.equal((await read()).planner.lists[1].id,listId);
    await save('edit_task',{id:'proposal',listId});
    assert.deepEqual(await change('edit_list',{id:listId,groupId:'missing'}),{error:'invalid'});
    assert.deepEqual(await change('create_group',{name:'a',position:42}),{error:'invalid'});
    await save('delete_list',{id:listId});
    const proposal=(await load()).state.tasks.find(t=>t.id==='proposal');
    assert.equal(proposal.listId,null);
    assert.equal(proposal.waitingOn,'Review team');
    await save('create_list',{name:'New list',groupId});
    await save('delete_group',{id:groupId});
    assert.ok(!(await read()).planner.lists.some(l=>l.groupId===groupId));
  });
  await t.test('repeats match Daybook generation, and a waiting occurrence survives editing or stopping the rule',async()=>{
    const id=await save('create_rule',{title:'Review',start:today,frequency:'daily',interval:1,notes:'Series',listId:'projects'});
    const occurrence=id+'@'+today;
    await save('edit_task',{id:occurrence,notes:'Keep this one'});
    await save('edit_rule',{id,paused:true});
    await save('edit_rule',{id,paused:false});
    assert.equal((await load()).state.tasks.find(item=>item.id===occurrence).notes,'Keep this one');
    await save('edit_task',{id:occurrence,date:day(3),waitingOn:'Proofreader'});
    const get=async()=>(await load()).state;
    assert.deepEqual((await get()).rules[0].excludedDates,[today]);
    assert.equal((await get()).tasks.find(t=>t.id===occurrence).ruleId,null);
    for(const frequency of ['weekly','monthly','weekdays','yearly','daily']){
      await save('edit_rule',{id,frequency,interval:2,weekdays:[0,1,3,5],title:'Review again'});
      const state=await get(), rule=state.rules[0];
      const wanted=Array.from({length:36},(_,i)=>day(i)).filter(d=>occursOn(rule,d));
      assert.deepEqual(state.tasks.filter(t=>t.ruleId===id).map(t=>t.date),wanted);
      assert.equal(state.tasks.filter(t=>t.id===occurrence).length,1);
    }
    await save('edit_rule',{id,paused:true});
    assert.ok(!(await get()).tasks.some(t=>t.ruleId===id));
    await save('edit_rule',{id,paused:false});
    const next=(await get()).tasks.find(t=>t.ruleId===id);
    await save('delete_task',{id:next.id});
    assert.ok((await get()).rules[0].excludedDates.includes(next.occurrenceDate));
    await save('stop_rule',{id});
    assert.equal((await get()).rules.length,0);
    assert.equal((await get()).tasks.find(t=>t.id===occurrence).waitingOn,'Proofreader');
    for(const patch of [{frequency:'aliens'},{frequency:'weekly',weekdays:[]},{interval:0},{interval:'3'},{end:day(-1)}]){
      assert.deepEqual(await change('create_rule',{title:'Draft',start:today,frequency:'daily',...patch}),{error:'invalid'});
    }
    await login(alice);
    const checkpoints=(await rpc('list_backups')).filter(r=>r.reason==='before-agent');
    assert.equal(checkpoints.length,10);
    const restored=await rpc('get_backup',{backup_id:checkpoints[0].id});
    assert.equal(restored.state.rules[0].id,id);
    validateState(restored.state);
    await login(bob);
    await assert.rejects(rpc('get_backup',{backup_id:checkpoints[0].id}),/Backup not found/);
    await login();
    await assert.rejects(rpc('get_backup',{backup_id:checkpoints[0].id}),/permission denied/);
  });
  await t.test('downgrades, expiry, owner removal and revocation invalidate all wider reads and writes',async()=>{
    assert.deepEqual(await load(bob),unrelated);
    const attempt=()=>change('edit_task',{id:'proposal',waitingOn:'Changed'});
    assert.equal(await permit('measurements',false),true);
    assert.equal(await permit('measurements',true),true);
    const limited=await poll('plan_poll',revision);
    assert.equal(limited.canPlan,undefined);
    assert.equal(limited.planner,undefined);
    assert.doesNotMatch(JSON.stringify(limited),/Review team|Existing notes|After breakfast/);
    assert.deepEqual(await attempt(),{error:'invalid'});
    await permit('planner',true);
    await permit('editing',false);
    assert.equal((await read()).planner,undefined);
    assert.deepEqual(await attempt(),{error:'denied'});
    await permit('planner',true);
    await permit('planner',false);
    const basic=await read();
    assert.equal(basic.canMeasure,undefined);
    assert.equal(basic.editing,undefined);
    await permit('planner',true);
    await db.exec("reset role; delete from daybook_private.allowed_emails where email='alice@example.test'");
    await login();
    assert.equal(await read(),null);
    assert.deepEqual(await attempt(),{error:'denied'});
    await db.exec("reset role; insert into daybook_private.allowed_emails values ('alice@example.test')");
    await login(alice);
    const row=(await agent('sessions')).find(s=>s.id===a.id);
    assert.ok(row.canPlan);
    assert.equal(row.writes,revision-initial.revision-1); // one owner edit
    assert.equal(row.lastCommand,'stop_rule');
    await agent('revoke',{session_id:a.id});
    await login();
    assert.equal(await poll('plan_poll',revision),null);
    assert.equal(await read(),null);
    assert.deepEqual(await attempt(),{error:'denied'});
    await permit('planner',true,b);
    await db.exec("reset role; update daybook_private.agent_sessions set expires_at=now()-interval '1 day'");
    await login();
    assert.equal(await read(b),null);
    assert.equal(await permit('planner',true,b),false);
    assert.deepEqual(await change('edit_task',{id:'proposal',notes:'x'},revision,b),{error:'denied'});
  });
});

test('monthly and annual date boundaries match the app on leap years and short months',async t=>{
  const {db} = await agentDatabase();
  t.after(()=>db.close());
  await db.exec('reset role');
  for (const [frequency,start] of [['monthly','2028-01-31'],['yearly','2028-02-29'],['weekly','2028-12-31']]){
    const r={frequency,start,interval:1,weekdays:[0,1,6],excludedDates:[addDays(start,8)]};
    const rows=(await db.query(`select to_char($2::date+i,'YYYY-MM-DD') as day,daybook.agent_occurs($1::jsonb,$2::date+i) as due
      from generate_series(0,400) i`,[JSON.stringify(r),start])).rows;
    for(const {day,due} of rows) assert.equal(due,occursOn(r,day),frequency+' on '+day);
  }
});
