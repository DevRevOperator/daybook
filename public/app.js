import { escape, weekdayNames, formatDate, icon, iconButton } from './ui.js';
import { habitPage, habitManager, habitHistory, habitForm, setupWeekdays, scheduleHint } from './habits.js';
import { installHabitOrder } from './habit-order.js';
import { setupHabitNotes } from './habit-notes.js';
import { readingForm, setupMeasurement, setupReading } from './habit-measurements.js';
import {
  dateKey, dateInTimeZone, addDays, parseDate, validDate, validateState, reorderItem, moveList,
  moveTask, isInboxTask, taskOrder, tasksInList, unlinkLists, changeHabitSchedule, moveHabit, habitPeriod, habitPeriods,
  configureMeasurement, measurementSettings, hasFollowUp, isWaiting, waitingTasks, setWaiting, stopWaiting
} from './model.js';
import { waitingList, waitingBadge, waitingLabel, waitingOption, waitingFields, waitingShortcuts, setupWaiting, followUpDay } from './waiting.js';
import { habitCheckIn, habitReading, savePlannerChange } from './sync.js';
import { preferencesMarkup, syncPreferences, mascotSVG } from './preferences.js';

import { isCloud, initializeStorage, plannerFetch, captureDraftKey, signOut, restartSignIn, accountLabel } from './storage.js';
import { withDeadline, cloudStartupError } from './auth.js';
import { phoneQuery, phonePage, phoneMenu, phoneLists, installPhoneSwipes } from './mobile.js';
import { connectedAgents } from './connected-agents.js';

const app = document.querySelector('#app');
if ('serviceWorker' in navigator && window.isSecureContext) {
  navigator.serviceWorker.register('./sw.js', { scope: './' }).catch(() => {
    // The planner can still run online if the browser disables service workers.
  });
}
const dialog = document.querySelector('#dialog');
const toastElement = document.querySelector('#toast');
const preferences = document.querySelector('#preferences');
let preferencesOpen = false;
let state;
let revision;
let saveError = false;
let syncPaused = false;
let updateHabitHistory;
function todayKey() { return isCloud ? dateInTimeZone(new Date(), state?.settings.timeZone || Intl.DateTimeFormat().resolvedOptions().timeZone) : dateKey(); }
let viewStart = todayKey();
let habitDay = todayKey();
const phone = matchMedia(phoneQuery);
const inHabits = () => location.hash === '#habits' || (phone.matches && !location.hash);
const phoneTab = () => inHabits() ? 'habits' : location.hash === '#inbox' ? 'inbox' : 'tasks';
const startDay = () => addDays(todayKey(), !phone.matches && state.settings.startYesterday ? -1 : 0);
let taskDrafts = [];
let activeGroup;
let pending = 0;
let saveQueue = Promise.resolve();
let toastTimer;
let dragging;
let observedToday = todayKey();
const undoStack = [];
const redoStack = [];
const uid = () => crypto.randomUUID();
const clone = value => structuredClone(value);
const habitOrder = installHabitOrder(async (id, period, targetId, after, focus) => {
  const inManager = dialog.open && Boolean(dialog.querySelector('.habit-manager'));
  const previous = state.habits.find(item => item.id === id);
  const label = habitPeriod(previous) === period ? 'Habit reordered' : `Moved to ${habitPeriods[period]}`;
  const saved = await commit({ type: 'move-habit', id, period, targetId, after }, inManager ? null : label);
  const root = inManager ? dialog : app;
  const status = root.querySelector('.habit-move-status');
  if (status) {
    status.textContent = saved ? label : toastElement.textContent;
    if (saved) setTimeout(() => { status.textContent = ''; }, 2200);
  }
  if (saved && focus) root.querySelector(`[data-habit="${id}"] .habit-handle`)?.focus();
});
function toast(message, undo = false, view) {
  clearTimeout(toastTimer);
  toastElement.innerHTML = `${escape(message)}${undo ? '<button data-action="undo">Undo</button>' : ''}`;
  if (view) {
    const button = document.createElement('button');
    button.textContent = 'View';
    button.onclick = () => { toastElement.classList.remove('visible'); view(); };
    toastElement.append(button);
  }
  toastElement.classList.add('visible');
  toastTimer = setTimeout(() => toastElement.classList.remove('visible'), phone.matches ? 3600 : 6500);
}

function celebrate(anchor) {
  if (state.settings.celebrations === false || matchMedia('(prefers-reduced-motion: reduce)').matches) return;
  const layer = document.createElement('div');
  layer.className = 'confetti-layer';
  layer.setAttribute('popover', 'manual');
  layer.setAttribute('aria-hidden', 'true');
  document.body.append(layer);
  layer.showPopover?.();
  const colors = [state.settings.accent, '#ec849d', '#ecc964', '#5ebfa4', '#9b8bda'];
  const x = anchor.left + anchor.width / 2;
  const y = anchor.top + anchor.height / 2;
  const animations = Array.from({ length: 36 }, (_, index) => {
    const piece = document.createElement('i');
    piece.className = 'confetti-piece';
    piece.style.background = colors[index % colors.length];
    piece.style.left = `${x}px`;
    piece.style.top = `${y}px`;
    piece.style.borderRadius = index % 3 === 0 ? '50%' : '1px';
    layer.append(piece);
    const horizontal = (Math.random() - .5) * 230;
    const rise = 45 + Math.random() * 90;
    const rotation = (Math.random() - .5) * 600;
    return piece.animate([
      { transform: 'translate(0,0) rotate(0)', opacity: 1 },
      { transform: `translate(${horizontal * .65}px,${-rise}px) rotate(${rotation * .5}deg)`, opacity: 1, offset: .4 },
      { transform: `translate(${horizontal}px,${80 + Math.random() * 90}px) rotate(${rotation}deg)`, opacity: 0 }
    ], { duration: 850 + Math.random() * 400, easing: 'cubic-bezier(.15,.65,.45,1)', fill: 'forwards' }).finished;
  });
  if (['cat', 'dog'].includes(state.settings.celebrationStyle)) {
    const mascot = document.createElement('div');
    mascot.className = `celebration-mascot ${state.settings.celebrationStyle}`;
    mascot.innerHTML = `${mascotSVG(state.settings.celebrationStyle)}<span>Nice work!</span>`;
    layer.append(mascot);
    animations.push(mascot.animate([
      { transform: 'translateY(160px) rotate(-8deg)', opacity: 0 },
      { transform: 'translateY(-12px) rotate(5deg)', opacity: 1, offset: .2 },
      { transform: 'translateY(0) rotate(-3deg)', opacity: 1, offset: .38 },
      { transform: 'translateY(0) rotate(3deg)', opacity: 1, offset: .7 },
      { transform: 'translateY(160px) rotate(0)', opacity: 0 }
    ], { duration: 2100, easing: 'ease-in-out', fill: 'forwards' }).finished);
  }
  Promise.allSettled(animations).then(() => layer.remove());
}

async function toggleTask(id, anchor) {
  let completed, followUp;
  const saved = await commit(next => {
    const task = next.tasks.find(task => task.id === id);
    followUp = isWaiting(task);
    completed = !task.completed;
    task.completed = completed;
    task.completedAt = completed ? new Date().toISOString() : null;
  });
  // Completing early removes the row from Waiting. Keep Undo within reach
  // even when a phone's modal sheet makes the ordinary toast inaccessible.
  if (followUp) {
    const status = dialog.open && dialog.querySelector('.waiting-status');
    if (status) {
      status.textContent = saved ? 'Follow-up completed' : toastElement.textContent;
      if (saved) status.insertAdjacentHTML('beforeend', '<button data-action="undo">Undo</button>');
    } else if (saved) toast('Follow-up completed', true);
  }
  if (saved && completed) celebrate(anchor);
}

async function request(path, options) {
  const response = await plannerFetch(path, options);
  const result = await response.json();
  if (!response.ok) {
    const error = new Error(result.error || 'Unable to connect to Daybook.');
    error.status = response.status;
    if (response.status === 409) {
      state = result.state;
      revision = result.revision;
      error.latest = { state, revision };
      undoStack.length = 0;
      redoStack.length = 0;
      render();
    }
    throw error;
  }
  return result;
}

function endpoint() { return `/api/state?through=${addDays(viewStart, state?.settings.days || 5)}`; }

function commit(change, message, options = {}) {
  pending++;
  updateStatus();
  const operation = saveQueue.then(async () => {
    try {
      const write = (next, expected) => request(endpoint(), {
        method: 'PUT', headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ state: next, revision: expected, importing: options.importing || false })
      });
      const { saved, before } = await savePlannerChange({ state, revision }, change, write, todayKey);
      saveError = false;
      syncPaused = false;
      state = saved.state;
      revision = saved.revision;
      if (before && options.history !== false) {
        undoStack.push(before);
        if (undoStack.length > 50) undoStack.shift();
        redoStack.length = 0;
      }
      render();
      if (message && before) toast(message, options.history !== false, options.view);
      return true;
    } catch (error) {
      saveError = true;
      toast(error.message, false);
      return false;
    } finally {
      pending--;
      updateStatus();
    }
  });
  saveQueue = operation.catch(() => {});
  return operation;
}

function updateStatus() {
  const element = document.querySelector('.save-status');
  const label = pending ? 'Saving…' : saveError ? 'Couldn’t save — retry' : syncPaused ? 'Sync paused · retrying' : isCloud ? 'Saved to cloud' : 'Saved on this Mac';
  if (element) {
    element.textContent = label;
    element.classList.toggle('needs-attention', saveError || syncPaused);
    element.classList.toggle('saving', pending > 0);
  }
  const preferenceStatus = preferences.querySelector('.preferences-status');
  if (preferenceStatus) preferenceStatus.textContent = label;
  preferences.setAttribute('aria-busy', String(pending > 0));
}

async function history(direction) {
  await saveQueue;
  const source = direction === 'undo' ? undoStack : redoStack;
  const target = direction === 'undo' ? redoStack : undoStack;
  if (!source.length) return;
  const previous = source.at(-1);
  const current = clone(state);
  if (await commit(next => Object.assign(next, clone(previous)), direction === 'undo' ? 'Change undone' : 'Change restored', { history: false })) {
    source.pop();
    target.push(current);
    render();
  }
}

