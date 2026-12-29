import test from 'node:test';
import assert from 'node:assert/strict';
import { addDays, captureTask, isInboxTask, isWaiting, maintain, moveTask, newState, setWaiting,
  stopWaiting, tasksInList, unlinkLists, validateState, waitingTasks } from '../public/model.js';
import { followUpDay, waitingBadge, waitingFields, waitingLabel, waitingList, waitingShortcuts } from '../public/waiting.js';
import { phonePage } from '../public/mobile.js';
import { savePlannerChange } from '../public/sync.js';
import { singleChange } from '../public/cloud-store.js';

const today = '2026-12-31';
const tomorrow = addDays(today, 1);
const capture = { type: 'capture', id: 'capture-00000000-0000-4000-a000-000000000055',
  title: 'Review the proposal', date: tomorrow, listId: 'projects', notes: 'Keep this note', waitingOn: '  Maya Kim  ' };

function fixture() {
  const state = newState(today);
  captureTask(state, capture, today);
  const task = state.tasks[0];
  task.listId = capture.listId;
  task.color = 'blue';
  return { state, task };
}

test('a follow-up is one dated task with its original identity, list and independent order', () => {
  const { state, task } = fixture();
  const before = structuredClone(state);
  setWaiting(state, task, capture.waitingOn, tomorrow);
  assert.deepEqual(task, { ...before.tasks[0], date: tomorrow, waitingOn: 'Maya Kim' });
  assert.deepEqual(singleChange(before, state), { kind: 'tasks', item: task, position: 1 });
  assert.deepEqual(tasksInList(state, 'projects'), [task]);
  assert.equal(isInboxTask(task), false);
  assert.deepEqual(waitingTasks(state), [task]);
  assert.equal(waitingLabel(task, today), 'Waiting on Maya Kim');
  assert.equal(waitingLabel(task, tomorrow), 'Follow up with Maya Kim');
  assert.equal(followUpDay(tomorrow, today), 'Tomorrow');
  assert.equal(followUpDay(today, today), 'Today');
  assert.match(followUpDay('2027-01-02', today), /2027/);
  assert.equal(new Set([...waitingShortcuts('2026-12-25').matchAll(/data-follow-up="([^"]+)"/g)].map(m => m[1])).size, 3);
  validateState(state);
});

test('a missed follow-up rolls forward once, retains context, and respects disabled rollover', () => {
  const { state, task } = fixture();
  setWaiting(state, task, 'Maya', tomorrow);
  const noRoll = structuredClone(state);
  noRoll.settings.autoRollover = false;
  const monday = '2027-01-04';
  maintain(state, monday);
  maintain(state, monday);
  assert.equal(state.tasks.length, 1);
  assert.equal(task.date, monday);
  assert.equal(task.rolledFrom, tomorrow);
  assert.deepEqual(waitingTasks(state), [task]);
  maintain(noRoll, monday);
  assert.equal(noRoll.tasks[0].date, tomorrow);
  assert.match(waitingList(noRoll, monday), /Follow up now/);
  setWaiting(state, task, 'Maya', addDays(monday, 3));
  assert.equal(task.rolledFrom, undefined);
  assert.equal(task.notes, capture.notes);
});

test('waiting survives list and day moves, unlinking, early completion and reopening', () => {
  const { state, task } = fixture();
  setWaiting(state, task, 'Design', tomorrow);
  moveTask(state, task.id, 'date:2027-01-06');
  moveTask(state, task.id, 'list:someday');
  assert.equal(task.date, '2027-01-06');
  assert.equal(task.waitingOn, 'Design');
  unlinkLists(state, ['someday']);
  assert.equal(task.listId, null);
  assert.equal(isWaiting(task), true);
  task.completed = true;
  assert.equal(waitingTasks(state).length, 0);
  assert.equal(waitingBadge(task, today), '');
  maintain(state, '2027-01-08');
  assert.equal(task.date, '2027-01-06');
  task.completed = false;
  assert.equal(isWaiting(task), true);
  moveTask(state, task.id, 'inbox');
  assert.equal(isInboxTask(task), true);
  assert.equal(task.waitingOn, undefined);
  assert.equal(task.date, null);
  setWaiting(state, task, 'Design', tomorrow);
  stopWaiting(task, today);
  assert.equal(task.date, today);
  assert.equal(task.waitingOn, undefined);
  validateState(state);
});

test('moving a completed task to Waiting reopens it, but editing a finished follow-up keeps it finished', () => {
  const { state, task } = fixture();
  const done = { completed: true, completedAt: '2026-12-31T11:30:00Z' };
  Object.assign(task, done);
  setWaiting(state, task, 'Reviewer', tomorrow);
  assert.equal(task.completed, false);
  assert.equal(task.completedAt, null);
  assert.deepEqual(waitingTasks(state), [task]);
  Object.assign(task, done);
  setWaiting(state, task, 'Review team', tomorrow);
  assert.equal(task.completedAt, done.completedAt);
  assert.equal(task.waitingOn, 'Review team');
  assert.deepEqual(waitingTasks(state), []);
});

test('a waiting occurrence separates from the series, keeping its notes through future generation and skips', () => {
  const state = newState(today);
  const rule = { id: 'daily', title: 'Standup', listId: 'projects', notes: 'Recap', frequency: 'daily',
    start: today, interval: 1, paused: false, weekdays: [], excludedDates: [] };
  state.rules.push(rule);
  maintain(state, today);
  const first = state.tasks[0];
  first.notes = 'Only this meeting';
  setWaiting(state, first, 'Team', tomorrow);
  assert.equal(first.ruleId, null);
  assert.equal(first.occurrenceDate, null);
  assert.deepEqual(rule.excludedDates, [today]);
  rule.generatedThrough = null;
  maintain(state, '2027-01-03');
  assert.equal(state.tasks.filter(t => t.id === first.id).length, 1);
  assert.equal(first.date, '2027-01-03');
  assert.equal(first.notes, 'Only this meeting');
  assert.equal(waitingTasks(state).length, 1);
  assert.equal(state.tasks.filter(t => t.date === first.date && t.ruleId && !t.skipped).length, 1);
  assert.ok(state.tasks.filter(t => t.ruleId).every(t => !t.waitingOn));
  validateState(state);
});

test('Waiting sorts by follow-up date without altering existing task order or including done or skipped rows', () => {
  const { state, task } = fixture();
  setWaiting(state, task, 'One', tomorrow);
  state.tasks.push({ ...task, id: 'b', date: today, waitingOn: 'Two' },
    { ...task, id: 'c', skipped: true }, { ...task, id: 'd', completed: true });
  const before = structuredClone(state);
  assert.deepEqual(waitingTasks(state).map(t => t.id), ['b', task.id]);
  const html = waitingList(state, today);
  assert.ok(html.indexOf('Follow up now') < html.indexOf('Upcoming'));
  assert.match(html, /Two · Projects/);
  assert.doesNotMatch(html, /data-task="[cd]"/);
  assert.deepEqual(state, before);
});

test('person, task and list names are escaped on desktop and phone, with no private notes or person on earlier days', () => {
  const { state, task } = fixture();
  const unsafe = 'Alex <img src=x> & "Sales"';
  setWaiting(state, task, unsafe, tomorrow);
  task.title = 'Plan <script>';
  state.lists[0].name = 'A <svg onload=x>';
  const earlier = phonePage(state, 'tasks', today, today);
  assert.doesNotMatch(earlier, /Alex|Plan &lt;script/);
  assert.match(earlier, /Waiting 1/);
  for (const html of [waitingList(state, today), waitingBadge(task, today), waitingFields(task, false),
    phonePage(state, 'tasks', tomorrow, tomorrow)]) {
    assert.doesNotMatch(html, /<img|<script|<svg onload|Keep this note/);
    assert.match(html, /Alex &lt;img src=x&gt; &amp; &quot;Sales&quot;/);
  }
  assert.match(phonePage(state, 'tasks', tomorrow, tomorrow), /Follow up with Alex/);
  assert.doesNotMatch(phonePage(state, 'habits', tomorrow, tomorrow), /Alex|Waiting 1/);
});

test('invalid follow-up details are rejected before touching the task, including on backup import', () => {
  const { state, task } = fixture();
  const before = structuredClone(state);
  for (const invalid of ['', ' ', 'a'.repeat(101), 'two\nlines', false, null, ['Maya']]) {
    assert.throws(() => setWaiting(state, task, invalid, tomorrow), /person/);
    assert.throws(() => validateState({ ...state, tasks: [{ ...task, waitingOn: invalid }] }), /person/);
  }
  for (const date of [null, '2027-02-29', 'not-a-day']) assert.throws(() => setWaiting(state, task, 'Name', date), /follow-up date/);
  assert.deepEqual(state, before);
  const legacy = { ...task, waitingOn: 'Maya', date: null };
  assert.equal(isWaiting(legacy), false);
  validateState({ ...state, tasks: [legacy] });
});

test('concurrent capture retries preserve another edit, never duplicate a task or overwrite a reschedule', async () => {
  const initial = { revision: 1, state: newState(today) };
  const latest = { revision: 2, state: newState(today) };
  latest.state.lists[0].name = 'Design';
  let calls = 0;
  const write = async (state, revision) => {
    calls++;
    if (revision === 1) throw Object.assign(new Error('Conflict'), {status:409,latest});
    return { state, revision: revision + 1 };
  };
  const { before, saved } = await savePlannerChange(initial, capture, write, () => today);
  assert.equal(calls, 2);
  assert.deepEqual(before, latest.state);
  assert.equal(saved.state.tasks[0].waitingOn, 'Maya Kim');
  assert.equal(saved.state.tasks[0].listId, 'projects');
  assert.equal(saved.state.lists[0].name, 'Design');
  saved.state.tasks[0].date = '2027-01-09';
  const retry = await savePlannerChange(saved, capture, assert.fail, () => today);
  assert.equal(retry.before, null);
  assert.equal(retry.saved.state.tasks.length, 1);
  assert.equal(retry.saved.state.tasks[0].date, '2027-01-09');
  await assert.rejects(savePlannerChange(initial, {...capture, listId:'gone'}, assert.fail, () => today), /valid date or list/);
  await assert.rejects(savePlannerChange(initial, {...capture, waitingOn:'   '}, assert.fail, () => today), /person/);
  assert.deepEqual(initial.state.tasks, []);
});
