import { addDays, hasFollowUp, isWaiting, maxPersonLength, parseDate, validDate, waitingTasks } from './model.js';
import { escape, formatDate, icon } from './ui.js';

export function followUpDay(day, today) {
  if (day === today) return 'Today';
  if (day === addDays(today, 1)) return 'Tomorrow';
  return formatDate(day, { weekday: 'short', day: 'numeric', month: 'short',
    ...(day.slice(0, 4) !== today.slice(0, 4) ? { year: 'numeric' } : {}) });
}

export function waitingLabel(task, today) {
  if (!isWaiting(task)) return '';
  return task.date <= today ? `Follow up with ${task.waitingOn}` : `Waiting on ${task.waitingOn}`;
}

export function waitingBadge(task, today) {
  const label = waitingLabel(task, today);
  if (!label) return '';
  const description = escape(`${label} · ${formatDate(task.date)}`);
  return `<button class="waiting-badge${task.date <= today ? ' due' : ''}" data-action="task" data-id="${task.id}"
    aria-label="${description}" title="${description}">${icon('waiting')}<span>${escape(task.waitingOn)}</span></button>`;
}

// Derived view only. There is no second copy of a task and no synthetic list
// in user data. Both the shelf and the phone sheet use this same projection.
export function waitingList(state, today, rows = waitingTasks(state)) {
  const lists = new Map(state.lists.map(list => [list.id, list.name]));
  const section = (label, tasks) => !tasks.length ? '' : `<section class="waiting-section">
    <h3>${label} <span>${tasks.length}</span></h3>
    ${tasks.map(task => {
      const person = escape(task.waitingOn);
      const title = escape(task.title);
      const list = escape(lists.get(task.listId));
      const date = followUpDay(task.date, today);
      return `<div class="waiting-item" data-task="${task.id}" draggable="true">
        <button class="waiting-check" data-action="toggle" data-id="${task.id}" role="checkbox" aria-checked="false"
          aria-label="Complete ${title}">${icon('check')}</button>
        <button class="waiting-open" data-action="task" data-id="${task.id}" aria-label="${title} · ${person} · ${date}${list ? ' · ' + list : ''}">
          <span class="waiting-copy"><strong>${title}</strong><small>${person}${list ? ' · ' + list : ''}</small></span>
          <time datetime="${task.date}" class="${task.date <= today ? 'due' : ''}">${date}</time>${icon('right')}
        </button>
      </div>`;
    }).join('')}
  </section>`;
  return `<div class="waiting-list">
    <div class="waiting-head"><h2>Waiting</h2><button class="secondary" data-action="new-follow-up">${icon('plus')}New follow-up</button></div>
    <div class="waiting-status" role="status"></div>
    ${rows.length ? section('Follow up now', rows.filter(t => t.date <= today)) + section('Upcoming', rows.filter(t => t.date > today))
      : '<p class="waiting-empty">Waiting for a reply? Add a follow-up or choose “Waiting on someone” in task details.</p>'}
  </div>`;
}

export function waitingOption() {
  return `<button type="button" class="capture-wait" aria-haspopup="dialog">${icon('waiting')}Waiting on someone${icon('right')}</button>`;
}

export function waitingFields(task, creating) {
  return `<div class="wait-editor">
    ${creating ? '' : `<label class="wait-switch">${icon('waiting')}<span>Waiting on someone</span>
      <input class="switch" type="checkbox" name="waiting" aria-controls="wait-person"></label>`}
    <label class="field" id="wait-person"><span>Waiting on</span>
      <input name="waitingOn" value="${escape(task.waitingOn)}" placeholder="Person or team" maxlength="${maxPersonLength}"
        autocomplete="off" aria-describedby="wait-hint">
    </label>
  </div>`;
}

export function waitingShortcuts(today) {
  const monday = addDays(today, (8 - parseDate(today).getDay()) % 7 || 7);
  const days = [[today, 'Today'], [addDays(today, 1), 'Tomorrow'], [addDays(today, 3), 'In 3 days'], [monday, 'Next Monday']];
  return `<div class="wait-days" role="group" aria-label="Follow-up shortcuts">
    ${days.filter(([date], i) => validDate(date) && days.findIndex(([d]) => d === date) === i)
      .map(([date, label]) => `<button type="button" data-follow-up="${date}">${label}</button>`).join('')}
  </div>`;
}

export function setupWaiting(form, task, today, { creating, startWaiting }) {
  const { waiting, waitingOn, date } = form.elements;
  const previouslyWaiting = hasFollowUp(task);
  const hint = form.querySelector('#wait-hint');
  const linked = form.querySelector('.linked-explanation');
  const shortcuts = form.querySelector('.wait-days');
  const dateLabel = form.querySelector('#task-date-field span');
  const submit = form.querySelector('[type=submit]');
  let regularDate = previouslyWaiting ? today : (task.date || '');
  let checkDate = previouslyWaiting || task.date > today ? task.date : addDays(today, 1);
  if (!validDate(checkDate)) checkDate = today;
  const enabled = () => creating || waiting.checked;
  const checkName = () => waitingOn.setCustomValidity(enabled() && waitingOn.value && !waitingOn.value.trim() ? 'Enter a person or team.' : '');
  const updateSummary = () => {
    for (const button of shortcuts.children) button.setAttribute('aria-pressed', String(button.dataset.followUp === date.value));
    const when = !validDate(date.value) ? 'on the selected date' : date.value === today ? 'today'
      : date.value === addDays(today, 1) ? 'tomorrow' : 'on ' + followUpDay(date.value, today);
    hint.textContent = (task.completed && previouslyWaiting ? 'Reopening this task restores the follow-up.'
      : `${task.completed ? 'This reopens the task. ' : ''}Follow up ${when}. Daybook won’t contact anyone.`)
      + (task.ruleId ? ' Only this occurrence becomes a separate task. Future repeats stay scheduled.' : '');
  };
  const update = () => {
    const on = enabled();
    form.classList.toggle('is-waiting', on);
    waitingOn.disabled = !on;
    waitingOn.required = date.required = on;
    checkName();
    form.querySelector('#wait-person').hidden = shortcuts.hidden = hint.hidden = !on;
    if (linked) linked.hidden = on;
    const scheduling = form.querySelector('.task-scheduling');
    if (scheduling) scheduling.hidden = on;
    dateLabel.textContent = on ? 'Follow up on' : 'Scheduled day · optional';
    form.elements.title.placeholder = on ? 'What are you waiting for?' : 'Task title';
    date.min = on ? (previouslyWaiting && task.date < today ? task.date : today) : '2000-01-01';
    date.value = on ? checkDate : regularDate;
    submit.textContent = !on ? 'Save task' : creating ? 'Add follow-up' : previouslyWaiting ? 'Save follow-up'
      : task.completed ? 'Reopen in Waiting' : 'Move to Waiting';
    updateSummary();
  };
  if (waiting) {
    waiting.checked = previouslyWaiting || startWaiting;
    waiting.onchange = () => {
      if (enabled()) {
        regularDate = date.value;
        if (!previouslyWaiting && date.value > today) checkDate = date.value;
      } else {
        checkDate = date.value;
      }
      update();
      if (enabled()) waitingOn.focus();
    };
  }
  waitingOn.oninput = checkName;
  date.oninput = updateSummary;
  shortcuts.onclick = event => {
    const day = event.target.closest('button')?.dataset.followUp;
    if (day) { date.value = day; updateSummary(); }
  };
  update();
  return enabled;
}
