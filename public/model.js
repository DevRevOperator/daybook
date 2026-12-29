export function dateKey(date = new Date()) {
  return `${date.getFullYear()}-${String(date.getMonth() + 1).padStart(2, '0')}-${String(date.getDate()).padStart(2, '0')}`;
}

export function dateInTimeZone(date, timeZone) {
  const parts = new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).formatToParts(date);
  const value = type => parts.find(part => part.type === type).value;
  return `${value('year')}-${value('month')}-${value('day')}`;
}

export function parseDate(key) {
  const [year, month, day] = key.split('-').map(Number);
  return new Date(year, month - 1, day, 12);
}

export function addDays(key, count) {
  const date = parseDate(key);
  date.setDate(date.getDate() + count);
  return dateKey(date);
}

export function validDate(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(value) && value >= '2000-01-01' && value <= '2100-12-31' && dateKey(parseDate(value)) === value;
}

function daysBetween(start, end) {
  return Math.round((Date.parse(`${end}T12:00:00Z`) - Date.parse(`${start}T12:00:00Z`)) / 86400000);
}

export function occursOn(rule, day) {
  if (rule.paused || day < rule.start || (rule.end && day > rule.end) || rule.excludedDates.includes(day)) return false;
  const current = parseDate(day);
  const start = parseDate(rule.start);
  const elapsed = daysBetween(rule.start, day);
  const interval = rule.interval;
  if (rule.frequency === 'daily') return elapsed % interval === 0;
  if (rule.frequency === 'weekdays') return current.getDay() > 0 && current.getDay() < 6;
  if (rule.frequency === 'weekly') {
    const mondayOffset = (start.getDay() + 6) % 7;
    return Math.floor((elapsed + mondayOffset) / 7) % interval === 0 && rule.weekdays.includes(current.getDay());
  }
  const lastDay = new Date(current.getFullYear(), current.getMonth() + 1, 0).getDate();
  const dayMatches = current.getDate() === Math.min(start.getDate(), lastDay);
  if (rule.frequency === 'monthly') {
    const months = (current.getFullYear() - start.getFullYear()) * 12 + current.getMonth() - start.getMonth();
    return months % interval === 0 && dayMatches;
  }
  return (current.getFullYear() - start.getFullYear()) % interval === 0 && current.getMonth() === start.getMonth() && dayMatches;
}

export function newState(today = dateKey()) {
  return {
    schemaVersion: 2,
    name: 'Daybook',
    groups: [{ id: 'work', name: 'Work' }, { id: 'personal', name: 'Personal' }],
    lists: [
      { id: 'projects', groupId: 'work', name: 'Projects' },
      { id: 'follow-ups', groupId: 'work', name: 'Follow-ups' },
      { id: 'someday', groupId: 'work', name: 'Someday' },
      { id: 'personal-list', groupId: 'personal', name: 'Life & errands' }
    ],
    tasks: [],
    rules: [],
    habits: [],
    settings: { days: 5, autoRollover: true, showCompleted: true, lines: true, celebrations: true, celebrationStyle: 'confetti', bulletStyle: 'plain', theme: 'light', accent: '#3158c9', size: 'medium', spacing: 'comfortable', startYesterday: false },
    lastRollover: today
  };
}

// Version 2 keeps scheduling and list membership independent. Preserve both
// ordering axes so dragging in one view never rearranges the other view.
export function upgradeState(state) {
  if (state.schemaVersion !== 1) return false;
  state.schemaVersion = 2;
  for (const task of state.tasks) {
    task.dayOrder = task.order;
    task.listOrder = task.order;
  }
  return true;
}

export const isInboxTask = task => !task.date && !task.listId && !task.skipped;
export const taskOrder = (task, location) => task[location.startsWith('date:') ? 'dayOrder' : 'listOrder'] ?? task.order;

