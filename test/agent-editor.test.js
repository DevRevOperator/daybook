import test from 'node:test';
import assert from 'node:assert/strict';
import { editorView, editorForm, editFields } from '../public/agent-editor.js';
import { newState, validateState, habitStreak, changeHabitSchedule } from '../public/model.js';
import { habitForm } from '../public/habits.js';
import { setupHabitNotes } from '../public/habit-notes.js';
import { savePlannerChange } from '../public/sync.js';

const today = '2026-12-29';
const habit = {
  id:'read', name:'Read', period:'evening', schedules:[{from:'2026-12-28',days:[1,2,5],paused:false}],
  completed:['2026-12-28'], notes:{cue:'Tea & coffee', behaviour:'Read five pages', entries:{[today]:'Quiet </textarea> <script>'}}
};

test('private notes round-trip with check-ins, schedules and backups', async () => {
  const state = newState(today);
  state.habits = [structuredClone(habit)];
  const {saved} = await savePlannerChange({revision:1,state}, {
    type:'check-in',date:today,id:habit.id,name:habit.name,done:true
  }, async next=>({state:next,revision:2}),()=>today);
  const copy = JSON.parse(JSON.stringify(saved.state));
  changeHabitSchedule(copy.habits[0],today,[3,4]);
  validateState(copy);
  assert.deepEqual(copy.habits[0].notes,habit.notes);
  assert.equal(habitStreak(copy.habits[0],today),2);
  const html=habitForm(copy.habits[0],'',today,today);
  assert.match(html,/Tea &amp; coffee/);
  assert.match(html,/Quiet &lt;\/textarea&gt; &lt;script&gt;/);
  assert.doesNotMatch(habitForm({...habit,notes:undefined},'',today,today),/Quiet/);
  for (const bad of [[],{entries:{'2026-02-29':'x'}},{entries:{[today]:42}},{cue:'x'.repeat(501)},{entries:{[today]:'a'.repeat(4001)}}]) {
    copy.habits[0].notes=bad;
    assert.throws(()=>validateState(copy),/notes/);
  }
});

test('switching reflection dates preserves drafts, clearing only removes that entry', () => {
  const fields = {reflectionDate:{value:today,validity:{valid:true}},reflection:{value:habit.notes.entries[today]},
    cue:{value:habit.notes.cue},behaviour:{value:habit.notes.behaviour},craving:{value:''},reward:{value:''}};
  const list = {querySelector:()=>({})};
  const collect=setupHabitNotes({elements:fields,querySelector:()=>list},habit);
  fields.reflection.value='After tea';
  fields.reflectionDate.value='2026-12-28';
  fields.reflectionDate.onchange();
  assert.equal(fields.reflection.value,'');
  fields.reflection.value='A longer break';
  fields.reflectionDate.value=today;
  fields.reflectionDate.onchange();
  assert.equal(fields.reflection.value,'After tea');
  assert.equal(collect().entries['2026-12-28'],'A longer break');
  fields.reflection.value=' ';
  assert.deepEqual(collect().entries,{'2026-12-28':'A longer break'});
  assert.ok(habit.notes.entries[today].startsWith('Quiet'));
});

test('agent markup describes every action, distinguishes dates and never interpolates private notes', () => {
  const item = {...habit,name:'<Read> "now"',days:[1,2,5],dueToday:true,doneToday:false,effective:today};
  const task = {id:'id',title:'Send <draft>',date:today,recurring:true,notes:'Hidden'};
  const data = {today, timeZone:'Asia/Kolkata', habits:[{...item,done:false,streak:1}],editing:{tasks:[task],habits:[item]}};
  const html=editorView(data);
  for (const command of ['create_task','edit_task','create_habit','edit_habit','check_habit']) {
    assert.ok(html.includes('data-command="'+command+'"'));
    const form=editorForm(data,command,command.startsWith('create') ? undefined : command==='edit_task'?task:item);
    assert.match(form,/aria-describedby="edit-scope"/);
    assert.match(form,/role="alert"/);
    assert.doesNotMatch(form,/Hidden|Quiet|Tea &amp; coffee|<Read>|<draft>/);
  }
  assert.match(html,/Edit task Send &lt;draft&gt; on 2026-12-29/);
  assert.match(html,/data-id="read" data-due-today="true"/);
  assert.doesNotMatch(html,/Hidden|Quiet|Tea &amp; coffee|<Read>|<draft>/);
  const form = new FormData();
  form.set('name','Stretch'); form.set('period','night');
  form.append('days','2');form.append('days','5');form.set('notes','Never send');
  assert.deepEqual(editFields(form,'edit_habit',item),{id:'read',name:'Stretch',period:'night',days:[2,5]});
  assert.deepEqual(editFields(form,'check_habit',item),{id:'read',done:false});
});

test('shared progress shows the target, recorded days, missing values and zero distinctly', () => {
  const summary = { average:3456.123, logged:3, atGoal:2 };
  const measurement = { unit:'steps', goal:5000, todayValue:null, remaining:null,
    stats:{days7:summary,days30:summary,allTime:summary} };
  const item = {id:'walk',name:'Walk <outside>',period:'morning',days:[2],dueToday:true,doneToday:false,effective:today,measurement};
  const data = {today, timeZone:'Asia/Kolkata', habits:[{...item,streak:1}],editing:{tasks:[],habits:[item]}};
  const view = editorView(data);
  assert.match(view,/No entry · Goal 5,000/);
  assert.match(view,/Last 7 days · Avg 3,456.123 · 3 days logged · 2 at goal/);
  assert.match(view,/data-today-value="" data-remaining=""/);
  assert.match(view,/Set today’s total in steps for Walk &lt;outside&gt;/);
  assert.match(view,/data-command="log_habit_value"/);
  measurement.todayValue=0;
  measurement.remaining=5000;
  assert.match(editorView(data),/steps · 0 · Goal 5,000 · 5,000 to go/);
  measurement.remaining=0;
  measurement.todayValue=5100;
  assert.match(editorView(data),/Goal reached/);
  measurement.unit='"><script>';
  assert.doesNotMatch(editorView(data),/<script>/);
  item.dueToday=false;
  data.habits=[];
  assert.doesNotMatch(editorView(data),/data-command="log_habit_value"/);
  delete item.measurement;
  assert.doesNotMatch(editorView(data),/agent-progress|log_habit_value/);
});

test('a number save transmits only the selected habit, expected unit and total', () => {
  const item = {id:'walk',name:'Walk <outside>',measurement:{unit:'km',todayValue:0}};
  const html = editorForm({today,timeZone:'Asia/Kolkata'},'log_habit_value',item);
  assert.match(html,/Today’s total in km/);
  assert.match(html,/type="number" required/);
  assert.match(html,/value="0"/);
  assert.match(html,/Save total/);
  assert.doesNotMatch(html,/<outside>|type="date"|type="checkbox"/);
  const form = new FormData();
  for (const key of ['date','goal','unit','done','id','notes']) form.set(key,'unrelated');
  const read=()=>editFields(form,'log_habit_value',item);
  assert.equal(read().value,null);
  form.set('value','0');
  assert.deepEqual(read(),{id:'walk',unit:'km',value:0});
  form.set('value','3.75');
  assert.deepEqual(read(),{id:'walk',unit:'km',value:3.75});
});
