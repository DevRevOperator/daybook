import { addDays, habitAverage, maxHabitValue } from './model.js';
import { escape, formatDate } from './ui.js';

const number = new Intl.NumberFormat('en-US', { maximumFractionDigits: 3 });
const amount = value => number.format(value);
const numeric = `type="number" inputmode="decimal" step="any" min="0" max="${maxHabitValue}" autocomplete="off"`;

export function measurementFields(habit) {
  const m = habit?.measurement;
  const locked = m && Object.keys(m.values).length > 0;
  return `<label class="measure-option">
      <input type="checkbox" name="tracking" aria-controls="measure-fields" ${m?.enabled ? 'checked' : ''}>Track a number
    </label>
    <fieldset id="measure-fields" ${m?.enabled ? '' : 'hidden disabled'}>
      <label class="field"><span>Unit</span>
        <input name="unit" type="text" required maxlength="24" placeholder="e.g. steps" autocomplete="off"
          value="${escape(m?.unit)}" ${locked ? 'readonly' : ''}></label>
      <label class="field"><span>Daily goal (optional)</span>
        <input name="goal" ${numeric} placeholder="e.g. 5000" value="${m?.goal ?? ''}"></label>
      <p class="hint">${locked ? 'The unit stays the same to keep your history consistent. Turning tracking off keeps your numbers.' : 'Log steps, pages, minutes or another unit. You decide when to check off the habit.'}</p>
    </fieldset>`;
}

export function setupMeasurement(form) {
  const { tracking, unit, goal } = form.elements;
  const fields = form.querySelector('#measure-fields');
  tracking.onchange = () => {
    fields.hidden = fields.disabled = !tracking.checked;
    if (tracking.checked && !unit.readOnly) unit.focus();
  };
  goal.oninput = () => goal.setCustomValidity(goal.valueAsNumber === 0 ? 'Enter a positive daily goal or leave it blank.' : '');
  unit.oninput = () => unit.setCustomValidity(unit.value.trim() ? '' : 'Enter a unit such as steps or minutes.');
  return () => tracking.checked
    ? { enabled: true, unit: unit.value.trim(), goal: goal.value === '' ? null : goal.valueAsNumber }
    : null;
}

export function readingButton(habit, date, today) {
  const m = habit.measurement;
  if (!m?.enabled || !date || date > today) return '';
  const value = m.values[date];
  const label = `${value == null ? 'Log' : amount(value)} ${escape(m.unit)}`;
  const title = `${label} for ${escape(habit.name)} on ${formatDate(date)}${m.goal ? ` · Goal ${amount(m.goal)}` : ''}`;
  return `<button type="button" class="habit-reading" data-action="habit-reading" data-id="${habit.id}"
    data-date="${date}" aria-label="${title}" title="${title}"><span>${label}</span></button>`;
}

export function averages(m, today, preview = false) {
  if (!m || (!m.enabled && !Object.keys(m.values).length)) return '';
  const stats = [7, 30, null].map(days => {
    const { count, average } = habitAverage(m.values, today, days);
    return `<div><dt>${days ? `Last ${days} days` : 'All time'}</dt>
      <dd>${average === null ? '–' : amount(average)}<small>${count} ${count === 1 ? 'day' : 'days'} logged</small></dd></div>`;
  });
  return `<section class="measure-averages" aria-label="Daily averages">
    <strong>Daily average · ${escape(m.unit)}${preview ? ' (preview)' : ''}</strong>
    <dl>${stats.join('')}</dl>
    <p class="hint">Through today. Missing days are skipped. Zero counts.</p>
  </section>`;
}

// Keep past months available even if tracking is later switched off.
export function monthReadings(m, month) {
  if (!m) return '';
  const dates = Object.keys(m.values).filter(date => date.startsWith(month.slice(0, 7))).sort().reverse();
  if (!dates.length) return '';
  const total = dates.reduce((sum, day) => sum + m.values[day], 0);
  return `<details class="measure-month"><summary>${formatDate(month, { month: 'long' })} · ${amount(total)} ${escape(m.unit)}</summary>
    ${bars(m.values, dates)}</details>`;
}

function bars(values, dates) {
  const max = Math.max(1, ...dates.map(day => values[day] ?? 0));
  return `<ol class="measure-days">${dates.map(day => `<li>
    <time datetime="${day}">${formatDate(day, { day: 'numeric', month: 'short' })}</time>
    <progress aria-hidden="true" max="${max}" value="${values[day] ?? 0}"></progress>
    <span>${values[day] == null ? '–' : amount(values[day])}</span></li>`).join('')}</ol>`;
}

function readingSummary(m, today, preview = false) {
  return `${averages(m, today, preview)}
    <strong class="measure-recent">Last 7 days · ${escape(m.unit)}</strong>
    ${bars(m.values, Array.from({ length: 7 }, (_, i) => addDays(today, -i)))}`;
}

export function readingForm(habit, date, today) {
  const m = habit.measurement;
  const value = m.values[date];
  const label = formatDate(date, { weekday: 'short', day: 'numeric', month: 'long', year: 'numeric' });
  return `<form id="reading-form">
    <div class="reading-date">${label}</div>
    <label class="field"><span>${escape(m.unit)}${m.goal ? ` · Daily goal ${amount(m.goal)}` : ''}</span>
      <input name="reading" ${numeric} value="${value ?? ''}" placeholder="Enter a number" autofocus></label>
    ${m.goal ? '<div class="reading-goal" role="status"></div>' : ''}
    <label class="measure-option"><input type="checkbox" name="done" ${habit.completed.includes(date) ? 'checked' : ''}>Completed for this day</label>
    <div role="alert" class="habit-error"></div>
    <div class="actions">
      ${value != null ? '<button type="button" class="text-button" name="clearReading">Clear value</button>' : ''}
      <button type="button" class="secondary" data-action="close">Cancel</button>
      <button type="submit" class="primary">Save</button>
    </div>
  </form>
  <div class="reading-summary">${readingSummary(m, today)}</div>`;
}

export function setupReading(form, measurement, date, today, save) {
  const { reading, done, clearReading } = form.elements;
  const { goal, values } = measurement;
  const summary = form.nextElementSibling;
  const status = form.querySelector('.reading-goal');
  const submit = form.querySelector('[type=submit]');
  const error = form.querySelector('.habit-error');
  function update() {
    const value = reading.value === '' ? null : reading.valueAsNumber;
    submit.textContent = clearReading && value === null && reading.validity.valid ? 'Save removal' : 'Save';
    if (status) status.textContent = value === null || !reading.validity.valid ? ''
      : value >= goal ? 'Goal reached' : `${amount(goal - value)} to go`;
    const preview = reading.validity.valid && value !== (values[date] ?? null);
    const entries = { ...values };
    if (preview && value === null) delete entries[date];
    else if (preview) entries[date] = value;
    summary.innerHTML = readingSummary({ ...measurement, values: entries }, today, preview);
  }
  if (clearReading) clearReading.onclick = () => {
    reading.value = '';
    update();
    reading.focus();
  };
  reading.oninput = update;
  update();
  reading.select();
  form.onsubmit = async event => {
    event.preventDefault();
    if (submit.disabled) return;
    submit.disabled = reading.readOnly = done.disabled = true;
    if (clearReading) clearReading.disabled = true;
    const failure = await save(reading.value === '' ? null : reading.valueAsNumber, done.checked);
    if (failure) {
      error.textContent = failure;
      submit.disabled = reading.readOnly = done.disabled = false;
      if (clearReading) clearReading.disabled = false;
    }
  };
}