function taskRow(task, location, today) {
  const linkedList = location.startsWith('date:') && state.lists.find(list => list.id === task.listId);
  const scheduled = location.startsWith('list:') && task.date;
  const badge = linkedList ? `<button class="task-context" data-action="show-list" data-id="${linkedList.id}" title="In ${escape(linkedList.name)}" aria-label="Show list ${escape(linkedList.name)}">${escape(linkedList.name)}</button>` : scheduled ? `<button class="task-context" data-action="show-day" data-date="${task.date}" title="Scheduled for ${formatDate(task.date)}" aria-label="Show scheduled day ${formatDate(task.date)}">${formatDate(task.date, { day: 'numeric', month: 'short' })}</button>` : '';

  const followUp = waitingBadge(task, today);
  return `<div class="task-row ${followUp ? 'with-wait' : ''} ${task.completed ? 'done' : ''} ${task.color ? `color-${task.color}` : ''}" draggable="true" data-task="${task.id}">
    <button class="task-check" role="checkbox" aria-checked="${task.completed}" aria-label="${task.completed ? 'Reopen' : 'Complete'} ${escape(task.title)}" data-action="toggle" data-id="${task.id}"></button>
    <button class="task-title" draggable="true" data-action="edit-title" data-id="${task.id}" title="${escape(task.title)}">${escape(task.title)}</button>
    ${followUp ? `<span class="wait-meta">${followUp}${badge}</span>` : badge}
    ${task.ruleId ? `<button class="repeat-mark" aria-label="Edit recurring schedule" title="Recurring task" data-action="edit-rule" data-id="${task.ruleId}">↻</button>` : ''}
    <button class="icon task-more ${task.notes ? 'has-notes' : ''}" aria-label="Details for ${escape(task.title)}" title="Open task details" data-action="task" data-id="${task.id}">${icon('note')}</button>
  </div>`;
}

function taskZone(location, tasks) {
  const today = todayKey();
  const visible = tasks.filter(task => !task.skipped && (state.settings.showCompleted || !task.completed)).sort((a, b) => taskOrder(a, location) - taskOrder(b, location));
  const label = location === 'inbox' ? 'Inbox' : location.startsWith('date:') ? formatDate(location.slice(5)) : state.lists.find(list => list.id === location.slice(5))?.name;
  return `<div class="task-zone" data-location="${location}">${visible.map(task => taskRow(task, location, today)).join('')}
    <form class="new-task" data-location="${location}"><input name="title" data-entry="${location}" aria-label="Add task to ${escape(label)}" placeholder="Type a to-do…" maxlength="1000" autocomplete="off"></form>
  </div>`;
}

function render() {
  if (!state) return;
  habitOrder.cancel();
  if (app.querySelector('.planner')) taskDrafts = [...app.querySelectorAll('[data-entry]')].filter(input => input.value).map(input => [input.dataset.entry, input.value]);
  const habitFocus = document.activeElement?.dataset;
  const focused = document.activeElement?.dataset.entry;
  const selection = focused ? [document.activeElement.selectionStart, document.activeElement.selectionEnd] : null;
  const s = state.settings;
  document.documentElement.style.setProperty('--accent', s.accent);
  const rgb = s.accent.match(/[a-f\d]{2}/gi).map(hex => parseInt(hex, 16) / 255).map(v => v <= .04045 ? v / 12.92 : ((v + .055) / 1.055) ** 2.4);
  const luminance = rgb[0] * .2126 + rgb[1] * .7152 + rgb[2] * .0722;
  document.documentElement.style.setProperty('--accent-ink', luminance > .179 ? '#17191d' : '#ffffff');
  document.documentElement.style.setProperty('--text', { small: '12px', medium: '14px', large: '16px' }[s.size]);
  document.documentElement.style.setProperty('--row', { compact: '30px', comfortable: '34px', relaxed: '40px' }[s.spacing]);
  document.body.classList.toggle('dark', s.theme === 'dark' || (s.theme === 'system' && matchMedia('(prefers-color-scheme: dark)').matches));
  document.body.classList.toggle('no-lines', !s.lines);
  document.body.dataset.bullets = s.bulletStyle || 'plain';
  syncPreferences(preferences, s);
  const habits = inHabits();
  document.title = `${state.name} · ${habits ? 'Habits' : 'Daily planner'}`;
  activeGroup = ['inbox', ':waiting'].includes(activeGroup) || state.groups.some(group => group.id === activeGroup) ? activeGroup : state.groups[0].id;
  const lists = state.lists.filter(list => list.groupId === activeGroup);
  const today = todayKey();
  if (phone.matches) {
    const oldKey = app.firstElementChild?.dataset.page;
    const scroll = app.querySelector('.phone-scroll')?.scrollTop;
    app.innerHTML = phonePage(state, phoneTab(), habits ? habitDay : viewStart, today);
    if (scroll && oldKey === app.firstElementChild.dataset.page) app.querySelector('.phone-scroll').scrollTop = scroll;
  } else app.innerHTML = `
    <header class="topbar">
      <div class="top-left">
        <button class="brand" data-action="rename-planner" title="Rename your planner">${escape(state.name)}</button>
        ${habits ? '' : `<span class="divider"></span>${iconButton('plus', 'Quick capture (Q)', 'capture')}${iconButton('search', 'Search tasks (⌘K)', 'search')}<span class="month-caption">${formatDate(viewStart, { month: 'long', year: 'numeric' })}</span>`}
      </div>
      <nav class="section-switch" aria-label="Daybook views">
        <a href="#tasks" ${habits ? '' : 'aria-current="page"'}>${icon('tasks')}Tasks</a>
        <a href="#habits" ${habits ? 'aria-current="page"' : ''}>${icon('habits')}Habits</a>
      </nav>
      <nav class="nav" aria-label="Date navigation">
        <button class="text-button" data-action="today">Today</button>
        ${habits ? '' : iconButton('previous', 'Previous page', 'navigate', `data-offset="-${s.days}"`)}
        ${iconButton('left', 'Previous day', 'navigate', 'data-offset="-1"')}
        ${iconButton('right', 'Next day', 'navigate', 'data-offset="1"')}
        ${habits ? '' : iconButton('next', 'Next page', 'navigate', `data-offset="${s.days}"`)}
        ${iconButton('calendar', 'Jump to date', 'calendar')}
      </nav>
    </header>
    ${habits ? habitPage(state.habits || [], habitDay, today) : taskPage(s, lists, today)}
    <footer>
      <div class="footer-left">${iconButton('settings', 'Preferences', 'settings', `aria-expanded="${preferencesOpen}" aria-controls="preferences"`)}${habits ? '' : iconButton('repeat', 'Recurring tasks', 'rules')}${iconButton('undo', 'Undo (⌘Z)', 'undo', undoStack.length ? '' : 'disabled')}</div>
      <div class="view-switch">${habits ? '' : [1, 3, 5, 7].map(days => `<button class="${s.days === days ? 'active' : ''}" aria-label="${days} day view" aria-pressed="${s.days === days}" data-action="view" data-days="${days}">${days}</button>`).join('') + '<span class="divider"></span>'}${iconButton('moon', 'Toggle dark mode', 'theme')}</div>
      <div class="footer-right"><span class="save-status${habits ? ' habit-sync' : ''}" role="status"></span>${iconButton('download', 'Backups and data', 'data')}${iconButton('help', 'Help and shortcuts', 'help')}</div>
    </footer>`;
  for (const [key, value] of taskDrafts) {
    const input = app.querySelector(`[data-entry="${key}"]`);
    if (input) input.value = value;
  }
  if (focused) {
    const input = app.querySelector(`[data-entry="${focused}"]`);
    if (input) { input.focus(); input.setSelectionRange(...selection); }
  }
  if (habits && habitFocus?.action === 'habit-toggle') {
    app.querySelector(`[data-action="habit-toggle"][data-id="${habitFocus.id}"]`)?.focus({ preventScroll: true });
  }
  if (dialog.open) updateHabitHistory?.();
  if (dialog.open && dialog.querySelector('.habit-manager')) {
    dialog.querySelector('.dialog-body').innerHTML = habitManager(state.habits || []);
  }
  if (dialog.open && dialog.querySelector('.waiting-list')) {
    dialog.querySelector('.dialog-body').innerHTML = waitingList(state, today);
  }
  updateStatus();
}

function taskPage(s, lists, today) {
  const waiting = waitingTasks(state);
  return `<main>
      <section class="planner" aria-label="Daily planner">
        <div class="days-grid" style="--days:${s.days}">${Array.from({ length: s.days }, (_, index) => {
          const day = addDays(viewStart, index);
          return `<section class="day-column ${day === today ? 'today' : ''}" aria-label="${formatDate(day)}">
            <div class="day-heading"><div class="date-label">${formatDate(day)}</div><h2>${weekdayNames[parseDate(day).getDay()]}${day === today ? '<span class="today-label">today</span>' : ''}</h2></div>
            ${taskZone(`date:${day}`, state.tasks.filter(task => task.date === day))}
          </section>`;
        }).join('')}</div>
      </section>
      <nav class="groups-bar" aria-label="List groups"><button class="group-tab inbox-tab ${activeGroup === 'inbox' ? 'active' : ''}" data-action="inbox" data-inbox-drop aria-current="${activeGroup === 'inbox'}">${icon('inbox')}Inbox<span class="group-count">${state.tasks.filter(task => isInboxTask(task) && !task.completed).length}</span></button>
        <button class="group-tab inbox-tab ${activeGroup === ':waiting' ? 'active' : ''}" data-action="waiting" data-waiting-drop aria-current="${activeGroup === ':waiting'}" title="Review follow-ups or drop a task here">${icon('waiting')}Waiting<span class="group-count">${waiting.length}</span></button>
        ${state.groups.map(group => `<button class="group-tab ${activeGroup === group.id ? 'active' : ''}" draggable="true" data-group="${group.id}" data-action="group" data-id="${group.id}" title="Drag to reorder; drop a list here to move it" aria-current="${activeGroup === group.id}"><span class="drag-grip" aria-hidden="true">${icon('grip')}</span>${escape(group.name)}<span class="group-count">${state.lists.filter(list => list.groupId === group.id).length}</span></button>`).join('')}
        ${iconButton('plus', 'Add group', 'add-group')}
        <span class="group-settings">${['inbox', ':waiting'].includes(activeGroup) ? '' : iconButton('more', 'Manage this group', 'manage-group', `data-id="${activeGroup}"`)}</span>
      </nav>
      <section class="shelf" aria-label="Task lists">
        ${activeGroup === ':waiting' ? waitingList(state, today, waiting) : activeGroup === 'inbox' ? `<section class="inbox-column"><div class="inbox-heading"><div><h2>Inbox</h2><p>Capture now. Give it a day or a list when you’re ready.</p></div><button class="secondary" data-action="capture">Quick capture <kbd>Q</kbd></button></div>${taskZone('inbox', state.tasks.filter(isInboxTask))}</section>` : `
        <div class="lists-grid ${lists.length === 0 ? 'empty-group' : ''}" style="--list-count:${lists.length}">${lists.map(list => `<section class="list-column" data-list="${list.id}">
          <div class="list-heading" draggable="true" data-list-drag="${list.id}" title="Drag to reorder or move to another group"><span class="drag-grip" aria-hidden="true">${icon('grip')}</span><h2>${escape(list.name)}</h2>${iconButton('more', `Manage ${list.name}`, 'manage-list', `data-id="${list.id}"`)}</div>
          ${taskZone(`list:${list.id}`, tasksInList(state, list.id))}
        </section>`).join('')}
        <button class="add-list" data-action="add-list">＋ New list</button></div>`}
      </section>
    </main>`;
}

