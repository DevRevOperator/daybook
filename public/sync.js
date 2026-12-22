import { habitDue, setHabitDone, validateState } from './model.js';

// A check-in describes the intended value for one calendar date. A second
// device may already have saved it, so never replay it as a toggle.
export function habitCheckIn(state, id, date, done) {
  const habit = state.habits?.find(item => item.id === id);
  return { type: 'check-in', id, date, done, name: habit?.name, timeZone: state.settings.timeZone };
}

function applyCheckIn(next, check, today) {
  const habit = next.habits.find(item => item.id === check.id);
  if (!habit || habit.name !== check.name || next.settings.timeZone !== check.timeZone || !habitDue(habit, check.date)) {
    throw new Error('This habit or its schedule changed on another device. Review it before checking in.');
  }
  if (habit.completed.includes(check.date) === check.done) return false;
  setHabitDone(habit, check.date, today(), check.done);
  return true;
}

export async function savePlannerChange(snapshot, change, write, today) {
  const checkIn = change.type === 'check-in';
  for (let attempt = 0; ; attempt++) {
    // Undo must return to the latest shared revision just before our write.
    const before = { ...snapshot.state, habits: snapshot.state.habits ?? [] };
    const next = structuredClone(before);
    if (checkIn) {
      if (!applyCheckIn(next, change, today)) return { saved: snapshot, before: null };
    } else change(next);
    validateState(next);
    try {
      return { saved: await write(next, snapshot.revision), before };
    } catch (error) {
      // Only reapply a single, still-valid check-in. Forms, imports and undo
      // always require deliberate review after another browser has saved.
      if (!checkIn || error.status !== 409 || !error.latest || attempt >= 2) throw error;
      snapshot = error.latest;
    }
  }
}
