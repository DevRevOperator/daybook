import { dateKey, parseDate, addDays, validDate, habitDue, habitSchedule, habitStreak, habitPeriod, habitPeriods } from './model.js';
import { escape, formatDate, icon, iconButton, weekdayNames } from './ui.js';
import { habitNotes } from './habit-notes.js';
import { averages, measurementFields, monthReadings, readingButton } from './habit-measurements.js';

const week = [1, 2, 3, 4, 5, 6, 0];

function frequency(days) {
  if (days.length === 7) return 'Every day';
  if (days.length === 5 && !days.includes(0) && !days.includes(6)) return 'Weekdays';
  if (days.length === 2 && days.includes(0) && days.includes(6)) return 'Weekends';
  return week.filter(n => days.includes(n)).map(n => weekdayNames[n].slice(0, 3)).join(', ');
}

export function shiftMonth(day, offset) {
  const date = parseDate(day);
  const number = date.getDate();
  date.setMonth(date.getMonth() + offset, 1);
  const end = new Date(date.getFullYear(), date.getMonth() + 1, 0).getDate();
  date.setDate(Math.min(number, end));
  return dateKey(date);
}

function monthGrid(habits, selected, today, detail = false) {
  const first = selected.slice(0, 8) + '01';
  const start = (parseDate(first).getDay() + 6) % 7;
  const next = shiftMonth(first, 1);
  const month = formatDate(first, { month: 'long', year: 'numeric' });
  const records = habits.map(habit => ({ habit, completed: new Set(habit.completed) }));
  let total = 0;
  let completed = 0;
  const cells = [];
  for (let date = first; date < next; date = addDays(date, 1)) {
    const due = records.filter(record => habitDue(record.habit, date));
    const count = due.filter(record => record.completed.has(date)).length;
    const pastOrToday = date <= today;
    const tracked = due.length > 0 && pastOrToday;
    if (tracked) {
      total += due.length;
      completed += count;
    }
    const status = !due.length ? 'Rest day' : pastOrToday ? `${count} of ${due.length} done` : `${due.length} scheduled`;
    const label = `${formatDate(date)} · ${status}`;
    const ring = tracked ? `<svg viewBox="0 0 36 36" aria-hidden="true"><circle cx="18" cy="18" r="15.5"/>${count ? `<circle cx="18" cy="18" r="15.5" pathLength="100" stroke-dasharray="${100 * count / due.length} 100"/>` : ''}</svg>` : '';
    const action = detail
      ? `data-action="habit-history" data-id="${habits[0].id}" ${tracked ? `aria-pressed="${Boolean(count)}"` : 'disabled'}`
      : `data-action="habit-day" aria-pressed="${date === selected}"`;
    cells.push(`<button type="button" class="habit-date ${tracked && count === due.length ? 'filled' : ''} ${!detail && date === selected ? 'selected' : ''}"
      ${action} data-date="${date}" title="${label}" aria-label="${label}" ${date === today ? 'aria-current="date"' : ''}>
      <span>${ring}${Number(date.slice(-2))}</span></button>`);
  }
  const arrow = offset => {
    const date = shiftMonth(selected, offset);
    return iconButton(offset < 0 ? 'left' : 'right', offset < 0 ? 'Previous month' : 'Next month', detail ? 'habit-history-month' : 'habit-day',
      `type="button" data-date="${date}" ${validDate(date) ? '' : 'disabled'}`);
  };
  return `<div class="habit-month">
    <div class="habit-month-title"><strong>${month}</strong>${arrow(-1)}${arrow(1)}</div>
    <div class="habit-dates" style="--start:${start + 1}">
      ${week.map(day => `<span aria-hidden="true">${weekdayNames[day].slice(0, 1)}</span>`).join('')}
      ${cells.join('')}
    </div>
    ${total ? `<div class="habit-month-summary"><span>${completed} of ${total} check-ins</span><strong>${Math.round(completed * 100 / total)}%</strong></div>` : ''}
  </div>`;
}

function habitRow(habit, date, today) {
  const schedule = date ? habitSchedule(habit, date) : habit.schedules.at(-1);
  const streak = date && date === today ? habitStreak(habit, today) : 0;
  return `<li class="habit-row" data-habit="${habit.id}">
    <button class="habit-handle" aria-label="Move ${escape(habit.name)}" title="Drag to reorder or click to move" aria-expanded="false">${icon('grip')}</button>
    ${date ? `<button class="habit-toggle" data-action="habit-toggle" data-id="${habit.id}" data-date="${date}" role="checkbox" aria-checked="${habit.completed.includes(date)}"
      aria-label="${escape(habit.name)}" ${date > today ? 'disabled' : ''}><span>${icon('check')}</span></button>` : ''}
    <button class="habit-details" data-action="habit-edit" data-id="${habit.id}" aria-label="Details for ${escape(habit.name)}">
      <span class="habit-name">${escape(habit.name)}<small>${frequency(schedule.days)}</small></span>
      ${streak ? `<span class="habit-streak" title="${streak} consecutive scheduled days">${icon('streak')}${streak}</span>` : ''}
      ${icon('right')}
    </button>
    ${readingButton(habit, date, today)}
  </li>`;
}