function openDialog(title, body, drawer = false) {
  updateHabitHistory = null;
  dialog.className = drawer ? 'drawer' : '';
  dialog.innerHTML = `<div class="dialog-head"><h2>${escape(title)}</h2>${iconButton('close', 'Close dialog', 'close')}</div><div class="dialog-body">${body}</div>`;
  dialog.setAttribute('aria-label', title);
  if (!dialog.open) dialog.showModal();
  positionPhoneSheet();
  dialog.scrollTop = 0;
  return dialog.querySelector('.dialog-body');
}

// iOS shrinks the visual viewport, but leaves fixed dialogs on the layout viewport.
function positionPhoneSheet() {
  if (!dialog.open) return;
  const viewport = window.visualViewport;
  const inset = phone.matches && viewport && Math.abs(viewport.scale - 1) < 0.01
    ? Math.max(0, innerHeight - viewport.height - viewport.offsetTop) : 0;
  dialog.style.setProperty('--keyboard', inset + 'px');
}
window.visualViewport?.addEventListener('resize', positionPhoneSheet);
window.visualViewport?.addEventListener('scroll', positionPhoneSheet);

function habitDialog(id, name, period) {
  const habit = state.habits?.find(item => item.id === id);
  const body = openDialog(habit ? 'Habit details' : 'New habit', habitForm(habit, name, habitDay, todayKey(), period), true);
  const form = body.querySelector('form');
  const error = form.querySelector('.habit-error');
  setupWeekdays(form);
  const readNotes = setupHabitNotes(form, habit);
  const readMeasurement = setupMeasurement(form);
  const settingsChanged = item => JSON.stringify(measurementSettings(item)) !== JSON.stringify(measurementSettings(habit));
  if (!habit) form.elements.title.focus();
  form.onsubmit = async event => {
    event.preventDefault();
    const data = new FormData(form);
    const title = data.get('title').trim();
    const days = data.getAll('weekday').map(Number);
    const nextPeriod = data.get('period');
    if (!title) {
      error.textContent = 'Give the habit a name.';
      form.elements.title.focus();
      return;
    }
    if (!days.length || form.ariaBusy === 'true') return;
    form.ariaBusy = 'true';
    const newId = habit ? null : uid();
    const notes = readNotes();
    const measurement = readMeasurement();
    const saved = await commit(next => {
      if (habit) {
        const item = next.habits.find(item => item.id === id);
        if (!item || settingsChanged(item)) throw new Error('Tracking changed on another device. Reopen the habit to review it.');
        if (JSON.stringify(item.notes) !== JSON.stringify(habit.notes)) {
          throw new Error('Your notes changed on another device. Copy your draft before reopening this habit.');
        }
        item.name = title;
        changeHabitSchedule(item, todayKey(), days, item.schedules.at(-1).paused);
        if (habitPeriod(item) !== nextPeriod) moveHabit(next.habits, id, nextPeriod);
      } else {
        next.habits.push({ id: newId, name: title, period: nextPeriod, schedules: [{ from: data.get('start'), days, paused: false }], completed: [] });
      }
      const updated = next.habits.find(item => item.id === (id || newId));
      configureMeasurement(updated, measurement);
      if (notes) updated.notes = notes;
      else delete updated.notes;
    }, habit ? 'Habit updated' : 'Habit added');
    if (!form.isConnected) return;
    form.ariaBusy = 'false';
    if (saved) {
      dialog.close();
      if (!habit && habitDay < data.get('start')) selectHabitDay(data.get('start'));
      if (!habit && phone.matches) app.querySelector(`[data-action="habit-toggle"][data-id="${newId}"]`)?.scrollIntoView({ block: 'nearest' });
    } else error.textContent = toastElement.textContent;
  };

  if (!habit) return;
  const history = body.querySelector('#habit-history');
  let month = habitDay;
  updateHabitHistory = () => {
    const item = state.habits?.find(item => item.id === id);
    if (!item || settingsChanged(item) || item.name !== habit.name || habitPeriod(item) !== habitPeriod(habit) || JSON.stringify(item.schedules) !== JSON.stringify(habit.schedules) || JSON.stringify(item.notes) !== JSON.stringify(habit.notes)) {
      // Keep the user's draft visible, but don't let it replace a newer schedule.
      error.textContent = 'This habit changed on another device. Copy any draft notes before reopening it.';
      for (const control of form.elements) {
        if (control.matches('fieldset')) continue;
        if (control.matches('textarea,input[type="text"]')) control.readOnly = true;
        else control.disabled = true;
      }
      history.hidden = true;
      return;
    }
    const focusedDate = history.contains(document.activeElement) && document.activeElement.dataset.date;
    const expanded = history.querySelector('.measure-month')?.open;
    history.innerHTML = habitHistory(item, month, todayKey());
    const readings = history.querySelector('.measure-month');
    if (readings && expanded) readings.open = true;
    form.querySelector('#habit-effective').textContent = scheduleHint(item, todayKey());
    if (focusedDate) history.querySelector(`[data-date="${focusedDate}"]`)?.focus({ preventScroll: true });
  };
  history.onclick = async event => {
    const button = event.target.closest('button');
    if (!button || button.disabled || history.ariaBusy === 'true') return;
    const { action, date } = button.dataset;
    if (action === 'habit-history') {
      history.ariaBusy = 'true';
      const saved = await checkHabit(button);
      history.ariaBusy = 'false';
      if (!saved) { error.textContent = toastElement.textContent; return; }
    }
    if (action === 'habit-history-month') {
      month = date;
      updateHabitHistory();
      history.querySelector(`[aria-label="${button.getAttribute('aria-label')}"]`)?.focus({ preventScroll: true });
    }
  };
}

function readingDialog(id, date) {
  const habit = state.habits.find(item => item.id === id);
  const today = todayKey();
  if (!habit?.measurement?.enabled || date > today) return;
  const original = habitReading(state, id, date);
  const body = openDialog(habit.name, readingForm(habit, date, today), true);
  const form = body.querySelector('form');
  setupReading(form, habit.measurement, date, today, async (value, done) => {
    const anchor = form.elements.done.getBoundingClientRect();
    const saved = await commit({ ...original, value, done }, 'Habit updated');
    if (!saved) return toastElement.textContent;
    if (!form.isConnected || !dialog.open) return;
    dialog.close();
    if (done && !original.wasDone && date === todayKey()) celebrate(anchor);
    app.querySelector(`[data-action="habit-reading"][data-id="${id}"]`)?.focus({ preventScroll: true });
  });
}

async function checkHabit(button) {
  const { id, date } = button.dataset;
  const done = (button.getAttribute('aria-checked') ?? button.getAttribute('aria-pressed')) !== 'true';
  const anchor = button.getBoundingClientRect();
  const saved = await commit(habitCheckIn(state, id, date, done));
  if (saved && done && date === todayKey() && button.dataset.action === 'habit-toggle') celebrate(anchor);
  return saved;
}

function simpleForm(title, label, value, save) {
  openDialog(title, `<form id="simple-form"><label class="field"><span>${escape(label)}</span><input name="name" required maxlength="60" value="${escape(value)}" autofocus></label><div class="actions"><button type="button" class="secondary" data-action="close">Cancel</button><button class="primary">Save</button></div></form>`);
  dialog.querySelector('input').select();
  dialog.querySelector('form').onsubmit = async event => {
    event.preventDefault();
    const value = new FormData(event.currentTarget).get('name').trim();
    if (value && await save(value)) dialog.close();
  };
}

function newTask(title, location) {
  return { id: uid(), title, notes: '', date: location.startsWith('date:') ? location.slice(5) : null, listId: location.startsWith('list:') ? location.slice(5) : null, completed: false, completedAt: null, color: '', order: Date.now(), ruleId: null, occurrenceDate: null, createdAt: new Date().toISOString() };
}

function offerFollowUp(form, draft) {
  form.querySelector('.capture-status').insertAdjacentHTML('beforebegin', waitingOption());
  form.querySelector('.capture-wait').onclick = () => {
    if (!form.elements.title.readOnly) taskDialog(null, { draft: draft() });
  };
}

function captureDialog() {
  if (dialog.open) return;
  let draft;
  try { draft = JSON.parse(localStorage.getItem(captureDraftKey())); } catch {}
  if (!draft || typeof draft.title !== 'string' || !/^capture-[a-f0-9-]{36}$/i.test(draft.id)) draft = { id: `capture-${uid()}`, title: '' };
  if (phone.matches) return phoneCapture(draft);
  openDialog('Quick capture', `<form id="capture-form"><label class="sr-only" for="capture-title">Task to capture</label><input id="capture-title" name="title" class="capture-input" placeholder="What’s on your mind?" value="${escape(draft.title)}" maxlength="1000" required autocomplete="off" autofocus><div class="capture-destination">${icon('inbox')} Inbox <span>Organise it later</span></div><div class="capture-status" role="status" aria-live="polite"></div><div class="capture-bottom"><span class="capture-shortcut">Q here · ⌃⌥Space on your Mac</span><button class="primary">Add to Inbox</button></div><p class="hint companion-status">Checking Mac shortcut…</p></form>`);
  dialog.classList.add('capture-dialog');
  const form = dialog.querySelector('form');
  const input = form.elements.title;
  const status = form.querySelector('.capture-status');
  offerFollowUp(form, () => ({ id: draft.id, title: input.value }));
  const remember = () => { draft.title = input.value; try { localStorage.setItem(captureDraftKey(), JSON.stringify(draft)); } catch {} };
  input.addEventListener('input', remember);
  input.focus();
  request('/api/companion').then(info => {
    if (!form.isConnected) return;
    form.querySelector('.companion-status').textContent = isCloud ? 'Saved to your cloud Inbox. The Mac shortcut can open this capture window.' : info.active && info.available ? 'Mac shortcut ready · Control + Option + Space' : info.active ? 'The Mac shortcut is in use by another app. Quick capture is available in the Daybook menu bar.' : 'For capture from any app, open Daybook Capture.app in the teuxdeux folder.';
  }).catch(() => { if (form.isConnected) form.querySelector('.companion-status').textContent = 'Mac shortcut requires Daybook Capture.app.'; });
  form.onsubmit = event => {
    event.preventDefault();
    if (!input.value.trim()) return;
    remember();
    const captured = { ...draft };
    const submit = form.querySelector('.primary');
    submit.disabled = true;
    input.readOnly = true;
    status.textContent = 'Saving…';
    pending++;
    updateStatus();
    const operation = saveQueue.then(async () => {
      try {
        const result = await request('/api/capture', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(captured) });
        state = result.state;
        revision = result.revision;
        saveError = false;
        syncPaused = false;
        undoStack.length = 0;
        redoStack.length = 0;
        try { localStorage.removeItem(captureDraftKey()); } catch {}
        activeGroup = 'inbox';
        render();
        if (form.isConnected) dialog.close();
        toast('Added to Inbox');
      } catch (error) {
        saveError = true;
        status.textContent = `${error.message} Your draft is kept. Retry when connected.`;
        submit.disabled = false;
        input.readOnly = false;
        input.focus();
      } finally { pending--; updateStatus(); }
    });
    saveQueue = operation.catch(() => {});
  };
}

