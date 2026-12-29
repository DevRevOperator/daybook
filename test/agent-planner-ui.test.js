import test from 'node:test';
import assert from 'node:assert/strict';
import { planView, planForm, planItem, planFields, setupPlanForm } from '../public/agent-planner.js';
import { editorView } from '../public/agent-editor.js';
import { entry } from '../public/connected-agents.js';
import { newState } from '../public/model.js';

const today='2026-12-29', yesterday='2026-12-28', tomorrow='2026-12-30';
const task={id:'due',title:'Send & review',waitingOn:'Design <team> "J"',date:today,listId:'projects',
  rolledFrom:'2026-12-26',completed:false,color:'green',order:1,notes:'Confidential </textarea><script>'};
const habit={id:'walk',name:'Walk',period:'morning',completed:[yesterday],
  schedules:[{from:'2026-10-01',days:[1,2,3],paused:false}],notes:{cue:'After breakfast',entries:{[yesterday]:'Rain & sun'}},
  measurement:{enabled:true,unit:'steps',goal:5000,values:{[yesterday]:0}}};
const planner={...newState(today),tasks:[
  {...task,id:'later',date:'2027-01-21',waitingOn:'Vendor',rolledFrom:null},
  task,{...task,id:'late',date:yesterday,waitingOn:'Finance',rolledFrom:null},
  {...task,id:'completed',completed:true},{...task,id:'skip',skipped:true},
  {...task,id:'unplaced',date:null,listId:null,waitingOn:undefined},
  {...task,id:'plain',date:today,waitingOn:undefined,listOrder:12,dayOrder:2}],
  habits:[habit],rules:[{id:'r',title:'Weekly meeting',start:today,frequency:'weekly',paused:false,weekdays:[2]}]};
const data={today,timeZone:'Asia/Kolkata',planner,canPlan:true,
  habits:[{id:'walk',name:'Walk',period:'morning',done:false,streak:2}],
  editing:{tasks:[task],habits:[{id:'walk',name:'Walk',period:'morning',days:[1,2,3],dueToday:true,doneToday:false}]}};
const values = obj=>{const f=new FormData();for(const [k,v] of Object.entries(obj)){
  for(const field of [].concat(v)) f.append(k,field);
}return f;};

