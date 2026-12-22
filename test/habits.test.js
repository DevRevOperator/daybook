import test from 'node:test';
import assert from 'node:assert/strict';
import { newState, maintain, validateState, habitDue, changeHabitSchedule, setHabitDone, habitStreak, habitPeriod, moveHabit } from '../public/model.js';
import { habitPage, habitHistory, habitForm, habitManager, shiftMonth } from '../public/habits.js';

const weekdays = [1, 2, 3, 4, 5];
const daily = [...weekdays, 6, 0];
const friday = '2026-11-27';
const saturday = '2026-11-28';
const monday = '2026-11-30';
const tuesday = '2026-12-01';
const reading = (days = weekdays) => ({
  id: 'reading', name: 'Read 10 pages', schedules: [{ from: friday, days, paused: false }], completed: []
});

test('an older habit stays in Other without changing saved data or its position', () => {
  const habit = reading();
  assert.equal(habitPeriod(habit), 'other');
  assert.match(habitForm(habit, '', friday, friday), /value="other" selected/);
  assert.match(habitPage([habit], friday, friday), /data-period="other"/);
  assert.doesNotMatch(habitPage([habit], friday, friday), /data-period="morning"/);
  assert.match(habitManager([habit]), /data-period="morning"/);
  assert.equal(habit.period, undefined);
  for (const period of ['breakfast', '__proto__', null, ['night']]) {
    assert.throws(() => validateState({ ...newState(), habits: [{ ...habit, period }] }), /time of day/);
  }
});

test('every day uses one routine order even if a hidden habit falls between two visible ones', () => {
  const habits = [
    { ...reading(daily), id: 'water', period: 'morning' },
    { ...reading([6, 0]), id: 'run', period: 'morning' },
    { ...reading(daily), id: 'walk', period: 'morning' },
    { ...reading(daily), period: 'night' }
  ];
  const visible = date => [...habitPage(habits, date, friday).matchAll(/data-habit="([^"]+)"/g)].map(match => match[1]);
  assert.deepEqual(visible(friday), ['water', 'walk', 'reading']);
  moveHabit(habits, 'walk', 'morning', 'water');
  assert.deepEqual(visible(friday), ['walk', 'water', 'reading']);
  assert.deepEqual(visible(saturday), ['walk', 'water', 'run', 'reading']);
  moveHabit(habits, 'reading', 'morning', 'walk', true);
  assert.deepEqual(visible(monday), ['walk', 'reading', 'water']);
  assert.deepEqual(visible(saturday), ['walk', 'reading', 'water', 'run']);
  moveHabit(habits, 'walk', 'afternoon');
  assert.deepEqual(visible(saturday), ['reading', 'water', 'run', 'walk']);
  const before = structuredClone(habits);
  assert.throws(() => moveHabit(habits, 'water', 'night', 'walk'), /destination/);
  assert.throws(() => moveHabit(habits, 'water', 'night', 'gone'), /destination/);
  assert.deepEqual(habits, before);
});

test('section moves survive a backup round trip, rollover, archiving and restoring a checked habit', () => {
  const state = newState(friday);
  const habit = reading();
  setHabitDone(habit, friday, friday, true);
  state.habits = [habit, { ...reading(), id: 'other', period: 'evening' }];
  moveHabit(state.habits, habit.id, 'evening');
  changeHabitSchedule(habit, saturday, weekdays, true);
  changeHabitSchedule(habit, monday, weekdays);
  const after = validateState(JSON.parse(JSON.stringify(state)));
  maintain(after, monday);
  assert.deepEqual(after.habits.map(item => item.id), ['other', 'reading']);
  assert.equal(after.habits[1].period, 'evening');
  assert.equal(habitStreak(after.habits[1], monday), 1);
  assert.deepEqual(after.habits[1].completed, [friday]);
});

test('habit check-ins are independent of tasks, rollover and recurring schedules', () => {
  const state = newState(friday);
  const habit = reading();
  state.habits.push(habit);
  setHabitDone(habit, friday, monday, true);
  setHabitDone(habit, friday, monday, true);
  maintain(state, monday, '2027-01-01');
  assert.deepEqual(habit.completed, [friday]);
  assert.deepEqual(state.tasks, []);
  assert.deepEqual(state.rules, []);
  assert.ok(habitDue(habit, monday));
  assert.ok(!habitDue(habit, saturday));
  for (const date of ['2026-11-26', saturday, tuesday, '2026-11-31']) {
    assert.throws(() => setHabitDone(habit, date, monday, true), /scheduled/);
  }
  setHabitDone(habit, friday, monday, false);
  assert.deepEqual(habit.completed, []);
});