// The scheduled day is the follow-up day. Keeping one date lets drag, rollover
// and authorized agent reschedules move the same task, even on older clients.
export const hasFollowUp = task => Boolean(task.waitingOn && task.date);
export const isWaiting = task => hasFollowUp(task) && !task.completed && !task.skipped;
export const waitingTasks = state => state.tasks.filter(isWaiting)
  .sort((a, b) => a.date.localeCompare(b.date) || taskOrder(a, 'date:') - taskOrder(b, 'date:'));

export const maxPersonLength = 100;
const validPerson = name => typeof name === 'string' && name.length <= maxPersonLength &&
  name.trim() === name && name.length > 0 && !/[\x00-\x1f\x7f]/.test(name);

export function setWaiting(state, task, person, date) {
  const name = typeof person === 'string' && person.trim();
  if (!validPerson(name)) throw new Error('Enter a person or team name of up to 100 characters.');
  if (!validDate(date)) throw new Error('Choose a follow-up date.');
  // A delayed occurrence must survive schedule edits and the next rollover,
  // which would otherwise collapse it into a newer unfinished occurrence.
  if (task.ruleId) {
    const rule = state.rules.find(item => item.id === task.ruleId);
    if (rule && !rule.excludedDates.includes(task.occurrenceDate)) rule.excludedDates.push(task.occurrenceDate);
    task.ruleId = task.occurrenceDate = null;
  }
  // Moving a finished task into Waiting explicitly reopens it. Merely
  // editing notes on a completed follow-up must leave it complete.
  if (task.completed && !hasFollowUp(task)) {
    task.completed = false;
    task.completedAt = null;
  }
  if (task.date !== date) delete task.rolledFrom;
  task.waitingOn = name;
  task.date = date;
}

function setTaskDay(task, date) {
  if (task.date !== date && task.waitingOn) delete task.rolledFrom;
  if (!task.date || !date) delete task.waitingOn;
  task.date = date;
}

export function stopWaiting(task, date) {
  setTaskDay(task, date);
  delete task.waitingOn;
}

export function tasksInList(state, listId) {
  const tasks = state.tasks.filter(task => task.listId === listId && !task.skipped);
  const nextOccurrences = new Map();
  for (const task of tasks.filter(task => task.ruleId && !task.completed).sort((a, b) => (a.date || '').localeCompare(b.date || ''))) {
    if (!nextOccurrences.has(task.ruleId)) nextOccurrences.set(task.ruleId, task.id);
  }
  return tasks.filter(task => !task.ruleId || task.completed || nextOccurrences.get(task.ruleId) === task.id);
}

export function unlinkLists(state, listIds) {
  const ids = new Set(listIds);
  state.tasks.filter(task => ids.has(task.listId)).forEach(task => { task.listId = null; });
  state.rules.filter(rule => ids.has(rule.listId)).forEach(rule => { rule.listId = null; });
  state.lists = state.lists.filter(list => !ids.has(list.id));
}

export function captureTask(state, { id, title, notes = '' }, date = null) {
  if (date !== null && !validDate(date)) throw new Error('Choose a valid capture date.');
  if (typeof id !== 'string' || !/^capture-[a-f0-9-]{36}$/i.test(id)) throw new Error('Invalid capture identifier.');
  if (typeof title !== 'string' || !title.trim() || title.trim().length > 1000 || typeof notes !== 'string' || notes.length > 50000) throw new Error('Enter a task of 1–1,000 characters.');
  // A retry after a lost response must never create a duplicate.
  const existing = state.tasks.find(task => task.id === id);
  if (existing) {
    if (existing.title !== title.trim() || existing.notes !== notes) throw new Error('This capture is already in Inbox or your planner. Open it there to edit it.');
    return false;
  }
  const order = Date.now();
  state.tasks.push({ id, title: title.trim(), notes, date, listId: null, completed: false, completedAt: null, color: '', order, dayOrder: order, listOrder: order, ruleId: null, occurrenceDate: null, createdAt: new Date().toISOString() });
  return true;
}

