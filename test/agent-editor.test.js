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