test('follow-up queue exposes the exact person, planner day and original date once, safely',()=>{
  const html=planView(data);
  assert.match(html,/data-time-zone="Asia\/Kolkata"/);
  assert.match(html,/data-follow-up="true">New follow-up/);
  const due=html.split('aria-label="Follow up now"')[1].split('</ul>')[0];
  assert.deepEqual([...due.matchAll(/data-id="([^"]+)"/g)].map(m=>m[1]),['late','due']);
  assert.match(due,/Overdue/);
  assert.match(due,/data-field="waitingOn">Design &lt;team&gt; &quot;J&quot;/);
  assert.match(due,/data-field="followUpDate" datetime="2026-12-29"/);
  assert.match(due,/data-field="rolledFrom" datetime="2026-12-26"/);
  assert.match(due,/data-field="notes">Confidential &lt;\/textarea&gt;&lt;script&gt;/);
  assert.doesNotMatch(html,/<script>|<team>/);
  assert.match(html,/Upcoming follow-ups[\s\S]*Vendor[\s\S]*2027-01-21/);
  assert.match(html,/Completed tasks \(1\)/);
  assert.match(html,/Skipped occurrences \(1\)/);
  for (const {id} of planner.tasks) assert.equal(html.split('data-id="'+id+'"').length,2);
  assert.doesNotMatch(editorView(data),/Finance|Design|Vendor|Confidential|After breakfast|waitingOn|New follow-up/);
});

test('task forms preserve notes and links, accept Inbox and completion, and only move the requested ordering axis',()=>{
  assert.equal(planItem(data,'edit_task','due'),task);
  assert.equal(planItem(data,'edit_task','missing'),undefined);
  const create=planForm(data,'create_task',undefined,true);
  assert.match(create,/name="waitingOn"[^>]*required/);
  assert.match(create,/name="date" value="2026-12-30"[^>]*required/);
  assert.match(create,/Save follow-up/);
  const form=planForm(data,'edit_task',task);
  assert.match(form,/Projects/);
  assert.match(form,/Confidential &lt;\/textarea&gt;&lt;script&gt;/);
  assert.doesNotMatch(form,/<script>|<team>/);
  const fields={title:'  Review  ',date:today,waitingOn:' Review desk ',listId:'projects',notes:task.notes,color:task.color};
  assert.deepEqual(planFields(values(fields),'create_task',null,planner),{...fields,title:'Review',waitingOn:'Review desk'});
  assert.throws(()=>planFields(values({...fields,date:''}),'create_task',null,planner),/follow-up date/);
  const edit=patch=>planFields(values({...fields,...patch}),'edit_task',task,planner);
  assert.deepEqual(edit({completed:'on',waitingOn:'',date:'',listId:''}),{
    id:'due',title:'Review',date:null,waitingOn:null,listId:null,notes:task.notes,color:task.color,completed:true});
  assert.equal(edit({dayPlacement:'last'}).dayOrder,3);
  assert.equal(edit({listPlacement:'last'}).listOrder,13);
  assert.equal(edit({listPlacement:'first'}).dayOrder,undefined);
  assert.equal(edit({listPlacement:'first'}).listOrder,-1);
  assert.throws(()=>edit({dayPlacement:'first',date:'',waitingOn:''}),/Choose a day/);
  assert.throws(()=>edit({listPlacement:'last',listId:''}),/Choose a list/);
});

test('adding a contact to a completed task reopens it and starts a timely follow-up',()=>{
  const label={},save={};
  const e={waitingOn:{value:'',setCustomValidity(v){this.error=v;}},completed:{checked:true},
    date:{value:yesterday,closest:()=>({querySelector:()=>label})}};
  setupPlanForm({elements:e,querySelector:()=>save},'edit_task',{completed:true,date:yesterday},today);
  assert.equal(e.completed.checked,true);
  e.waitingOn.value='Team';e.waitingOn.oninput();
  assert.equal(e.completed.checked,false);
  assert.equal(e.date.value,tomorrow);
  assert.equal(e.date.min,today);
  assert.equal(e.date.required,true);
  assert.equal(label.textContent,'Follow-up date');
  assert.equal(save.textContent,'Save follow-up');
  e.waitingOn.value=' ';e.waitingOn.oninput();
  assert.match(e.waitingOn.error,/Enter a name/);
  e.waitingOn.value='';e.waitingOn.oninput();
  assert.equal(e.date.required,false);
  assert.equal(e.waitingOn.error,'');
  assert.equal(save.textContent,'Save task');
});

test('dated habit history keeps zero distinct from empty, and rest days submit only the reflection',()=>{
  assert.equal(planItem(data,'edit_habit_day','walk'),habit);
  assert.equal(planItem(data,'check_habit','walk'),data.editing.habits[0]);
  const html=planForm(data,'edit_habit_day',habit);
  assert.match(html,/0 steps/);
  assert.match(html,/Rain &amp; sun/);
  assert.match(html,/max="2026-12-29"/);
  const e={date:{value:today},value:{},done:{},reflection:{}};
  const rest={},previous={dataset:{day:yesterday}};
  setupPlanForm({elements:e,querySelector:()=>rest,querySelectorAll:()=>[previous]},'edit_habit_day',habit,today);
  previous.onclick();
  assert.equal(e.value.value,0);
  assert.equal(e.done.checked,true);
  assert.equal(e.reflection.value,'Rain & sun');
  e.date.value='2026-12-27';e.date.onchange();
  assert.ok(e.value.disabled && e.done.disabled && !rest.hidden);
  const save=patch=>planFields(values(patch),'edit_habit_day',habit,planner);
  assert.deepEqual(save({date:e.date.value,done:'on',value:'12',reflection:'A break'}),
    {id:'walk',date:e.date.value,reflection:'A break'});
  assert.deepEqual(save({date:yesterday,value:'0',done:'on',reflection:'Rain & sun'}),
    {id:'walk',date:yesterday,done:true,value:0,unit:'steps'});
  assert.deepEqual(save({date:today,value:''}),{id:'walk',date:today,done:false,value:null,unit:'steps'});
  const update=planFields(values({name:'Walk',days:[1,2,3],period:'night',cue:'After lunch',enabled:'on',unit:'steps',goal:5500}),'edit_habit',habit,planner);
  assert.deepEqual(update.notes,{cue:'After lunch'});
  assert.equal(update.measurement.goal,5500);
  assert.deepEqual(update.days,[1,2,3]);
});

test('list, group and repeat controls use the selected record only and require confirmation for removal',()=>{
  assert.equal(planItem(data,'edit_rule','r'),planner.rules[0]);
  assert.equal(planItem(data,'edit_list','projects'),planner.lists[0]);
  assert.equal(planItem(data,'edit_group','work'),planner.groups[0]);
  assert.deepEqual(planFields(values({name:'Work',position:2}),'edit_group',planner.groups[0],planner),{id:'work',name:'Work',position:2});
  assert.throws(()=>planFields(values({frequency:'weekly'}),'create_rule',null,planner),/weekday/);
  for(const [name,item] of [['stop_rule',planner.rules[0]],['delete_group',planner.groups[0]],
    ['delete_list',planner.lists[0]],['delete_task',task]]){
    assert.match(planForm(data,name,item),/name="confirm"/);
    assert.throws(()=>planFields(values({}),name,item,planner),/Confirm/);
    assert.deepEqual(planFields(values({confirm:'on',user_id:'other'}),name,item,planner),{id:item.id});
  }
});

test('only active claimed connections offer full access and the owner can always revoke it',()=>{
  const session={name:'Test <agent>',id:'a',approvedAt:today,expiresAt:'2027-01-20',canPlan:false};
  assert.match(entry(session),/Allow full planner access for Test &lt;agent&gt;/);
  for(const extra of [{pending:true},{expired:true},{revokedAt:today}]){
    assert.doesNotMatch(entry({...session,...extra}),/data-planner|data-permission|data-numbers/);
  }
  const elevated=entry({...session,canPlan:true,canEdit:true,canMeasure:true,lastWriteAt:today,lastCommand:'edit_habit_day',writes:2});
  assert.match(elevated,/Return to read-only/);
  assert.match(elevated,/Edited a habit day/);
  assert.match(elevated,/data-revoke/);
  assert.doesNotMatch(elevated,/data-numbers|data-permission|<agent>/);
});