// Materialize only the requested horizon. Stable occurrence IDs make reopening,
// changing views, and retries safe. A deleted occurrence stays in excludedDates.
export function maintain(state, today, through = addDays(today, 35)) {
  const before = JSON.stringify(state);
  const known = new Set(state.tasks.map(task => task.id));
  for (const rule of state.rules) {
    if (rule.paused) continue;
    const end = rule.end && rule.end < through ? rule.end : through;
    let cursor = rule.generatedThrough ? addDays(rule.generatedThrough, 1) : rule.start;
    for (; cursor <= end; cursor = addDays(cursor, 1)) {
      const id = `${rule.id}@${cursor}`;
      if (!known.has(id) && occursOn(rule, cursor)) {
        state.tasks.push({ id, title: rule.title, notes: rule.notes, date: cursor, listId: rule.listId || null, completed: false, completedAt: null, color: '', order: state.tasks.length, ruleId: rule.id, occurrenceDate: cursor, createdAt: new Date().toISOString() });
        known.add(id);
      }
    }
    if (!rule.generatedThrough || end > rule.generatedThrough) rule.generatedThrough = end;
  }
  if (state.lastRollover < today && state.settings.autoRollover) {
    const latest = new Map();
    for (const task of state.tasks) {
      if (!task.completed && !task.skipped && task.ruleId && task.date && task.date <= today) {
        const previous = latest.get(task.ruleId);
        if (!previous || previous.occurrenceDate < task.occurrenceDate) latest.set(task.ruleId, task);
      }
    }
    for (const task of state.tasks) {
      if (task.completed || task.skipped || !task.date || task.date >= today) continue;
      if (task.ruleId && latest.get(task.ruleId)?.id !== task.id) {
        task.skipped = true;
      } else {
        task.rolledFrom ||= task.date;
        task.date = today;
      }
    }
  }
  state.lastRollover = today;
  return before !== JSON.stringify(state);
}

// A habit has a timeline of schedules. Only completed days need a record.
// Recurrence generation and task rollover never visit this collection.
export const habitPeriods = Object.freeze({
  morning: 'Morning', afternoon: 'Afternoon', evening: 'Evening', night: 'Night', other: 'Other'
});
export const habitPeriod = habit => habit.period ?? 'other';

// The planner array is the lasting order within each section. Move one item
// relative to its actual neighbour, even when today's list hides some days.
export function moveHabit(habits, id, period, targetId = null, after = false) {
  const habit = habits.find(item => item.id === id);
  if (!habit || !Object.hasOwn(habitPeriods, period)) throw new Error('Choose an existing habit and time of day.');
  if (targetId === id) return;
  if (targetId !== null) {
    const target = habits.find(item => item.id === targetId);
    if (!target || habitPeriod(target) !== period) throw new Error('The destination changed. Try moving the habit again.');
    reorderItem(habits, id, targetId, after);
  } else {
    habits.splice(habits.indexOf(habit), 1);
    habits.push(habit);
  }
  habit.period = period;
}

export function habitSchedule(habit, day) {
  return habit.schedules.findLast(schedule => schedule.from <= day);
}

export function habitDue(habit, day) {
  const schedule = habitSchedule(habit, day);
  return Boolean(schedule && !schedule.paused && schedule.days.includes(parseDate(day).getDay()));
}

export function changeHabitSchedule(habit, today, days, paused = false) {
  const current = habit.schedules.at(-1);
  if (current.paused === paused && days.length === current.days.length && days.every(day => current.days.includes(day))) return;
  // Keep a checked day on its original schedule even when switching to rest days.
  const effective = habit.completed.includes(today) ? addDays(today, 1) : today;
  const from = habit.schedules[0].from > effective ? habit.schedules[0].from : effective;
  habit.schedules = habit.schedules.filter(schedule => schedule.from < from);
  habit.schedules.push({ from, days, paused });
}

export function setHabitDone(habit, day, today, done) {
  if (!validDate(day) || day > today || !habitDue(habit, day)) {
    throw new Error('Choose a scheduled habit on or before today.');
  }
  if (done && !habit.completed.includes(day)) habit.completed.push(day);
  if (!done) habit.completed = habit.completed.filter(date => date !== day);
}

