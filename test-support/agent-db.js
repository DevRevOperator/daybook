import { PGlite } from '@electric-sql/pglite';
import { readFile, readdir } from 'node:fs/promises';
import { addDays, dateInTimeZone, newState, validateState } from '../public/model.js';
import { requestPairing } from '../public/agent-client.js';

// A fresh, isolated Postgres database. No connection string or remote auth.
export async function agentDatabase({beforePlanner = false} = {}) {
  const db = new PGlite();
  const alice = crypto.randomUUID(), bob = crypto.randomUUID();
  const today = dateInTimeZone(new Date(),'Asia/Kolkata');
  const day = offset => addDays(today,offset);
  await db.exec(`create role anon; create role authenticated; create schema auth;
    create table auth.users(id uuid primary key, email text, email_confirmed_at timestamptz, deleted_at timestamptz, banned_until timestamptz);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid $$;
    grant usage on schema auth to authenticated,anon;
    insert into auth.users values ('${alice}','alice@example.test',now()),('${bob}','bob@example.test',now());
    alter default privileges in schema public grant execute on functions to anon,authenticated;`);
  const directory = new URL('../supabase/migrations/',import.meta.url);
  const files = (await readdir(directory)).filter(f=>f.endsWith('.sql')).sort();
  const migration = await readFile(new URL('202612290005_agent_planner.sql',directory),'utf8');
  for (const name of files) {
    if (beforePlanner && name==='202612290005_agent_planner.sql') break;
    await db.exec(await readFile(new URL(name,directory),'utf8'));
  }
  await db.exec("insert into daybook_private.allowed_emails values ('alice@example.test'),('bob@example.test')");
  const login = async owner => {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub',$1,false)",[owner || '']);
    await db.exec(owner ? 'set role authenticated' : 'set role anon');
  };
  const rpc = async (name,args={})=>{
    if (![name,...Object.keys(args)].every(x=>/^[a-z_]+$/.test(x))) throw Error('Invalid fixture command');
    const keys = Object.keys(args).map((k,i)=>k+' => $'+(i+1)).join(',');
    const values = Object.values(args).map(v=>v!=null && typeof v==='object'?JSON.stringify(v):v);
    return (await db.query(`select public.daybook_${name}(${keys}) as result`,values)).rows[0].result;
  };
  const agent = (action,args)=>rpc('agent_'+action,args);
  const pair = async (label,owner=alice) => {
    await login();
    const p = await requestPairing(agent);
    await login(owner);
    if (!await agent('approve',{pairing_code:p.code,agent_name:label})) throw Error('Approval failed');
    const {id} = (await agent('sessions')).find(g=>g.name===label);
    await login();
    if (!await agent('claim',{device_secret:p.device})) throw Error('Claim failed');
    return {id,token:p.token};
  };
  for (const owner of [alice,bob]) {
    const state = newState(today);
    state.settings.timeZone='Asia/Kolkata';
    state.settings.extra='Only settings';
    const task = {id:'proposal',title:owner===alice?'Proposal':'Other account',listId:'projects',
      completed:false,notes:'Existing notes',date:day(2),waitingOn:'Review team',order:1,color:'blue',extra:'Only extension'};
    state.tasks.push(task,{...task,id:'other',date:day(12),title:'Longer wait',waitingOn:'Design team'},
      {id:'inbox',title:'Unscheduled',date:null,listId:null,completed:false,notes:'',order:2,color:''});
    state.habits.push({id:'steps', name:'Walk',period:'morning',
      schedules:[{from:day(-10),days:[0,1,2,3,4,5,6],paused:false}],completed:[day(-1)],
      notes:{cue:'After breakfast',entries:{[day(-2)]:'A good walk'}},
      measurement:{enabled:true,goal:5000,unit:'steps',values:{[day(-1)]:5301}}});
    await login(owner);
    await rpc('save',{expected_revision:0,next_state:validateState(state)});
  }
  return {alice,bob,db,migration,today,day,login,rpc,agent,pair};
}