test('streaks bridge rest days, allow the full day, and respond to backfills', () => {
  const habit = reading();
  setHabitDone(habit, friday, friday, true);
  assert.equal(habitStreak(habit, saturday), 1);
  assert.equal(habitStreak(habit, monday), 1);
  assert.equal(habitStreak(habit, tuesday), 0);
  setHabitDone(habit, monday, tuesday, true);
  assert.equal(habitStreak(habit, tuesday), 2);
  setHabitDone(habit, tuesday, tuesday, true);
  assert.equal(habitStreak(habit, tuesday), 3);
  setHabitDone(habit, monday, tuesday, false);
  assert.equal(habitStreak(habit, tuesday), 1);
});

test('edits take effect today unless already checked, preserving previous schedules', () => {
  const habit = reading(daily);
  setHabitDone(habit, saturday, monday, true);
  changeHabitSchedule(habit, monday, weekdays);
  assert.ok(habitDue(habit, saturday));
  assert.ok(!habitDue(habit, '2026-12-05'));
  changeHabitSchedule(habit, monday, [1, 3, 5]);
  assert.equal(habit.schedules.length, 2);
  setHabitDone(habit, monday, monday, true);
  changeHabitSchedule(habit, monday, [2]);
  assert.ok(habitDue(habit, monday));
  assert.ok(habitDue(habit, tuesday));
  assert.ok(!habitDue(habit, '2026-12-07'));
  assert.deepEqual(habit.completed, [saturday, monday]);
  validateState({ ...newState(), habits: [habit] });
});

test('changing a future routine keeps its start date and check-ins disabled until then', () => {
  const habit = reading();
  changeHabitSchedule(habit, '2026-11-23', daily);
  assert.equal(habit.schedules[0].from, friday);
  assert.equal(habitDue(habit, '2026-11-24'), false);
  assert.throws(() => setHabitDone(habit, friday, '2026-11-24', true), /scheduled/);
});

test('archive and restore keep history and exclude the inactive interval', () => {
  const habit = reading(daily);
  setHabitDone(habit, friday, friday, true);
  changeHabitSchedule(habit, friday, daily, true);
  assert.equal(habitDue(habit, saturday), false);
  assert.match(habitManager([habit]), /Archived/);
  changeHabitSchedule(habit, monday, daily);
  assert.equal(habitDue(habit, saturday), false);
  assert.equal(habitDue(habit, monday), true);
  assert.equal(habitStreak(habit, monday), 1);
  assert.deepEqual(habit.completed, [friday]);
  assert.doesNotMatch(habitManager([habit]), /Archived/);
});

test('month navigation clamps dates and monthly totals exclude future dates and rest days', () => {
  assert.equal(shiftMonth('2028-01-31', 1), '2028-02-29');
  assert.equal(shiftMonth('2026-01-31', -1), '2025-12-31');
  const habit = reading();
  setHabitDone(habit, friday, monday, true);
  assert.match(habitPage([habit], friday, monday), /1 of 2 check-ins/);
  assert.match(habitPage([habit], saturday, monday), /No habits scheduled/);
  assert.match(habitPage([habit], tuesday, monday), /aria-label="Read 10 pages" disabled/);
  assert.doesNotMatch(habitPage([habit], tuesday, monday), /of \d+ check-ins/);
  assert.match(habitHistory(habit, monday, monday), /50%/);
});

test('old backups work untouched, malformed timelines and duplicate check-ins fail validation', () => {
  const old = newState();
  delete old.habits;
  validateState(old);
  assert.equal(old.habits, undefined);
  const valid = reading();
  const initial = valid.schedules[0];
  for (const habits of [null, {}, [valid, valid], [null], ...[
    { name: ' ' }, { id: 'bad id' }, { completed: [friday, friday] }, { completed: [saturday] },
    { completed: ['2026-11-31'] }, { schedules: [] }, { schedules: [initial, initial] },
    { schedules: [{ ...initial, days: [1, 1] }] }, { schedules: [{ ...initial, days: [8] }] },
    { schedules: [{ ...initial, paused: 'no' }] }
  ].map(change => [{ ...valid, ...change }])]) {
    assert.throws(() => validateState({ ...old, habits }), /habit/i);
  }
});

test('habit titles are text in the checklist, manager and details', () => {
  const habit = { ...reading(), name: 'Read "a" & <b>book</b>' };
  for (const view of [habitPage([habit], friday, friday), habitForm(habit, '', friday, friday), habitManager([habit])]) {
    assert.match(view, /&quot;a&quot; &amp; &lt;b&gt;/);
    assert.doesNotMatch(view, /<b>book/);
  }
});