function phoneCapture(draft) {
  const today = todayKey();
  const choices = [[null, 'Inbox'], [today, 'Today'], [addDays(today, 1), 'Tomorrow']];
  const extra = validDate(draft.date) ? draft.date : phoneTab() === 'tasks' && viewStart > today ? viewStart : null;
  if (extra && !choices.some(([date]) => date === extra)) choices.push([extra, formatDate(extra, { day: 'numeric', month: 'short' })]);
  let index = Math.max(0, choices.findIndex(([date]) => date === draft.date));
  const body = openDialog('Quick capture', `<form id="phone-capture-form">
    <input name="title" aria-label="Task name" maxlength="1000" autocomplete="off" required autofocus enterkeyhint="done" placeholder="What’s on your mind?" value="${escape(draft.title)}">
    <div class="phone-destinations" role="group" aria-label="Save task to">${choices.map(([, label], i) => `<button type="button" data-choice="${i}">${label}</button>`).join('')}</div>
    <div class="capture-status" role="status"></div><button type="submit" class="primary"></button>
  </form>`);
  dialog.classList.add('phone-sheet');
  const form = body.querySelector('form');
  const input = form.elements.title;
  const submit = form.querySelector('[type=submit]');
  const status = form.querySelector('.capture-status');
  const buttons = [...form.querySelectorAll('[data-choice]')];
  const key = captureDraftKey();
  offerFollowUp(form, () => ({ id: draft.id, title: input.value, date: choices[index][0] }));
  const update = () => {
    buttons.forEach((button, i) => button.setAttribute('aria-pressed', String(i === index)));
    submit.disabled = !input.value.trim();
    submit.textContent = 'Add to ' + choices[index][1];
  };
  const remember = () => {
    draft = { id: draft.id, title: input.value, date: choices[index][0] };
    try {
      if (draft.title) localStorage.setItem(key, JSON.stringify(draft));
      else localStorage.removeItem(key);
    } catch {}
    update();
  };
  buttons.forEach((button, i) => button.onclick = () => {
    index = i;
    remember();
    input.focus({ preventScroll: true });
  });
  input.oninput = remember;
  update();
  input.focus();
  form.onsubmit = async event => {
    event.preventDefault();
    if (!input.value.trim() || input.readOnly) return;
    remember();
    const [date, label] = choices[index];
    input.readOnly = submit.disabled = true;
    buttons.forEach(button => { button.disabled = true; });
    status.textContent = 'Saving…';
    const saved = await commit({ type: 'capture', ...draft });
    if (!saved) {
      status.textContent = toastElement.textContent + ' Retry when connected.';
      buttons.forEach(button => { button.disabled = false; });
      input.readOnly = submit.disabled = false;
      return;
    }
    try { if (JSON.parse(localStorage.getItem(key))?.id === draft.id) localStorage.removeItem(key); } catch {}
    if (form.isConnected && dialog.open) dialog.close();
    const task = state.tasks.find(t => t.id === draft.id);
    if (!task || task.date !== date || task.listId) { toast('Already saved in your planner'); return; }
    const tab = date ? 'tasks' : 'inbox';
    function reveal() {
      if (phoneTab() !== tab || (date && date !== viewStart)) selectPhoneTab(tab, date);
      app.querySelector(`[data-action="toggle"][data-id="${draft.id}"]`)?.scrollIntoView({ block: 'nearest' });
    }
    const visible = phoneTab() === tab && (!date || date === viewStart);
    if (visible) reveal();
    toast('Added to ' + label, false, visible ? null : reveal);
  };
}

function removeTask(next, id) {
  const task = next.tasks.find(task => task.id === id);
  if (task?.ruleId) {
    const rule = next.rules.find(rule => rule.id === task.ruleId);
    if (rule) rule.excludedDates.push(task.occurrenceDate);
  }
  next.tasks = next.tasks.filter(task => task.id !== id);
}

function editTitle(id, sourceRow) {
  const task = state.tasks.find(task => task.id === id);
  const row = sourceRow || app.querySelector(`[data-task="${id}"]`);
  if (!task || !row || row.querySelector('input')) return;
  const button = row.querySelector('.task-title');
  const input = document.createElement('input');
  input.className = 'inline-title';
  input.value = task.title;
  input.maxLength = 1000;
  input.setAttribute('aria-label', 'Edit task title');
  button.replaceWith(input);
  row.draggable = false;
  input.focus();
  input.select();
  let finished = false;
  const save = async () => {
    if (finished) return;
    finished = true;
    const title = input.value.trim();
    if (title && title !== task.title) {
      const saved = await commit(next => { next.tasks.find(item => item.id === id).title = title; });
      if (!saved) { finished = false; input.focus(); }
    } else render();
  };
  input.onblur = save;
  input.onkeydown = event => {
    if (event.key === 'Enter') { event.preventDefault(); save(); }
    if (event.key === 'Escape') { finished = true; render(); }
  };
}

function locationOptions(selected) {
  return `<option value="" ${!selected ? 'selected' : ''}>No list</option>${state.groups.map(group => `<optgroup label="${escape(group.name)}">${state.lists.filter(list => list.groupId === group.id).map(list => `<option value="${list.id}" ${selected === list.id ? 'selected' : ''}>${escape(list.name)}</option>`).join('')}</optgroup>`).join('')}`;
}

function showWaiting() {
  if (phone.matches) {
    openDialog('Waiting', waitingList(state, todayKey()), true);
    dialog.classList.add('waiting-sheet');
  } else {
    if (inHabits()) window.history.replaceState(window.history.state, '', '#tasks');
    activeGroup = ':waiting';
    render();
    app.querySelector('.waiting-head')?.scrollIntoView({ block: 'nearest' });
  }
}

