import { captureTask, habitDue, habitPeriod, moveHabit, setHabitDone, setWaiting, validDate, validateState } from './model.js';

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

// Capture the value seen when the editor opened. A retry can safely merge
// other dates and check-ins, but must never overwrite a competing value.
export function habitReading(state, id, date) {
  const habit = state.habits.find(item => item.id === id);
  const { unit, values } = habit.measurement;
  const check = habitCheckIn(state, id, date, habit.completed.includes(date));
  return { ...check, type: 'reading', unit, previous: values[date] ?? null, wasDone: check.done };
}

function applyCheckIn(next, check, today) {
  const habit = next.habits.find(item => item.id === check.id);
  if (!habit || habit.name !== check.name || next.settings.timeZone !== check.timeZone || !validDate(check.date) || !habitDue(habit, check.date)) {
    throw new Error('This habit or its schedule changed on another device. Review it before checking in.');
  }
  if (check.type === 'reading') {
    const m = habit.measurement;
    if (!m?.enabled || m.unit !== check.unit || check.date > today()) {
      throw new Error('Reopen this habit to log a value for a scheduled day on or before today.');
    }
    const current = m.values[check.date] ?? null;
    const changed = check.value !== check.previous && check.value !== current;
    if (changed && current !== check.previous) {
      throw new Error('This value changed on another device. Reopen the day to review it before saving.');
    }
    if (changed) {
      if (check.value === null) delete m.values[check.date];
      else m.values[check.date] = check.value;
    }
    if (check.done === check.wasDone || habit.completed.includes(check.date) === check.done) return changed;
  } else if (habit.completed.includes(check.date) === check.done) return false;
  setHabitDone(habit, check.date, today(), check.done);
  return true;
}

export async function savePlannerChange(snapshot, change, write, today) {
  const checkIn = change.type === 'check-in' || change.type === 'reading';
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
      if (change.waitingOn !== undefined) {
        const task = next.tasks.at(-1);
        setWaiting(next, task, change.waitingOn, change.date);
        task.listId = change.listId || null;
      }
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
