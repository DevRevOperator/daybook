import test from 'node:test';
import assert from 'node:assert/strict';
import { newState, configureMeasurement, habitAverage, habitStreak, validateState, changeHabitSchedule } from '../public/model.js';
import { habitPage, habitForm, habitManager } from '../public/habits.js';
import { phonePage } from '../public/mobile.js';
import { readingForm } from '../public/habit-measurements.js';
import { savePlannerChange, habitReading, habitCheckIn } from '../public/sync.js';

const today = '2026-12-01';
const settings = { enabled: true, unit: 'steps', goal: 5000 };
function planner() {
  const state = newState(today);
  state.habits = [{ id: 'walk', name: 'Walk', completed: [], notes: { cue: 'After lunch' },
    schedules: [{ from: '2026-11-01', days: [1, 2, 3, 4, 5], paused: false }] }];
  configureMeasurement(state.habits[0], settings);
  return { state, revision: 1 };
}
const log = (snapshot, value, date = today, fields = {}) =>
  savePlannerChange(snapshot, { ...habitReading(snapshot.state, 'walk', date), value, ...fields }, write, () => today);
const write = (state, revision) => ({ state, revision: revision + 1 });

test('averages include zero, exclude gaps and future dates, and use calendar windows across months', () => {
  const values = { '2026-11-01': 10, '2026-11-02': 20, '2026-11-24': 30, '2026-11-25': 0, [today]: 50, '2026-12-02': 9000 };
  assert.deepEqual(habitAverage(values, today, 7), { count: 2, average: 25 });
  assert.deepEqual(habitAverage(values, today, 30), { count: 4, average: 25 });
  assert.deepEqual(habitAverage(values, today), { count: 5, average: 22 });
  assert.deepEqual(habitAverage({}, today, 7), { count: 0, average: null });
});

test('numbers and check-ins can change together or separately without changing prior notes', async () => {
  const logged = await log(planner(), 6100);
  assert.equal(habitStreak(logged.saved.state.habits[0], today), 0);
  const corrected = await log(logged.saved, 4820, today, { done: true });
  assert.equal(habitStreak(corrected.saved.state.habits[0], today), 1);
  const state = corrected.saved.state;
  const unchecked = await savePlannerChange(corrected.saved, habitCheckIn(state, 'walk', today, false), write, () => today);
  assert.deepEqual(unchecked.saved.state.habits[0].measurement.values, { [today]: 4820 });
  const earlier = await log(corrected.saved, 0, '2026-11-30');
  const cleared = await log(earlier.saved, null);
  const habit = cleared.saved.state.habits[0];
  assert.deepEqual(habit.completed, [today]);
  assert.deepEqual(habit.measurement.values, { '2026-11-30': 0 });
  assert.equal(habit.notes.cue, 'After lunch');
  assert.deepEqual(cleared.before, earlier.saved.state);
});

test('pausing tracking, changing goals, scheduling edits and backup round trips retain past numbers', async () => {
  const { saved } = await log(planner(), 3.25);
  const habit = saved.state.habits[0];
  configureMeasurement(habit, null);
  assert.doesNotMatch(habitPage([habit], today, today), /habit-reading/);
  await assert.rejects(log(saved, 10), /Reopen/);
  assert.throws(() => configureMeasurement(habit, { ...settings, unit: 'km' }), /original unit/);
  configureMeasurement(habit, { ...settings, goal: null });
  changeHabitSchedule(habit, today, [1, 3, 5]);
  const restored = validateState(JSON.parse(JSON.stringify(saved.state))).habits[0];
  assert.deepEqual(restored.measurement.values, { [today]: 3.25 });
  assert.match(habitForm(restored, '', today, today), /December · 3.25 steps/);
});

test('bad values, invalid dates, rest days and future readings are rejected', async () => {
  for (const v of [-1, NaN, Infinity, 1e12, '100', false, {}]) await assert.rejects(log(planner(), v));
  for (const day of ['2026-11-31', '2026-11-29', '2026-12-02']) await assert.rejects(log(planner(), 7, day));
  for (const change of [{unit:''}, {goal:0}, {goal:-1}, {values:[]}, {values:{invalid:1}}, {enabled:'true'}]) {
    const { state } = planner();
    Object.assign(state.habits[0].measurement, change);
    assert.throws(() => validateState(state));
  }
});

test('desktop and phone expose a separate, labelled action only on eligible daily rows', () => {
  const { state } = planner();
  const habit = state.habits[0];
  const views = date => [habitPage(state.habits, date, today), phonePage(state, 'habits', date, today)];
  for (const text of views(today)) assert.match(text, /Log steps for Walk on 1 Dec 2026/);
  for (const text of [...views('2026-12-02'), habitManager([habit])]) assert.doesNotMatch(text, /habit-reading/);
  habit.measurement.values[today] = 0;
  for (const text of views(today)) assert.match(text, /0 steps for Walk/);
  habit.measurement.unit = '"><script>';
  for (const text of [...views(today), readingForm(habit, today, today), habitForm(habit, '', today, today)]) {
    assert.doesNotMatch(text, /<script>/);
    assert.match(text, /&lt;script&gt;/);
  }
});
