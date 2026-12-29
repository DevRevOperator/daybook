import { addDays, parseDate, validDate, habitDue, habitPeriod, habitPeriods, habitStreak, isInboxTask, isWaiting, taskOrder } from './model.js';
import { waitingLabel } from './waiting.js';
import { escape, formatDate, icon, weekdayNames } from './ui.js';
import { readingButton } from './habit-measurements.js';

export const phoneQuery = '(max-width: 700px), (pointer: coarse) and (max-width: 960px) and (max-height: 540px)';

const tabs = [['tasks', 'Today', 'calendar'], ['inbox', 'Inbox', 'inbox'], ['habits', 'Habits', 'habits']];
const button = (action, name, label) => `<button data-action="${action}">${icon(name)}${label}</button>`;

export function phoneMenu(cloud = false) {
  return `<div class="phone-menu">
    ${button('search', 'search', 'Find a task')}
    ${button('waiting', 'waiting', 'Waiting')}
    ${button('phone-lists', 'tasks', 'Groups and lists')}
    ${button('rules', 'repeat', 'Recurring tasks')}
    ${button('habit-manage', 'habits', 'Manage habits')}
    ${button('calendar', 'calendar', 'Go to a date')}
    ${button('settings', 'settings', 'Preferences')}
    ${cloud ? button('agents', 'agents', 'Connected agents') : ''}
    ${button('data', 'download', 'Backups and data')}
  </div>`;
}

export function phoneLists(state) {
  return state.groups.map(group => `<section class="phone-menu">
    <h3>${escape(group.name)}</h3>
    ${state.lists.filter(list => list.groupId === group.id).map(list =>
      `<button data-action="phone-list" data-id="${list.id}">${icon('tasks')}${escape(list.name)}</button>`
    ).join('') || '<p class="hint">No lists in this group.</p>'}
  </section>`).join('');
}

export function phoneWeek(selected, today) {
  const monday = addDays(selected, -((parseDate(selected).getDay() + 6) % 7));
  return `<div class="phone-week" role="group" aria-label="Week of ${formatDate(monday)}">
    ${Array.from({ length: 7 }, (_, i) => {
      const date = addDays(monday, i);
      const value = parseDate(date);
      return `<button data-action="phone-date" data-date="${date}" aria-pressed="${date === selected}"
        ${date === today ? 'aria-current="date"' : ''} ${validDate(date) ? '' : 'disabled'}
        aria-label="${formatDate(date, { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric' })}">
        ${weekdayNames[value.getDay()][0]}<strong>${value.getDate()}</strong></button>`;
    }).join('')}
  </div>`;
}

function progress(count, total, label) {
  return total ? `<div class="phone-progress" role="status"><progress aria-label="Daily progress" max="${total}" value="${count}"></progress>${label}</div>` : '';
}

function phoneRow(item, date, today, habit, listName) {
  const label = escape(habit ? item.name : item.title);
  const checked = habit ? item.completed.includes(date) : item.completed;
  const streak = habit && date === today && habitStreak(item, today);
  const description = streak ? `${streak} day streak` : '';
  const context = habit ? '' : [waitingLabel(item, today), listName].filter(Boolean).join(' · ');
  return `<div class="phone-row${habit ? '' : ' phone-task'}">
    <button class="phone-check" role="checkbox" data-action="${habit ? 'habit-toggle' : 'toggle'}"
      data-id="${item.id}" data-date="${date}" aria-checked="${checked}" aria-label="${label}" ${habit && date > today ? 'disabled' : ''}>
      <span class="phone-circle">${icon('check')}</span>
      <span class="phone-title"><span class="${item.color ? 'color-' + item.color : ''}">${label}</span>
      ${context ? `<small>${escape(context)}</small>` : ''}</span>
    </button>
    ${habit ? readingButton(item, date, today) : ''}
    <button class="phone-detail" data-action="${habit ? 'habit-edit' : 'task'}" data-id="${item.id}"
      aria-label="Details for ${label}${streak ? ', ' + description : ''}${!habit && isWaiting(item) ? ', ' + escape(context) : ''}">
      ${streak ? `<span>${icon('streak')}${streak}</span>` : ''}
      ${item.ruleId ? icon('repeat') : ''}${item.notes ? icon('note') : ''}${icon('right')}
    </button>
  </div>`;
}