function taskDialog(id, { draft, startWaiting = false } = {}) {
  const creating = !id;
  const today = todayKey();
  const task = creating ? { ...newTask(draft?.title || '', 'inbox'), id: draft?.id || 'capture-' + uid(), date: draft?.date || null }
    : state.tasks.find(task => task.id === id);
  if (!task) return;
  openDialog(creating ? 'New follow-up' : 'Task details', `<form id="task-form">
    <div class="task-panel-title">${creating ? icon('waiting') : `<button type="button" class="panel-complete ${task.completed ? 'is-complete' : ''}" id="task-complete" aria-label="${task.completed ? 'Reopen task' : 'Complete task'}" title="${task.completed ? 'Reopen task' : 'Complete task'}">${icon('check')}</button>`}<input class="panel-title-input" aria-label="To-do" name="title" required maxlength="1000" placeholder="What are you waiting for?" value="${escape(task.title)}"></div>
    ${waitingFields(task, creating)}
    <div class="field-row"><label class="field"><span>List · optional</span><select name="location">${locationOptions(task.listId)}</select></label><label class="field" id="task-date-field"><span>Scheduled day · optional</span><input type="date" name="date" min="2000-01-01" max="2100-12-31" value="${task.date || ''}"></label></div>
    ${waitingShortcuts(today)}
    <p class="hint" id="wait-hint" aria-live="polite"></p>
    <p class="hint linked-explanation">Scheduled tasks stay in their list. With no list or day, this task lives in Inbox.</p>
    <label class="field"><span>Notes</span><textarea class="task-notes" name="notes" placeholder="Add a note, a link, or the next step…" maxlength="50000">${escape(task.notes)}</textarea></label>
    ${creating ? '' : `<label class="field"><span>Highlight</span><select name="color">${[['', 'None'], ['yellow', 'Yellow'], ['pink', 'Pink'], ['blue', 'Blue'], ['green', 'Green']].map(([value, label]) => `<option value="${value}" ${task.color === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
    <div class="actions task-scheduling" style="justify-content:flex-start;margin-top:0"><button type="button" class="secondary" id="move-tomorrow">Tomorrow</button><button type="button" class="secondary" id="clear-task-date">Clear day</button><button type="button" class="secondary" id="task-repeat">${task.ruleId ? 'Edit repeat' : 'Make recurring'}</button></div>`}
    ${task.rolledFrom ? `<p class="hint">Carried forward from ${formatDate(task.rolledFrom)}.</p>` : ''}
    <p class="task-error" role="alert"></p>
    <div class="actions task-save">${creating ? '' : `<button type="button" class="danger" id="delete-task">Delete ${task.ruleId ? 'this occurrence' : 'task'}</button>`}<button type="button" class="secondary" data-action="close">Cancel</button><button type="submit" class="primary">Save task</button></div>
  </form>`, true);
  dialog.classList.add('task-drawer');
  const form = dialog.querySelector('form');
  const fields = form.elements;
  const waiting = setupWaiting(form, task, today, { creating, startWaiting });
  const error = form.querySelector('.task-error');
  if (creating || startWaiting) (fields.title.value.trim() ? fields.waitingOn : fields.title).focus();
  fields.title.oninput = () => fields.title.setCustomValidity(fields.title.value && !fields.title.value.trim() ? 'Enter a task title.' : '');
  const saveDetails = async (complete = false, silent = false) => {
    if (form.ariaBusy === 'true' || !form.reportValidity()) return false;
    const values = new FormData(form);
    const listId = values.get('location') || null;
    const title = values.get('title').trim();
    const date = values.get('date') || null;
    const notes = values.get('notes');
    const waitingOn = waiting() ? values.get('waitingOn').trim() : null;
    const activeFollowUp = waitingOn && !(task.completed && hasFollowUp(task));
    const message = activeFollowUp ? `Follow-up · ${followUpDay(date, today)}` : 'Task saved';
    form.ariaBusy = 'true';
    error.textContent = '';
    const saved = await commit(creating ? { type: 'capture', id: task.id, title, date, listId, notes, waitingOn } : next => {
      const item = next.tasks.find(item => item.id === id);
      const edited = ['title','notes','color','completed','date','listId','ruleId','waitingOn','skipped'];
      if (!item || edited.some(key => item[key] !== task[key])) throw new Error('This task changed elsewhere. Reopen it to review the latest version.');
      Object.assign(item, { title, notes, color: values.get('color'), listId });
      if (waitingOn) setWaiting(next, item, waitingOn, date);
      else stopWaiting(item, date);
      if (complete) { item.completed = !task.completed; item.completedAt = item.completed ? new Date().toISOString() : null; }
    }, complete || silent ? undefined : message, {
      view: activeFollowUp && (phone.matches || activeGroup !== ':waiting' || inHabits()) ? showWaiting : null
    });
    form.ariaBusy = 'false';
    if (!saved) error.textContent = toastElement.textContent;
    if (saved && creating) {
      if (draft) {
        try { if (JSON.parse(localStorage.getItem(captureDraftKey()))?.id === draft.id) localStorage.removeItem(captureDraftKey()); } catch {}
      }
      // Another tab may already have submitted this capture draft or moved it.
      const current = state.tasks.find(item => item.id === task.id);
      if (current && (current.waitingOn !== waitingOn || current.date !== date || current.listId !== listId || current.completed)) {
        toast('This draft was already saved. Review the task.', false, () => taskDialog(task.id));
      }
    }
    return saved;
  };
  form.onsubmit = async event => {
    event.preventDefault();
    if (await saveDetails() && form.isConnected) dialog.close();
  };
  if (creating) return;
  dialog.querySelector('#task-complete').onclick = async event => {
    const anchor = event.currentTarget.getBoundingClientRect();
    if (await saveDetails(true) && form.isConnected) {
      const completed = state.tasks.find(item => item.id === id).completed;
      dialog.close();
      if (completed && waiting()) toast('Follow-up completed', true);
      if (completed) celebrate(anchor);
    }
  };
  dialog.querySelector('#move-tomorrow').onclick = () => { fields.date.value = addDays(todayKey(), 1); };
  dialog.querySelector('#clear-task-date').onclick = () => { fields.date.value = ''; };
  dialog.querySelector('#task-repeat').onclick = async () => {
    if (!waiting() && await saveDetails(false, true) && form.isConnected) ruleDialog(task.ruleId, state.tasks.find(item => item.id === id));
  };
  dialog.querySelector('#delete-task').onclick = async () => { if (await commit(next => removeTask(next, id), 'Task deleted')) dialog.close(); };
}

function ruleLabel(rule) {
  const unit = { daily: 'day', weekly: 'week', monthly: 'month', yearly: 'year' }[rule.frequency];
  let label = rule.frequency === 'weekdays' ? 'Every weekday' : `Every ${rule.interval === 1 ? '' : `${rule.interval} `}${unit}${rule.interval > 1 ? 's' : ''}`;
  if (rule.frequency === 'weekly') label += ` · ${rule.weekdays.map(day => weekdayNames[day].slice(0, 3)).join(', ')}`;
  if (rule.frequency === 'monthly') label += ` · day ${parseDate(rule.start).getDate()}`;
  if (rule.frequency === 'yearly') label += ` · ${formatDate(rule.start, { day: 'numeric', month: 'short' })}`;
  return rule.paused ? `Paused · ${label}` : label;
}

function rulesDialog() {
  openDialog('Recurring tasks', `<button class="primary" data-action="add-rule">＋ New recurring task</button>
    ${state.rules.length ? `<div style="margin-top:20px">${state.rules.map(rule => `<div class="rule-row ${rule.paused ? 'paused' : ''}"><button class="rule-title" data-action="edit-rule" data-id="${rule.id}"><strong>${escape(rule.title)}</strong><small>${escape(ruleLabel(rule))}</small></button>${iconButton(rule.paused ? 'play' : 'pause', rule.paused ? 'Resume schedule' : 'Pause schedule', 'pause-rule', `data-id="${rule.id}"`)}</div>`).join('')}</div>` : '<p class="empty">Make room for your routines.<br>Add a task and choose when it repeats.</p>'}
    <p class="hint">You can also type “Water plants every week” directly into a day.</p>`, true);
}

function ruleDialog(id, task) {
  const existing = state.rules.find(rule => rule.id === id);
  const rule = existing || { id: uid(), title: task?.title || '', notes: task?.notes || '', listId: task?.listId || null, frequency: 'weekly', interval: 1, start: task?.date || todayKey(), end: '', weekdays: [parseDate(task?.date || todayKey()).getDay()], paused: false, excludedDates: [] };
  openDialog(existing ? 'Edit recurring task' : 'New recurring task', `<form id="rule-form">
    <label class="field"><span>To-do</span><input name="title" required maxlength="1000" value="${escape(rule.title)}" autofocus></label>
    <div class="field-row"><label class="field"><span>Repeats</span><select name="frequency">${[['daily', 'Daily'], ['weekdays', 'Every weekday'], ['weekly', 'Weekly'], ['monthly', 'Monthly'], ['yearly', 'Yearly']].map(([value, label]) => `<option value="${value}" ${rule.frequency === value ? 'selected' : ''}>${label}</option>`).join('')}</select></label><label class="field" id="interval-field"><span>Every how many?</span><input name="interval" type="number" min="1" max="365" value="${rule.interval}" required></label></div>
    <div id="weekdays-field"><span class="field-label">On these days</span><div class="weekday-picker">${[1, 2, 3, 4, 5, 6, 0].map(day => `<label><input type="checkbox" name="weekdays" value="${day}" aria-label="${weekdayNames[day]}" ${rule.weekdays.includes(day) ? 'checked' : ''}><span>${weekdayNames[day].slice(0, 2)}</span></label>`).join('')}</div></div>
    <div class="field-row"><label class="field"><span>Starts</span><input type="date" name="start" value="${rule.start}" min="2000-01-01" max="2100-12-31" required></label><label class="field"><span>Ends · optional</span><input type="date" name="end" value="${rule.end || ''}" min="2000-01-01" max="2100-12-31"></label></div>
    <label class="field"><span>List · optional</span><select name="listId">${locationOptions(rule.listId)}</select></label>
    <label class="field"><span>Notes for each occurrence</span><textarea name="notes" style="min-height:90px" maxlength="50000">${escape(rule.notes)}</textarea></label>
    <p class="hint">${existing ? 'Changes apply to unfinished occurrences from today onward. Completed tasks keep their history.' : 'Each occurrence gets its own checkbox. Dates near the end of a month use that month’s last day when needed.'}</p>
    <div class="actions">${existing ? '<button type="button" class="danger" id="delete-rule">Stop repeating</button>' : ''}<button type="button" class="secondary" data-action="close">Cancel</button><button class="primary">Save schedule</button></div>
  </form>`);
  const form = dialog.querySelector('form');
  const toggle = () => {
    dialog.querySelector('#weekdays-field').hidden = form.elements.frequency.value !== 'weekly';
    dialog.querySelector('#interval-field').hidden = form.elements.frequency.value === 'weekdays';
  };
  toggle();
  form.elements.frequency.onchange = toggle;
  if (existing) dialog.querySelector('#delete-rule').onclick = async () => {
    if (await commit(next => {
      next.rules = next.rules.filter(item => item.id !== id);
      next.tasks = next.tasks.filter(item => !(item.ruleId === id && item.occurrenceDate > todayKey() && !item.completed));
      next.tasks.filter(item => item.ruleId === id).forEach(item => { item.ruleId = null; });
    }, 'Recurring schedule stopped')) rulesDialog();
  };
  form.onsubmit = async event => {
    event.preventDefault();
    const data = new FormData(form);
    const updated = { ...rule, listId: data.get('listId') || null, title: data.get('title').trim(), notes: data.get('notes'), frequency: data.get('frequency'), interval: Number(data.get('interval')), start: data.get('start'), end: data.get('end'), weekdays: data.getAll('weekdays').map(Number), generatedThrough: null };
    if (updated.frequency === 'weekly' && !updated.weekdays.length) { toast('Choose at least one weekday.'); return; }
    if (await commit(next => {
      next.rules = next.rules.filter(item => item.id !== rule.id);
      if (existing) next.tasks = next.tasks.filter(item => !(item.ruleId === id && item.occurrenceDate >= todayKey() && !item.completed));
      if (task && !existing) next.tasks = next.tasks.filter(item => item.id !== task.id);
      next.rules.push(updated);
    }, 'Recurring schedule saved')) dialog.close();
  };
}

function manageList(id) {
  const list = state.lists.find(item => item.id === id);
  const count = state.tasks.filter(task => task.listId === id).length;
  openDialog('Manage list', `<form><label class="field"><span>List name</span><input name="name" required maxlength="80" value="${escape(list.name)}"></label>
    <label class="field"><span>Group</span><select name="group">${state.groups.map(group => `<option value="${group.id}" ${group.id === list.groupId ? 'selected' : ''}>${escape(group.name)}</option>`).join('')}</select></label>
    <p class="hint">Drag the list heading to change its position. Tasks move with the list when you change its group.</p>
    <div class="actions"><button type="button" class="danger" id="delete-list">Delete list</button><button class="primary">Save list</button></div></form>`);
  dialog.querySelector('form').onsubmit = async event => {
    event.preventDefault();
    const values = new FormData(event.currentTarget);
    if (await commit(next => Object.assign(next.lists.find(item => item.id === id), { name: values.get('name').trim(), groupId: values.get('group') }), 'List saved')) { activeGroup = values.get('group'); render(); dialog.close(); }
  };
  dialog.querySelector('#delete-list').onclick = () => confirmDelete(`Delete ${list.name}?`, `The ${count} task${count === 1 ? '' : 's'} will be kept. Scheduled tasks keep their day; undated tasks move to Inbox. You can undo this.`, async () => commit(next => { unlinkLists(next, [id]); }, 'List deleted'));
}

function manageGroup(id) {
  const group = state.groups.find(item => item.id === id);
  openDialog('Manage group', `<form><label class="field"><span>Group name</span><input name="name" required maxlength="80" value="${escape(group.name)}"></label><p class="hint">Drag group tabs to rearrange them. Use a list’s menu to move it between groups.</p><div class="actions"><button type="button" class="danger" id="delete-group" ${state.groups.length === 1 ? 'disabled' : ''}>Delete group</button><button class="primary">Save group</button></div></form>`);
  dialog.querySelector('form').onsubmit = async event => {
    event.preventDefault();
    const name = new FormData(event.currentTarget).get('name').trim();
    if (await commit(next => { next.groups.find(item => item.id === id).name = name; }, 'Group saved')) dialog.close();
  };
  dialog.querySelector('#delete-group').onclick = () => confirmDelete(`Delete ${group.name}?`, 'The group and its lists will be removed. Tasks keep their scheduled days; undated tasks move to Inbox. You can undo this.', async () => commit(next => {
    const ids = new Set(next.lists.filter(list => list.groupId === id).map(list => list.id));
    unlinkLists(next, [...ids]);
    next.groups = next.groups.filter(group => group.id !== id);
  }, 'Group deleted'));
}

function confirmDelete(title, description, action) {
  openDialog(title, `<p class="hint">${escape(description)}</p><div class="actions"><button class="secondary" data-action="close">Cancel</button><button class="primary" id="confirm-action">Confirm</button></div>`);
  dialog.querySelector('#confirm-action').onclick = async () => { if (await action()) dialog.close(); };
}

function settingsDialog() {
  if (preferencesOpen) { closePreferences(); return; }
  if (dialog.open) dialog.close();
  preferencesOpen = true;
  if (!preferences.childElementCount) preferences.innerHTML = preferencesMarkup();
  if (isCloud && !preferences.querySelector('[data-setting="timeZone"]')) {
    preferences.querySelector('.preferences-scroll').insertAdjacentHTML('afterbegin',
      '<button class="preferences-link agents-link" data-action="agents">Connected agents <span aria-hidden="true">›</span></button>');
    const zones = [...new Set([state.settings.timeZone, Intl.DateTimeFormat().resolvedOptions().timeZone, ...Intl.supportedValuesOf('timeZone')])].filter(Boolean);
    preferences.querySelector('.local-preferences').insertAdjacentHTML('beforeend', `<label class="field timezone-field"><span>Planner timezone</span><select data-setting="timeZone" aria-label="Planner timezone">${zones.map(zone => `<option value="${escape(zone)}">${escape(zone)}</option>`).join('')}</select></label><button class="preferences-link" data-action="account">Account & sign out</button>`);
  }
  preferences.hidden = false;
  document.body.classList.add('preferences-open');
  document.querySelector('.preferences-backdrop').hidden = false;
  app.querySelector('[data-action="settings"]')?.setAttribute('aria-expanded', 'true');
  syncPreferences(preferences, state.settings);
  updateStatus();
  preferences.querySelector('[data-action="close-preferences"]').focus({ preventScroll: true });
}

function closePreferences() {
  preferencesOpen = false;
  preferences.hidden = true;
  document.body.classList.remove('preferences-open');
  document.querySelector('.preferences-backdrop').hidden = true;
  const opener = app.querySelector('[data-action="settings"]');
  opener?.setAttribute('aria-expanded', 'false');
  opener?.focus({ preventScroll: true });
}

async function updatePreference(key, value) {
  const saved = await commit(next => {
    next.settings[key] = value;
    if (key === 'autoRollover' && value) next.lastRollover = addDays(todayKey(), -1);
  });
  if (saved && key === 'startYesterday' && !phone.matches) await navigate(startDay());
  if (saved && key === 'days') await refresh();
  if (saved && key === 'timeZone') { observedToday = habitDay = todayKey(); await navigate(startDay()); }
  syncPreferences(preferences, state.settings);
  if (!saved) preferences.querySelector('.preferences-status').textContent = 'Couldn’t save. Please try again.';
}

preferences.addEventListener('click', event => {
  const button = event.target.closest('[data-preference]');
  if (button) updatePreference(button.dataset.preference, JSON.parse(button.dataset.value));
});
preferences.addEventListener('change', event => {
  const input = event.target.closest('[data-setting]');
  if (input) updatePreference(input.dataset.setting, input.type === 'checkbox' ? input.checked : input.value);
});

function searchDialog() {
  openDialog('Find a task', '<input class="search-box" id="search-input" type="search" placeholder="Search tasks, people and notes…" aria-label="Search tasks, people and notes" autofocus><div class="search-results"></div>');
  const input = dialog.querySelector('input');
  const results = dialog.querySelector('.search-results');
  input.oninput = () => {
    const query = input.value.trim().toLocaleLowerCase();
    const today = todayKey();
    const found = state.tasks.filter(task => !task.skipped && `${task.title} ${task.notes} ${task.waitingOn || ''}`.toLocaleLowerCase().includes(query));
    results.innerHTML = query ? (found.length ? found.slice(0, 100).map(task => {
      const context = [task.completed && 'Completed', waitingLabel(task, today) || task.waitingOn,
        task.date ? formatDate(task.date) : state.lists.find(list => list.id === task.listId)?.name || 'Inbox'].filter(Boolean).join(' · ');
      return `<button class="search-result" data-action="search-result" data-id="${task.id}"><strong>${escape(task.title)}</strong><small>${escape(context)}</small></button>`;
    }).join('') : '<p class="empty">No tasks found.</p>') : '<p class="hint">Search includes people, completed tasks and notes.</p>';
  };
  input.oninput();
}

function downloadJSON(value, name) {
  const url = URL.createObjectURL(new Blob([JSON.stringify(value, null, 2)], { type: 'application/json' }));
  const link = document.createElement('a'); link.href = url; link.download = name; link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function payloadSize(bytes) {
  if (bytes < 1024) return bytes + ' B';
  return bytes < 1024 ** 2 ? (bytes / 1024).toFixed(1) + ' KiB' : (bytes / 1024 ** 2).toFixed(1) + ' MiB';
}

function dataDialog() {
  openDialog('Backups & data', `<p class="hint">${isCloud ? 'Daybook keeps up to 30 daily snapshots, 20 before imports and 10 before agent removals or recurring schedule changes. Export a copy for independent recovery.' : 'Your tasks are saved in a SQLite database on this Mac, with 30 daily backups in .data/backups.'}</p>
    ${isCloud ? '<p class="hint" id="cloud-usage" role="status">Checking storage…</p>' : ''}
    <div class="section-label">Take a copy</div><button class="primary" data-action="export">Export Daybook backup</button>
    <div class="section-label">Restore a backup</div><p class="hint">Import a Daybook JSON backup to replace this planner. A copy of your current data is saved before importing.</p><button class="secondary" data-action="import">Choose backup file</button>
    ${isCloud ? '<div class="section-label">Cloud snapshots</div><div id="cloud-backups" class="hint">Loading snapshots…</div>' : ''}`, true);
  if (isCloud) {
    const list = dialog.querySelector('#cloud-backups');
    const usage = dialog.querySelector('#cloud-usage');
    request('/api/usage').then(info => {
      if (!usage.isConnected) return;
      usage.textContent = `Planner JSON ${payloadSize(info.plannerBytes)} · ${info.snapshots} snapshots ${payloadSize(info.snapshotBytes)}. Snapshot sizes count shared data once. Database overhead is excluded.`;
    }).catch(() => { if (usage.isConnected) usage.textContent = 'Storage sizes unavailable.'; });
    request('/api/backups').then(items => {
      if (!list.isConnected) return;
      list.innerHTML = items.length ? items.map(item => {
        const label = item.reason === 'before-relational' ? 'Before database migration' : item.reason === 'before-import' ? 'Before import'
          : item.reason === 'before-agent' ? 'Before agent change' : 'Daily snapshot';
        return `<button class="backup-row" data-action="download-backup" data-id="${item.id}">${escape(new Date(item.created_at).toLocaleString())}<small>${label} · revision ${item.revision}</small></button>`;
      }).join('') : 'Snapshots appear after your planner changes.';
    }).catch(error => { if (list.isConnected) list.textContent = error.message; });
  }
}

function accountDialog() {
  openDialog('Your account', `<p class="hint">${accountLabel()}</p><p class="hint">Your tasks are saved online. Signing out removes this browser’s access until you sign in again.</p><div class="actions"><button class="secondary" data-action="close">Close</button><button class="primary" data-action="sign-out">Sign out</button></div>`);
}

function helpDialog() {
  if (inHabits()) {
    openDialog('Tracking habits', `<p>Select New habit to choose a name, weekdays and start date. Check the circle next to a habit to mark it done. Click it again to undo.</p>
      <p>Drag a grip to reorder habits or drop on a time of day. You can also click a grip for move options. Manage habits shows the full routine. The order applies to every day.</p>
      <p>Select a day in the calendar to update past check-ins. The monthly percentage counts scheduled check-ins through today. Your streak counts consecutive scheduled days and gives you until the end of today to check in.</p>
      <p>Open a habit to see its history, change its schedule or archive it. Manage habits includes rest days and archived routines. Restoring a habit keeps earlier check-ins.</p>
      ${[['New habit', 'N'], ['Go to today', 'T'], ['Previous / next day', '← / →'], ['Undo', '⌘ Z'], ['Redo', '⌘ ⇧ Z']].map(([label, key]) => `<div class="shortcut"><span>${label}</span><kbd>${key}</kbd></div>`).join('')}`, true);
    return;
  }
  openDialog('A little help', `<p class="hint">Type in any ruled row and press Enter. Click a task to edit its title. Use its checkbox to complete it, or its note icon to open the details panel.</p><p class="hint">Drag a list task onto a day to schedule it while keeping its list. Drag a dated task into a list to file it while keeping its day. Use Clear day in task details to unschedule it. Inbox holds tasks with no list or date. A line shows where each item will land. Drag list headings and group tabs to reorder them. Drop a list on a group tab to move it. Drop a task on a group to choose one of its lists.</p>
    ${[['Quick capture here', 'Q'], ['Quick capture anywhere (Mac companion)', '⌃ ⌥ Space'], ['Find a task', '⌘ K'], ['Add to the first day', 'N'], ['Go to today', 'T'], ['Previous / next day', '← / →'], ['Change day view', '1 / 3 / 5 / 7'], ['Undo', '⌘ Z'], ['Redo', '⌘ ⇧ Z'], ['Close dialog / cancel edit', 'Esc']].map(([label, key]) => `<div class="shortcut"><span>${label}</span><kbd>${key}</kbd></div>`).join('')}
    <p class="hint">Use Waiting → New follow-up or choose Waiting on someone in task details. The follow-up day replaces the scheduled day. Drag to another day to reschedule or switch waiting off to bring the task back to Today. Daybook never contacts anyone.</p>
    <p class="hint">“every day”, “every weekday”, “every week”, “every month”, and “every year” at the end of a task create a recurring schedule. Fine-tune it from Recurring tasks.</p>
    <p class="hint">${isCloud ? 'Daybook saves online. Keep this page open until Saving changes to Saved to cloud. Use Backups & data to export a recovery copy.' : 'Daybook runs locally. Keep its server running while you use it. Reopen with Start Daybook.command.'}</p>`, true);
}

function followToday() {
  const today = todayKey();
  if (today === observedToday) return false;
  if (viewStart === observedToday || viewStart === addDays(observedToday, -1)) {
    viewStart = startDay();
  }
  if (habitDay === observedToday) habitDay = today;
  observedToday = today;
  return true;
}

async function refresh() {
  if (pending || habitOrder.active()) return;
  try {
    if (followToday()) render();
    const result = await request(isCloud ? endpoint() + '&since=' + revision : endpoint());
    if (syncPaused) { syncPaused = false; updateStatus(); }
    if (!pending && !habitOrder.active() && result.revision > revision) {
      state = result.state;
      revision = result.revision;
      followToday();
      undoStack.length = 0;
      redoStack.length = 0;
      render();
    }
  } catch (error) {
    if (!syncPaused) toast(error.message);
    syncPaused = true;
    updateStatus();
  }
}

async function navigate(day) {
  viewStart = day;
  render();
  await refresh();
}

function selectHabitDay(day) {
  if (!validDate(day)) return;
  const focusCalendar = document.activeElement?.classList.contains('habit-date');
  habitDay = day;
  render();
  if (focusCalendar) app.querySelector('.habit-date.selected')?.focus({ preventScroll: true });
}

function selectPhoneTab(tab, date = todayKey()) {
  window.history.replaceState(window.history.state, '', '#' + tab);
  toastElement.classList.remove('visible');
  if (tab === 'tasks') navigate(date);
  else if (tab === 'habits') selectHabitDay(date);
  else render();
}

function phoneDate(day) {
  if (!validDate(day)) return;
  if (inHabits()) selectHabitDay(day);
  else if (phoneTab() === 'inbox') selectPhoneTab('tasks', day);
  else navigate(day);
}

installPhoneSwipes(app, offset => {
  if (phoneTab() !== 'inbox') phoneDate(addDays(inHabits() ? habitDay : viewStart, offset));
});
phone.addEventListener('change', () => {
  if (!state) return;
  if (viewStart === observedToday || viewStart === addDays(observedToday, -1)) viewStart = startDay();
  render();
});

window.addEventListener('hashchange', () => {
  if (!state) return;
  if (dialog.open) dialog.close();
  render();
  window.scrollTo(0, 0);
  app.querySelector('.section-switch [aria-current]')?.focus({ preventScroll: true });
});

document.addEventListener('click', async event => {
  const button = event.target.closest('[data-action]');
  if (!button || button.disabled) return;
  const { action, id } = button.dataset;
  switch (action) {
    case 'close': dialog.close(); break;
    case 'phone-tab': selectPhoneTab(button.dataset.tab); break;
    case 'phone-date': phoneDate(button.dataset.date); break;
    case 'phone-menu': openDialog(state.name, phoneMenu(isCloud)); break;
    case 'phone-lists': openDialog('Groups and lists', phoneLists(state), true); break;
    case 'phone-list': {
      const list = state.lists.find(l => l.id === id);
      if (!list) break;
      const rows = tasksInList(state, id).filter(t => state.settings.showCompleted || !t.completed)
        .sort((a, b) => taskOrder(a, 'list:' + id) - taskOrder(b, 'list:' + id));
      openDialog(list.name, `<div class="phone-menu"><button data-action="phone-lists">${icon('left')}All lists</button></div>
        ${rows.map(task => `<button class="search-result" data-action="task" data-id="${task.id}"><strong>${escape(task.title)}</strong>
          <small>${isWaiting(task) ? escape(waitingLabel(task, todayKey())) + ' · ' : ''}${task.completed ? 'Completed' : task.date ? formatDate(task.date) : 'Unscheduled'}</small></button>`).join('') || '<p class="empty">No tasks here.</p>'}`, true);
      break;
    }
    case 'navigate': {
      const offset = Number(button.dataset.offset);
      if (inHabits()) selectHabitDay(addDays(habitDay, offset));
      else navigate(addDays(viewStart, offset));
      break;
    }
    case 'today': {
      if (inHabits()) selectHabitDay(todayKey());
      else navigate(startDay());
      break;
    }
    case 'habit-day': selectHabitDay(button.dataset.date); break;
    case 'habit-new': habitDialog(null, button.dataset.name, button.dataset.periodChoice); break;
    case 'habit-edit': habitDialog(id); break;
    case 'habit-reading': readingDialog(id, button.dataset.date); break;
    case 'habit-toggle':
      if (phone.matches) button.disabled = true;
      try { await checkHabit(button); } finally { button.disabled = false; }
      break;
    case 'habit-manage': openDialog('Manage habits', habitManager(state.habits), true); break;
    case 'habit-archive': {
      const current = state.habits.find(habit => habit.id === id);
      const archive = !current.schedules.at(-1).paused;
      const message = current.completed.includes(todayKey()) ? 'Archived from tomorrow' : 'Habit archived';
      const form = button.form;
      if (form.ariaBusy === 'true') break;
      form.ariaBusy = 'true';
      const saved = await commit(next => {
        const habit = next.habits.find(habit => habit.id === id);
        changeHabitSchedule(habit, todayKey(), habit.schedules.at(-1).days, archive);
      }, archive ? message : 'Habit restored');
      if (!form.isConnected) break;
      form.ariaBusy = 'false';
      if (saved) dialog.close();
      else form.querySelector('.habit-error').textContent = toastElement.textContent;
      break;
    }
    case 'view': await commit(next => { next.settings.days = Number(button.dataset.days); }); await refresh(); break;
    case 'group': activeGroup = id; render(); break;
    case 'toggle':
      if (phone.matches) button.disabled = true;
      try { await toggleTask(id, button.getBoundingClientRect()); } finally { button.disabled = false; }
      break;
    case 'edit-title': editTitle(id, button.closest('[data-task]')); break;
    case 'capture': captureDialog(); break;
    case 'inbox': activeGroup = 'inbox'; render(); break;
    case 'waiting': showWaiting(); break;
    case 'new-follow-up': taskDialog(null); break;
    case 'show-list': activeGroup = state.lists.find(list => list.id === id)?.groupId; render(); app.querySelector(`[data-list="${id}"]`)?.scrollIntoView({ block: 'nearest', inline: 'nearest' }); break;
    case 'show-day': navigate(button.dataset.date); break;
    case 'task': taskDialog(id); break;
    case 'search': searchDialog(); break;
    case 'search-result': {
      const task = state.tasks.find(task => task.id === id);
      if (task.date) viewStart = task.date;
      else activeGroup = state.lists.find(list => list.id === task.listId)?.groupId || 'inbox';
      render(); taskDialog(id); break;
    }
    case 'calendar': {
      openDialog('Go to a date', `<form><label class="field"><span>Date</span><input type="date" name="date" value="${inHabits() ? habitDay : viewStart}" min="2000-01-01" max="2100-12-31" required autofocus></label><div class="actions"><button class="primary">Go to date</button></div></form>`);
      dialog.querySelector('form').onsubmit = event => {
        event.preventDefault();
        const date = new FormData(event.currentTarget).get('date');
        if (phone.matches) phoneDate(date);
        else if (inHabits()) selectHabitDay(date);
        else navigate(date);
        dialog.close();
      }; break;
    }
    case 'add-group': simpleForm('New group', 'Group name', '', name => { const groupId = uid(); return commit(next => { next.groups.push({ id: groupId, name }); activeGroup = groupId; }, 'Group created'); }); break;
    case 'add-list': simpleForm('New list', 'List name', '', name => commit(next => next.lists.push({ id: uid(), name, groupId: activeGroup }), 'List created')); break;
    case 'rename-planner': simpleForm('Your planner', 'Name', state.name, name => commit(next => { next.name = name; })); break;
    case 'manage-list': manageList(id); break;
    case 'manage-group': manageGroup(id); break;
    case 'settings': settingsDialog(); break;
    case 'close-preferences': closePreferences(); break;
    case 'preview-celebration': celebrate(button.getBoundingClientRect()); break;
    case 'rules': rulesDialog(); break;
    case 'add-rule': ruleDialog(); break;
    case 'edit-rule': ruleDialog(id); break;
    case 'pause-rule': {
      if (await commit(next => {
        const rule = next.rules.find(rule => rule.id === id);
        rule.paused = !rule.paused;
        if (rule.paused) next.tasks = next.tasks.filter(task => !(task.ruleId === id && task.occurrenceDate > todayKey() && !task.completed));
        rule.generatedThrough = rule.paused ? todayKey() : addDays(todayKey(), -1);
      }, 'Schedule updated')) rulesDialog(); break;
    }
    case 'theme': commit(next => { next.settings.theme = document.body.classList.contains('dark') ? 'light' : 'dark'; }); break;
    case 'undo': history('undo'); break;
    case 'data': dataDialog(); break;
    case 'export': try { downloadJSON(await request('/api/export'), `daybook-${todayKey()}.json`); } catch (error) { toast(error.message); } break;
    case 'download-backup': try { downloadJSON(await request(`/api/backups/${id}`), `daybook-snapshot-${id}.json`); } catch (error) { toast(error.message); } break;
    case 'account': accountDialog(); break;
    case 'agents':
      if (!isCloud || window.top !== window) break;
      if (preferencesOpen) closePreferences();
      connectedAgents(openDialog('Connected agents', '', true));
      break;
    case 'sign-out': await saveQueue; try { await signOut(); } catch (error) { toast(error.message); } break;
    case 'import': document.querySelector('#import-file').click(); break;
    case 'help': helpDialog(); break;
  }
});

app.addEventListener('submit', async event => {
  const form = event.target.closest('.new-task');
  if (!form) return;
  event.preventDefault();
  const input = form.elements.title;
  const title = input.value.trim();
  if (!title) return;
  input.value = '';
  const location = form.dataset.location;
  const recurring = location === 'inbox' ? null : title.match(/^(.+?) every (day|weekday|week|month|year)$/i);
  const saved = await commit(next => {
    if (recurring) {
      const start = location.startsWith('date:') ? location.slice(5) : todayKey();
      next.rules.push({ id: uid(), title: recurring[1].trim(), notes: '', listId: location.startsWith('list:') ? location.slice(5) : null, start, end: '', frequency: { day: 'daily', weekday: 'weekdays', week: 'weekly', month: 'monthly', year: 'yearly' }[recurring[2].toLowerCase()], interval: 1, weekdays: [parseDate(start).getDay()], paused: false, excludedDates: [], generatedThrough: null });
    } else next.tasks.push(newTask(title, location));
  }, recurring ? 'Recurring schedule created' : undefined);
  if (!saved) {
    const current = app.querySelector(`[data-entry="${location}"]`);
    if (current && !current.value) current.value = title;
  }
});

app.addEventListener('contextmenu', event => {
  const row = event.target.closest('[data-task]');
  if (row) { event.preventDefault(); taskDialog(row.dataset.task); }
});

app.addEventListener('dragstart', event => {
  if (event.target.matches('input, textarea')) return event.preventDefault();
  const task = event.target.closest('[data-task]');
  const group = event.target.closest('[data-group]');
  const list = event.target.closest('[data-list-drag]');
  dragging = task ? { type: 'task', id: task.dataset.task } : group ? { type: 'group', id: group.dataset.group } : list ? { type: 'list', id: list.dataset.listDrag } : null;
  if (!dragging) return;
  event.dataTransfer.effectAllowed = 'move';
  event.dataTransfer.setData('text/plain', dragging.id);
  (task || group || list).classList.add('dragging');
  document.body.classList.add('is-dragging');
});

function clearDropMarkers() {
  app.querySelectorAll('.drag-over, .drop-before, .drop-after, .drop-left, .drop-right').forEach(element => element.classList.remove('drag-over', 'drop-before', 'drop-after', 'drop-left', 'drop-right'));
}

function endDrag() {
  dragging = null;
  clearDropMarkers();
  app.querySelectorAll('.dragging').forEach(element => element.classList.remove('dragging'));
  document.body.classList.remove('is-dragging');
}

function dropTarget(event) {
  const waiting = event.target.closest('[data-waiting-drop]');
  if (waiting) return dragging.type === 'task' ? { type: 'waiting', element: waiting } : null;
  const inbox = event.target.closest('[data-inbox-drop]');
  if (inbox) return dragging.type === 'task' ? { type: 'inbox', element: inbox, location: 'inbox' } : null;
  const group = event.target.closest('[data-group]');
  if (group) {
    const rect = group.getBoundingClientRect();
    return { type: 'group', element: group, id: group.dataset.group, after: event.clientX > rect.left + rect.width / 2 };
  }
  if (dragging.type === 'task') {
    const zone = event.target.closest('.task-zone');
    if (!zone) return null;
    const row = event.target.closest('[data-task]');
    const rect = row?.getBoundingClientRect();
    return { type: 'task', element: zone, location: zone.dataset.location, row, id: row?.dataset.task, after: rect ? event.clientY > rect.top + rect.height / 2 : false };
  }
  if (dragging.type === 'list') {
    const column = event.target.closest('[data-list]');
    if (column) {
      const rect = column.getBoundingClientRect();
      return { type: 'list', element: column, id: column.dataset.list, after: event.clientX > rect.left + rect.width / 2 };
    }
    const shelf = event.target.closest('.shelf');
    if (shelf && activeGroup !== ':waiting' && activeGroup !== 'inbox') return { type: 'list-end', element: shelf };
  }
  return null;
}

function taskGroupDestination(taskId, groupId) {
  const group = state.groups.find(item => item.id === groupId);
  const lists = state.lists.filter(list => list.groupId === groupId);
  openDialog(`Move to ${group.name}`, `<p class="hint">Choose a list for this task. Its scheduled day stays the same.</p><div class="destination-lists">${lists.map(list => `<button class="destination-list" data-destination="${list.id}"><span>${escape(list.name)}</span><small>${state.tasks.filter(task => task.listId === list.id && !task.completed && !task.skipped).length} open tasks</small></button>`).join('')}</div><button class="secondary" id="create-destination">＋ New list</button>`, true);
  dialog.querySelectorAll('[data-destination]').forEach(button => {
    button.onclick = async () => {
      if (await commit(next => moveTask(next, taskId, `list:${button.dataset.destination}`), 'Task moved')) {
        activeGroup = groupId;
        render();
        dialog.close();
      }
    };
  });
  dialog.querySelector('#create-destination').onclick = () => simpleForm('New list', 'List name', '', async name => {
    const listId = uid();
    const saved = await commit(next => { next.lists.push({ id: listId, groupId, name }); moveTask(next, taskId, `list:${listId}`); }, 'Task moved to new list');
    if (saved) { activeGroup = groupId; render(); }
    return saved;
  });
}

function handleDragOver(event) {
  if (!dragging) return;
  clearDropMarkers();
  const scroller = event.target.closest('.shelf, .groups-bar');
  if (scroller) {
    const bounds = scroller.getBoundingClientRect();
    if (event.clientX < bounds.left + 45) scroller.scrollBy(-24, 0);
    if (event.clientX > bounds.right - 45) scroller.scrollBy(24, 0);
  }
  const target = dropTarget(event);
  if (!target) return;
  event.preventDefault();
  event.dataTransfer.dropEffect = 'move';
  if (target.id === dragging.id) return;
  if (target.type === 'task') {
    target.element.classList.add('drag-over');
    target.row?.classList.add(target.after ? 'drop-after' : 'drop-before');
  } else if (target.type === 'list' || (target.type === 'group' && dragging.type === 'group')) {
    target.element.classList.add(target.after ? 'drop-right' : 'drop-left');
  } else target.element.classList.add('drag-over');
}
// Accept quick drops as soon as the pointer enters a new target.
app.addEventListener('dragenter', handleDragOver);
app.addEventListener('dragover', handleDragOver);

app.addEventListener('drop', async event => {
  if (!dragging) return;
  event.preventDefault();
  const { type, id } = dragging;
  const target = dropTarget(event);
  endDrag();
  if (!target || target.id === id) return;
  if (type === 'task') {
    if (target.type === 'group') taskGroupDestination(id, target.id);
    else if (target.type === 'waiting') taskDialog(id, { startWaiting: true });
    else {
      const cleared = target.location === 'inbox' && state.tasks.some(task => task.id === id && isWaiting(task));
      await commit(next => moveTask(next, id, target.location, target.id, target.after), cleared ? 'Moved to Inbox · follow-up removed' : undefined);
    }
  } else if (type === 'group') {
    await commit(next => reorderItem(next.groups, id, target.id, target.after));
  } else if (target.type === 'group') {
    if (await commit(next => moveList(next, id, target.id), 'List moved')) { activeGroup = target.id; render(); }
  } else {
    await commit(next => moveList(next, id, activeGroup, target.id, target.after));
  }
});
app.addEventListener('dragend', endDrag);

document.querySelector('#import-file').onchange = async event => {
  const file = event.target.files[0];
  event.target.value = '';
  if (!file) return;
  try {
    if (file.size > 25 * 1024 * 1024) throw new Error('Choose a backup smaller than 25 MB.');
    const backup = JSON.parse(await file.text());
    if (backup.format !== 'daybook') throw new Error('Choose a Daybook JSON backup.');
    validateState(backup.state);
    const habitNotice = backup.state.habits ? `This replaces your habits with ${backup.state.habits.length} from the backup.` : 'This older backup leaves your current habits unchanged.';
    confirmDelete('Restore this backup?', `Replace this planner with ${backup.state.tasks.filter(task => !task.skipped).length} tasks, ${backup.state.lists.length} lists, and ${backup.state.rules.length} recurring schedules from ${file.name}? ${habitNotice} A backup of your current data will be kept.`, () => commit(next => Object.assign(next, backup.state), 'Backup restored', { importing: true }));
  } catch (error) { toast(error.message); }
};

document.addEventListener('keydown', event => {
  if (!state || habitOrder.active() || event.defaultPrevented) return;
  if (event.code === 'Space' && event.ctrlKey && event.altKey) { event.preventDefault(); captureDialog(); return; }
  if (event.key === 'Escape' && preferencesOpen && !dialog.open) { event.preventDefault(); closePreferences(); return; }
  const editing = event.target.matches('input, textarea, select, [contenteditable]');
  if (!inHabits() && (event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'k') { event.preventDefault(); searchDialog(); return; }
  if (editing || dialog.open || preferences.contains(event.target)) return;
  if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 'z') { event.preventDefault(); history(event.shiftKey ? 'redo' : 'undo'); return; }
  if (event.metaKey || event.ctrlKey || event.altKey) return;
  if (inHabits()) {
    if (event.key.toLowerCase() === 'n') { event.preventDefault(); habitDialog(); }
    if (event.key.toLowerCase() === 't') selectHabitDay(todayKey());
    if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') selectHabitDay(addDays(habitDay, event.key === 'ArrowLeft' ? -1 : 1));
    return;
  }
  if (event.key.toLowerCase() === 'q') { event.preventDefault(); captureDialog(); return; }
  if (event.key.toLowerCase() === 't') navigate(startDay());
  if (event.key.toLowerCase() === 'n') { event.preventDefault(); app.querySelector('.new-task input')?.focus(); }
  if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') navigate(addDays(viewStart, event.key === 'ArrowLeft' ? -1 : 1));
  if (['1', '3', '5', '7'].includes(event.key)) commit(next => { next.settings.days = Number(event.key); });
});

dialog.addEventListener('click', event => { if (event.target === dialog) { const rect = dialog.getBoundingClientRect(); if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close(); } });
function refreshVisiblePlanner() {
  if (!state || document.hidden) return;
  if (dialog.open ? updateHabitHistory || dialog.querySelector('.habit-manager, .waiting-list') : !document.activeElement.matches('input,textarea,select')) refresh();
}
window.addEventListener('focus', refreshVisiblePlanner);
window.addEventListener('online', refreshVisiblePlanner);
dialog.addEventListener('close', () => {
  habitOrder.cancel();
  if (!dialog.open) updateHabitHistory = null;
  if (state) refresh();
});
window.addEventListener('beforeunload', event => { if (pending) { event.preventDefault(); event.returnValue = ''; } });
document.addEventListener('visibilitychange', refreshVisiblePlanner);
matchMedia('(prefers-reduced-motion: reduce)').addEventListener('change', () => {
  if (state) syncPreferences(preferences, state.settings);
  if (matchMedia('(prefers-reduced-motion: reduce)').matches) document.querySelectorAll('.confetti-layer').forEach(layer => layer.remove());
});
matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => { if (state?.settings.theme === 'system') render(); });
setInterval(refreshVisiblePlanner, 5000);

try {
  await initializeStorage();
  const result = await (isCloud ? withDeadline(request('/api/state')) : request('/api/state'));
  state = result.state;
  revision = result.revision;
  viewStart = startDay();
  observedToday = habitDay = todayKey();
  render();
  if (new URL(location.href).searchParams.get('capture') === '1') { window.history.replaceState({}, '', location.pathname); captureDialog(); }
} catch (error) {
  app.innerHTML = `<div class="loading"><div><h2>Daybook couldn’t open</h2><p role="alert">${escape(isCloud ? cloudStartupError(error) : error.message)}</p><p class="hint">${isCloud ? 'Signing in again resets only this browser’s login. Your saved tasks and capture drafts are kept.' : 'Start Daybook.command launches the local server. Reload this page once it’s running.'}</p><button class="primary" id="retry">Try again</button>${isCloud ? '<button class="secondary" id="restart-sign-in">Sign in again</button>' : ''}</div></div>`;
  document.querySelector('#retry').onclick = () => location.reload();
  if (isCloud) document.querySelector('#restart-sign-in').onclick = restartSignIn;
}
