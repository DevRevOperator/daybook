import { captureTask, habitDue, habitPeriod, moveHabit, setHabitDone, validateState } from './model.js';

// A concurrent check-in or task edit should not cancel a drag. If the
// underlying routine changed, show that version instead of guessing an order.
function routine(state) {
  return JSON.stringify((state.habits ?? []).map(habit => [habit.id, habitPeriod(habit), habit.name, habit.schedules]));
}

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
  const moving = change.type === 'move-habit';
  const capturing = change.type === 'capture';
  for (let attempt = 0; ; attempt++) {
    // Undo must return to the latest shared revision just before our write.
    const before = { ...snapshot.state, habits: snapshot.state.habits ?? [] };
    const next = structuredClone(before);
    if (capturing) {
      // Create and date the same task in a single revision. A lost response
      // must never duplicate a task or reschedule it after another device did.
      if (!captureTask(next, change, change.date)) return { saved: snapshot, before: null };
    } else if (checkIn) {
      if (!applyCheckIn(next, change, today)) return { saved: snapshot, before: null };
    } else if (moving) {
      moveHabit(next.habits, change.id, change.period, change.targetId, change.after);
      if (routine(before) === routine(next)) return { saved: snapshot, before: null };
    } else change(next);
    validateState(next);
    try {
      return { saved: await write(next, snapshot.revision), before };
    } catch (error) {
      if (error.status !== 409 || !error.latest || attempt >= 2) throw error;
      if (!checkIn && !capturing && !(moving && routine(before) === routine(error.latest.state))) throw error;
      snapshot = error.latest;
    }
  }
}