export const maxHabitValue = 999999999;
const validAmount = value => Number.isFinite(value) && value >= 0 && value <= maxHabitValue;

export function measurementSettings(habit) {
  const m = habit?.measurement;
  return m && { enabled: m.enabled, unit: m.unit, goal: m.goal };
}

export function configureMeasurement(habit, settings) {
  const values = habit.measurement?.values ?? {};
  if (!settings) {
    if (habit.measurement) habit.measurement.enabled = false;
    return;
  }
  if (Object.keys(values).length && settings.unit !== habit.measurement.unit) {
    throw new Error('This habit already has recorded values. Keep its original unit or create a new habit.');
  }
  habit.measurement = { ...settings, values };
}

// A missing entry is unknown. Zero is a real observation, even on an unchecked day.
export function habitAverage(values, through, days) {
  const start = days ? addDays(through, 1 - days) : '2000-01-01';
  let sum = 0;
  let count = 0;
  for (const [date, value] of Object.entries(values)) {
    if (date < start || date > through) continue;
    sum += value;
    count++;
  }
  return { count, average: count ? sum / count : null };
}

export function habitStreak(habit, today) {
  const completed = new Set(habit.completed);
  let streak = 0;
  for (let day = today; day >= habit.schedules[0].from; day = addDays(day, -1)) {
    const schedule = habitSchedule(habit, day);
    if (schedule.paused) {
      day = schedule.from;
      continue;
    }
    if (!schedule.days.includes(parseDate(day).getDay())) continue;
    if (completed.has(day)) streak++;
    else if (day !== today) break;
  }
  return streak;
}