export function phonePage(state, tab, day, today) {
  const inbox = tab === 'inbox';
  const habits = tab === 'habits';
  const inboxTasks = state.tasks.filter(isInboxTask);
  const badge = inboxTasks.filter(t => !t.completed).length;
  const dateTitle = day === today ? 'Today' : day === addDays(today, -1) ? 'Yesterday'
    : day === addDays(today, 1) ? 'Tomorrow' : weekdayNames[parseDate(day).getDay()];
  const title = habits ? 'Habits' : inbox ? 'Inbox' : dateTitle;
  const date = inbox ? today : day;
  let body, meter;
  if (habits) {
    const due = (state.habits ?? []).filter(h => habitDue(h, date));
    const count = due.filter(h => h.completed.includes(date)).length;
    meter = progress(count, due.length, date > today ? `${due.length} scheduled` : `${count} of ${due.length} done`);
    body = Object.entries(habitPeriods).map(([key, name]) => {
      const items = due.filter(h => habitPeriod(h) === key);
      return items.length ? `<section class="phone-group"><h2>${icon(key)}${name}</h2>
        ${items.map(h => phoneRow(h, date, today, true)).join('')}</section>` : '';
    }).join('') || `<p class="phone-empty">${icon('habits')}${state.habits?.length ? 'No habits scheduled for this day.' : 'Add your first habit to start tracking.'}</p>`;
    if (state.habits?.length) body += `<button class="phone-manage" data-action="habit-manage">Manage habits ${icon('right')}</button>`;
  } else {
    const tasks = inbox ? inboxTasks : state.tasks.filter(t => t.date === date && !t.skipped);
    const count = tasks.filter(t => t.completed).length;
    const location = inbox ? 'inbox' : 'date:' + date;
    const lists = new Map(state.lists.map(list => [list.id, list.name]));
    meter = progress(count, tasks.length, `${tasks.length - count} remaining`);
    body = tasks.filter(t => state.settings.showCompleted || !t.completed)
      .sort((a, b) => taskOrder(a, location) - taskOrder(b, location))
      .map(t => phoneRow(t, date, today, false, lists.get(t.listId))).join('') ||
      `<p class="phone-empty">${icon(inbox ? 'inbox' : 'calendar')}${count ? 'All tasks complete.' : inbox ? 'Your inbox is empty.' : 'No tasks for this day.'}</p>`;
  }
  return `<main class="phone" data-page="${tab}-${date}">
    <header>
      <div class="phone-meta">
        <button data-action="phone-menu" aria-label="Daybook menu" aria-haspopup="dialog"><strong>${escape(state.name)}</strong>${icon('expand')}</button>
        <button data-action="${date === today ? 'calendar' : 'today'}">${date === today ? 'Today · ' : ''}${formatDate(date, { month: 'long', day: 'numeric' })}${date !== today ? icon('undo') + 'Today' : ''}</button>
      </div>
      <div class="phone-heading"><h1>${title}</h1>
        ${habits ? `<button data-action="habit-new" data-period-choice="morning"><span>${icon('plus')}New habit</span></button>`
          : `<button data-action="waiting" aria-haspopup="dialog"><span>${icon('waiting')}Waiting ${state.tasks.filter(isWaiting).length}</span></button>`}
      </div>
      ${inbox ? '' : phoneWeek(date, today)}${meter}
      <div class="save-status" role="status"></div>
    </header>
    <div class="phone-scroll">${body}</div>
    <button class="phone-capture" data-action="capture">${icon('plus')}Add a task…${icon('enter')}</button>
    <nav aria-label="Daybook views">${tabs.map(([key, label, symbol]) => `<button data-action="phone-tab" data-tab="${key}" ${key === tab ? 'aria-current="page"' : ''}>
      ${icon(symbol)}<span>${label}${key === 'inbox' && badge ? `<small>${badge}</small>` : ''}</span></button>`).join('')}
    </nav>
  </main>`;
}

// Horizontal gestures never start on the iOS back/forward edges or on a drawer.
export function installPhoneSwipes(root, move) {
  let start;
  root.addEventListener('touchstart', event => {
    start = null;
    if (event.touches.length !== 1 || !event.target.closest('.phone-week, .phone-scroll')) return;
    const { clientX: x, clientY: y } = event.touches[0];
    if (x > 24 && x < root.clientWidth - 24) start = { x, y, week: !!event.target.closest('.phone-week') };
  }, { passive: true });
  root.addEventListener('touchcancel', () => { start = null; });
  root.addEventListener('touchend', event => {
    if (!start) return;
    const { x, y, week } = start;
    start = null;
    const dx = event.changedTouches[0].clientX - x;
    const dy = event.changedTouches[0].clientY - y;
    if (Math.abs(dx) > 48 && Math.abs(dx) > 1.6 * Math.abs(dy)) move((dx < 0 ? 1 : -1) * (week ? 7 : 1));
  }, { passive: true });
}
