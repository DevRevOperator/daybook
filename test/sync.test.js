import test from 'node:test';
import assert from 'node:assert/strict';
import { newState } from '../public/model.js';
import { habitCheckIn, savePlannerChange } from '../public/sync.js';

const today = () => '2026-11-27';
function planner() {
  const state = newState(today());
  state.settings.timeZone = 'Asia/Kolkata';
  state.habits = [{ id:'read', name:'Read', schedules:[{from:today(), days:[5], paused:false}], completed:[] }];
  return { state, revision: 1 };
}
const conflict = latest => Object.assign(new Error('Conflict'), { status: 409, latest });

test('a remotely changed habit identity, timezone or rest day requires review', async () => {
  for (const edit of [
    state => { state.habits = []; },
    state => { state.habits[0].name = 'Different habit'; },
    state => { state.settings.timeZone = 'UTC'; },
    state => { state.habits[0].schedules[0].paused = true; },
    state => { state.habits[0].schedules[0].days = [6]; }
  ]) {
    const copy = planner(), latest = planner();
    edit(latest.state);
    let writes = 0;
    const write = async () => { writes++; throw conflict(latest); };
    await assert.rejects(savePlannerChange(copy, habitCheckIn(copy.state, 'read', today(), true), write, today), /changed on another device/);
    assert.equal(writes, 1);
    assert.deepEqual(copy, planner());
  }
});

test('retries are bounded and do not replay forms, undo or failed network writes', async () => {
  const copy = planner();
  const check = habitCheckIn(copy.state, 'read', today(), true);
  for (const [change, error, expected] of [
    [check, conflict(planner()), 3],
    [check, new Error('Offline'), 1],
    [next => { next.name = 'Unsaved'; }, conflict(planner()), 1]
  ]) {
    let writes = 0;
    const write = async () => { writes++; throw error; };
    await assert.rejects(savePlannerChange(copy, change, write, today), error);
    assert.equal(writes, expected);
    assert.deepEqual(copy, planner());
  }
});

test('a repeated click on an already saved date makes no write or undo entry', async () => {
  const copy = planner();
  copy.state.habits[0].completed.push(today());
  const result = await savePlannerChange(copy, habitCheckIn(copy.state, 'read', today(), true), assert.fail, today);
  assert.equal(result.before, null);
  assert.deepEqual(result.saved, copy);
});

test('dropping a habit in its current position makes no write or undo entry', async () => {
  const copy = planner();
  copy.state.habits.push({ ...structuredClone(copy.state.habits[0]), id: 'walk' });
  const move = { type: 'move-habit', id: 'walk', period: 'other', targetId: 'read', after: true };
  const result = await savePlannerChange(copy, move, assert.fail, today);
  assert.equal(result.before, null);
  assert.deepEqual(result.saved, copy);
});