export function validateState(state) {
  const check = (condition, message) => { if (!condition) throw new Error(message); };
  const text = (value, max = 500) => typeof value === 'string' && value.length <= max;
  const id = value => typeof value === 'string' && /^[a-zA-Z0-9@_-]{1,100}$/.test(value);
  const unique = items => new Set(items.map(item => item.id)).size === items.length;
  check(state && [1, 2].includes(state.schemaVersion), 'This backup uses an unsupported format.');
  check(text(state.name, 60) && state.name.trim(), 'Give your planner a name.');
  check(['groups', 'lists', 'tasks', 'rules'].every(key => Array.isArray(state[key])), 'The backup is missing planner data.');
  check(state.groups.length > 0 && state.groups.length <= 500 && state.lists.length <= 5000 && state.tasks.length <= 100000 && state.rules.length <= 1000, 'The planner exceeds supported limits.');
  check(['groups', 'lists', 'tasks', 'rules'].every(key => unique(state[key])), 'Duplicate identifiers found.');
  check(validDate(state.lastRollover), 'Invalid rollover date.');
  const groups = new Set(state.groups.map(group => group.id));
  const lists = new Set(state.lists.map(list => list.id));
  for (const group of state.groups) check(id(group.id) && text(group.name, 80) && group.name.trim(), 'Invalid group.');
  for (const list of state.lists) check(id(list.id) && groups.has(list.groupId) && text(list.name, 80) && list.name.trim(), 'Invalid list.');
  for (const task of state.tasks) {
    check(id(task.id) && text(task.title, 1000) && task.title.trim() && text(task.notes, 50000), 'Invalid task text.');
    // Legacy clients can clear the day without knowing this optional field.
    // Treat such tasks as unscheduled, never as active follow-ups.
    check(task.waitingOn === undefined || validPerson(task.waitingOn), 'Invalid person for a follow-up.');
    check((task.date === null || validDate(task.date)) && (task.listId === null || lists.has(task.listId)), 'A task must belong to a valid date or list, or the Inbox.');
    check(['dayOrder', 'listOrder'].every(key => task[key] === undefined || Number.isFinite(task[key])), 'Invalid task order.');
    check(typeof task.completed === 'boolean' && Number.isFinite(task.order), 'Invalid task state.');
    check(['', 'yellow', 'pink', 'blue', 'green'].includes(task.color), 'Invalid task color.');
    check(!task.ruleId || (id(task.ruleId) && validDate(task.occurrenceDate)), 'Invalid recurring occurrence.');
  }
  for (const rule of state.rules) {
    check(rule.listId == null || lists.has(rule.listId), 'A recurring task must belong to an existing list.');
    check(id(rule.id) && text(rule.title, 1000) && rule.title.trim() && text(rule.notes, 50000), 'Invalid recurring task.');
    check(['daily', 'weekdays', 'weekly', 'monthly', 'yearly'].includes(rule.frequency), 'Invalid repeat frequency.');
    check(Number.isInteger(rule.interval) && rule.interval >= 1 && rule.interval <= 365, 'Repeat interval must be between 1 and 365.');
    check(validDate(rule.start) && (!rule.end || (validDate(rule.end) && rule.end >= rule.start)), 'Invalid repeat dates.');
    check(!rule.generatedThrough || validDate(rule.generatedThrough), 'Invalid generated date.');
    check(Array.isArray(rule.weekdays) && rule.weekdays.every(day => Number.isInteger(day) && day >= 0 && day <= 6) && (rule.frequency !== 'weekly' || rule.weekdays.length > 0), 'Choose at least one weekday.');
    check(Array.isArray(rule.excludedDates) && rule.excludedDates.every(validDate) && typeof rule.paused === 'boolean', 'Invalid recurring exceptions.');
  }
  // Older planners and backups predate Habits. Keep them readable without
  // writing a migration into the user's planner simply for opening the app.
  if (state.habits !== undefined) {
    const habits = state.habits;
    check(Array.isArray(habits) && habits.length <= 1000 && habits.every(habit => habit && id(habit.id)) && unique(habits), 'Invalid habit identifiers.');
    for (const habit of habits) {
      check(text(habit.name, 120) && habit.name.trim(), 'Give the habit a name.');
      if (habit.measurement !== undefined) {
        const m = habit.measurement;
        check(m && typeof m.enabled === 'boolean' && text(m.unit, 24) && m.unit.trim() === m.unit && m.unit, 'Enter a unit such as steps or minutes.');
        check(m.goal === null || (validAmount(m.goal) && m.goal > 0), 'Enter a positive daily goal or leave it blank.');
        check(m.values && typeof m.values === 'object' && !Array.isArray(m.values) &&
          Object.entries(m.values).every(([date, value]) => validDate(date) && validAmount(value)), 'Invalid daily habit value.');
      }
      // Dated goals travel with exports only. Routine saves keep the current
      // measurement settings and let the database preserve older goal rows.
      if (habit.goalHistory !== undefined) {
        const history = habit.goalHistory;
        check(habit.measurement && Array.isArray(history) && history.length > 0 &&
          history.every((entry, index) => validDate(entry?.from) && (!index || entry.from > history[index-1].from) &&
            typeof entry.enabled === 'boolean' && text(entry.unit, 24) && entry.unit && entry.unit.trim() === entry.unit &&
            (entry.goal === null || (validAmount(entry.goal) && entry.goal > 0))) &&
          ['unit', 'enabled', 'goal'].every(field => history.at(-1)[field] === habit.measurement[field]),
        'Invalid habit goal history.');
      }
      if (habit.notes !== undefined) {
        const notes = habit.notes;
        check(notes && typeof notes === 'object' && !Array.isArray(notes) &&
          Object.entries(notes).every(([key, value]) => key === 'entries'
            ? value && typeof value === 'object' && !Array.isArray(value) &&
              Object.entries(value).every(([date, entry]) => validDate(date) && text(entry, 4000))
            : ['cue', 'craving', 'behaviour', 'reward'].includes(key) && text(value, 500)),
        'Invalid private habit notes.');
      }
      check(habit.period === undefined || (typeof habit.period === 'string' && Object.hasOwn(habitPeriods, habit.period)), 'Invalid habit time of day.');
      check(Array.isArray(habit.schedules) && habit.schedules.length > 0, 'Missing habit schedule.');
      let previous = '';
      for (const schedule of habit.schedules) {
        check(validDate(schedule?.from) && schedule.from > previous && typeof schedule.paused === 'boolean', 'Invalid habit schedule.');
        const days = schedule.days;
        check(Array.isArray(days) && days.length && days.length <= 7 && days.every(day => Number.isInteger(day) && day >= 0 && day <= 6) && new Set(days).size === days.length, 'Choose valid weekdays for the habit.');
        previous = schedule.from;
      }
      check(Array.isArray(habit.completed) && new Set(habit.completed).size === habit.completed.length && habit.completed.every(day => validDate(day) && habitDue(habit, day)), 'Invalid habit check-ins.');
    }
  }
  const s = state.settings;
  if (s?.timeZone !== undefined) {
    check(typeof s.timeZone === 'string' && s.timeZone.length < 100, 'Invalid planner timezone.');
    try { dateInTimeZone(new Date(), s.timeZone); } catch { throw new Error('Invalid planner timezone.'); }
  }
  check(s && [1, 3, 5, 7].includes(s.days) && ['light', 'dark', 'system'].includes(s.theme), 'Invalid view preferences.');
  check(['autoRollover', 'showCompleted', 'lines', 'startYesterday'].every(key => typeof s[key] === 'boolean'), 'Invalid planner preferences.');
  check(s.celebrations === undefined || typeof s.celebrations === 'boolean', 'Invalid celebration preference.');
  check(s.celebrationStyle === undefined || ['confetti', 'cat', 'dog'].includes(s.celebrationStyle), 'Invalid celebration style.');
  check(s.bulletStyle === undefined || ['plain', 'circle', 'square', 'indent'].includes(s.bulletStyle), 'Invalid bullet style.');
  check(/^#[0-9a-f]{6}$/i.test(s.accent) && ['small', 'medium', 'large'].includes(s.size) && ['compact', 'comfortable', 'relaxed'].includes(s.spacing), 'Invalid display preferences.');
  return state;
}

export function reorderItem(items, id, targetId, after = false) {
  if (id === targetId) return;
  const index = items.findIndex(item => item.id === id);
  if (index < 0 || !items.some(item => item.id === targetId)) throw new Error('The item has moved. Try again.');
  const [item] = items.splice(index, 1);
  items.splice(items.findIndex(item => item.id === targetId) + Number(after), 0, item);
}

export function moveList(state, id, groupId, targetId = null, after = false) {
  const list = state.lists.find(item => item.id === id);
  if (!list || !state.groups.some(group => group.id === groupId)) throw new Error('The destination group is no longer available.');
  list.groupId = groupId;
  if (targetId) return reorderItem(state.lists, id, targetId, after);
  state.lists = state.lists.filter(item => item.id !== id);
  const lastIndex = state.lists.findLastIndex(item => item.groupId === groupId);
  state.lists.splice(lastIndex < 0 ? state.lists.length : lastIndex + 1, 0, list);
}

export function moveTask(state, id, location, targetId = null, after = false) {
  const task = state.tasks.find(item => item.id === id);
  if (!task) throw new Error('The task is no longer available.');
  if (targetId === id) return;
  let matches;
  if (location.startsWith('date:') && validDate(location.slice(5))) {
    setTaskDay(task, location.slice(5));
    matches = item => item.date === task.date;
  } else if (location.startsWith('list:') && state.lists.some(list => list.id === location.slice(5))) {
    task.listId = location.slice(5);
    matches = item => item.listId === task.listId;
  } else if (location === 'inbox') {
    setTaskDay(task, null);
    task.listId = null;
    matches = isInboxTask;
  } else throw new Error('The destination is no longer available.');
  const siblings = state.tasks.filter(item => item.id !== id && !item.skipped && matches(item)).sort((a, b) => taskOrder(a, location) - taskOrder(b, location));
  const index = siblings.findIndex(item => item.id === targetId);
  siblings.splice(index < 0 ? siblings.length : index + Number(after), 0, task);
  const key = location.startsWith('date:') ? 'dayOrder' : 'listOrder';
  siblings.forEach((item, position) => { item[key] = position; });
}