function habitSections(habits, date, today) {
  return Object.entries(habitPeriods).map(([period, label]) => {
    const items = habits.filter(habit => habitPeriod(habit) === period);
    if (date && !items.length) return '';
    const count = date && date <= today ? `<span>${items.filter(habit => habit.completed.includes(date)).length} / ${items.length}</span>` : '';
    return `<section class="habit-section" data-period="${period}" aria-label="${label}">
      <div class="habit-section-head">
        <h2>${icon(period)}${label}</h2>${count}
        ${iconButton('plus', `Add habit to ${label}`, 'habit-new', `data-period-choice="${period}"`)}
      </div>
      ${items.length ? `<ul class="habit-list">${items.map(habit => habitRow(habit, date, today)).join('')}</ul>`
        : `<button class="habit-empty-period" data-action="habit-new" data-period-choice="${period}">Drop here or add a habit</button>`}
    </section>`;
  }).join('');
}

function firstHabit() {
  return `<div class="habit-intro">
    <svg viewBox="0 0 110 80" width="110" height="80" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
      <ellipse cx="55" cy="71" rx="47" ry="5" fill="currentColor" stroke="none" opacity=".09"/>
      <path d="M27 23h54a5 5 0 0 1 5 5v36a5 5 0 0 1-5 5H27a5 5 0 0 1-5-5V28a5 5 0 0 1 5-5Z" fill="var(--paper)"/>
      <path d="M34 18v10m14-10v10m13-10v10m13-10v10M22 35h64"/>
      <path d="m32 47 3 3 6-7m6 4 3 3 6-7m6 4 3 3 6-7"/>
      <path d="M34 59h2m13 0h2m13 0h2" stroke-width="4" opacity=".25"/>
      <path d="M14 14v8m-4-4h8M92 5v12m-6-6h12m0 27v6m-3-3h6"/>
    </svg>
    <h2>Start with one habit</h2>
    <p>Choose a routine and the days you want to keep it.</p>
    <div>${['Read 10 pages', 'Take a walk', 'Meditate'].map(name => `<button class="secondary" data-action="habit-new" data-name="${name}">${name}</button>`).join('')}</div>
  </div>`;
}

export function habitPage(habits, date, today) {
  const due = habits.filter(habit => habitDue(habit, date));
  const count = due.filter(habit => habit.completed.includes(date)).length;
  const title = date === today ? 'Today' : date === addDays(today, -1) ? 'Yesterday' : date === addDays(today, 1) ? 'Tomorrow' : weekdayNames[parseDate(date).getDay()];
  const label = formatDate(date, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
  return `<main class="habits-page">
    <section aria-label="Daily habits">
      <div class="habit-page-head">
        <div><div class="date-label">${label}</div><h1>${title}</h1></div>
        <button class="primary new-habit" data-action="habit-new">${icon('plus')}New habit</button>
      </div>
      ${due.length ? `
        <div class="habit-progress" role="status">
          <span>${date > today ? 'Check in on the day' : `${count} of ${due.length} complete`}</span>
          <progress max="${due.length}" value="${count}" aria-label="Daily progress"></progress>
        </div>
        ${habitSections(due, date, today)}`
        : !habits.length ? firstHabit() : '<p class="habit-rest">No habits scheduled for this day.</p>'}
      ${habits.length ? `<button class="text-button manage-habits" data-action="habit-manage">Manage habits ${icon('right')}</button>` : ''}
    </section>
    <aside aria-label="Monthly progress">
      ${monthGrid(habits, date, today)}
      <p class="habit-caption">${habits.length ? 'Each ring shows how many habits you completed. Select a day to see its checklist.' : 'Your check-ins will appear here. You can select a past day to fill it in.'}</p>
    </aside>
  </main>`;
}

export function habitManager(habits) {
  const active = habits.filter(habit => !habit.schedules.at(-1).paused);
  const archived = habits.filter(habit => habit.schedules.at(-1).paused);
  return `<div class="habit-manager">
    <p class="hint">Drag habits to set the order for every day, or click a grip to move a habit.</p>
    <div class="habit-move-status" role="status"></div>
    ${habitSections(active)}
    ${archived.length ? `<div class="section-label">Archived</div>${archived.map(habit => `
      <button class="habit-details habit-manage-row" data-action="habit-edit" data-id="${habit.id}">
        <span class="habit-name">${escape(habit.name)}<small>${habitPeriods[habitPeriod(habit)]} · ${frequency(habit.schedules.at(-1).days)}</small></span>${icon('right')}
      </button>`).join('')}` : ''}
    <div class="actions"><button class="primary" data-action="habit-new">New habit</button></div>
  </div>`;
}

export function habitHistory(habit, month, today) {
  const streak = habitStreak(habit, today);
  return `<div class="habit-totals"><span>${streak}-day streak</span><span>${habit.completed.length} total ${habit.completed.length === 1 ? 'check-in' : 'check-ins'}</span></div>
    ${averages(habit.measurement, today)}
    ${monthGrid([habit], month, today, true)}
    ${monthReadings(habit.measurement, month)}
    <p class="hint">Select a scheduled day to update its check-in. Rest days don’t break your streak.</p>`;
}

export function scheduleHint(habit, today) {
  if (habit.schedules[0].from > today) return `Starts on ${formatDate(habit.schedules[0].from)}.`;
  const when = habit.completed.includes(today) ? 'tomorrow' : 'today';
  return `Schedule changes apply ${when}. Earlier check-ins stay in your history.`;
}

export function habitForm(habit, name, date, today, period = 'other') {
  const schedule = habit?.schedules.at(-1);
  const days = schedule?.days || week;
  const paused = schedule?.paused;
  const selected = habit ? habitPeriod(habit) : period;
  return `<form id="habit-form">
    <label class="field"><span>Habit name</span><input name="title" required maxlength="120" autocomplete="off" placeholder="e.g. Read 10 pages" value="${escape(habit?.name || name)}" ${habit ? '' : 'autofocus'}></label>
    <label class="field"><span>Time of day</span><select name="period">${Object.entries(habitPeriods).map(([key, label]) => `<option value="${key}" ${key === selected ? 'selected' : ''}>${label}</option>`).join('')}</select></label>
    <fieldset class="habit-repeat"><legend class="field-label">Repeat on</legend>
      <div class="habit-presets">${['Every day', 'Weekdays', 'Weekends'].map(label => `<button type="button" class="text-button" data-preset="${label}">${label}</button>`).join('')}</div>
      <div class="habit-week">${week.map(n => `<label><input type="checkbox" name="weekday" value="${n}" aria-label="${weekdayNames[n]}" ${days.includes(n) ? 'checked' : ''}><span>${weekdayNames[n].slice(0, 2)}</span></label>`).join('')}</div>
    </fieldset>
    ${habit ? `<p class="hint" id="habit-effective">${scheduleHint(habit, today)}</p>`
      : `<label class="field"><span>Start date</span><input name="start" type="date" required min="2000-01-01" max="2100-12-31" value="${date}"></label>`}
    ${measurementFields(habit)}
    ${habitNotes(habit, date, today)}
    <div role="alert" class="habit-error"></div>
    <div class="actions">
      ${habit ? `<button class="text-button habit-archive" type="button" data-action="habit-archive" data-id="${habit.id}">${paused ? 'Restore' : 'Archive'}</button>` : '<button type="button" class="secondary" data-action="close">Cancel</button>'}
      <button class="primary" type="submit">${habit ? 'Save changes' : 'Add habit'}</button>
    </div>
  </form>
  ${habit ? `<section id="habit-history" aria-label="Check-in history">${habitHistory(habit, date, today)}</section>` : ''}`;
}

export function setupWeekdays(form) {
  const days = [...form.querySelectorAll('[name=weekday]')];
  const presets = [...form.querySelectorAll('[data-preset]')];
  function update() {
    const selected = days.filter(input => input.checked).map(input => Number(input.value));
    for (const button of presets) button.setAttribute('aria-pressed', String(frequency(selected) === button.dataset.preset));
    form.querySelector('.habit-error').textContent = selected.length ? '' : 'Choose at least one day.';
    form.querySelector('[type=submit]').disabled = !selected.length;
  }
  for (const button of presets) button.onclick = () => {
    for (const input of days) {
      const weekend = ['6', '0'].includes(input.value);
      input.checked = button.dataset.preset === 'Every day' || (button.dataset.preset === 'Weekends' ? weekend : !weekend);
    }
    update();
  };
  for (const input of days) input.onchange = update;
  update();
}
