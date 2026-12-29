import { validDate } from './model.js';
import { escape, formatDate } from './ui.js';

const prompts = [
  ['cue', 'Cue', 'What sets it off? e.g. Morning coffee'],
  ['craving', 'Craving', 'What do I want? e.g. A clear head'],
  ['behaviour', 'Behaviour', 'What do I do? e.g. Take a short walk'],
  ['reward', 'Reward', 'What do I get? e.g. More energy']
];

export function habitNotes(habit, selected, today) {
  const notes = habit?.notes ?? {};
  const date = selected > today ? today : selected;
  return `<details class="habit-notes">
    <summary>Notes & reflections <small>Private</small></summary>
    <p class="hint" id="notes-privacy">Only in your planner and backups. Connected agents can’t read or edit these notes.</p>
    <fieldset aria-describedby="notes-privacy"><legend>Habit loop</legend>
      ${prompts.map(([key,label,example]) => `<label class="field"><span>${label}</span>
        <input type="text" name="${key}" maxlength="500" autocomplete="off"
          placeholder="${example}" value="${escape(notes[key])}"></label>`).join('')}
    </fieldset>
    <label class="field"><span>Reflection date</span><input type="date" name="reflectionDate"
      min="2000-01-01" max="${today}" value="${date}" aria-describedby="reflection-help"></label>
    <label class="field"><span>Daily reflection</span><textarea name="reflection" maxlength="4000" rows="4"
      aria-describedby="reflection-help" placeholder="What helped or got in the way? What could I try next time?">${escape(notes.entries?.[date])}</textarea></label>
    <p class="hint" id="reflection-help">One note per day, even on rest days. Save the habit to keep your changes. Clear an entry and save to remove it.</p>
    <details class="reflection-index"><summary></summary><div></div></details>
  </details>`;
}

// Keep drafts for all visited dates, independent of the check-in calendar.
// Empty fields don't add a new property to old habits or their backups.
export function setupHabitNotes(form, habit) {
  const fields = form.elements;
  const date = fields.reflectionDate;
  const note = fields.reflection;
  const entries = { ...habit?.notes?.entries };
  const index = form.querySelector('.reflection-index');
  let active = date.value;

  function remember() {
    if (!validDate(active)) return;
    if (note.value.trim()) entries[active] = note.value;
    else delete entries[active];
  }
  function history() {
    const dates = Object.keys(entries).sort().reverse();
    index.hidden = !dates.length;
    index.querySelector('summary').textContent = `All reflections · ${dates.length}`;
    index.querySelector('div').innerHTML = dates.map(day => `<button type="button" data-entry="${day}"
      aria-label="Edit reflection for ${formatDate(day)}"><strong>${formatDate(day)}</strong>
      <span>${escape(entries[day])}</span></button>`).join('');
  }
  function select() {
    remember();
    if (!date.value || !date.validity.valid) {
      date.value = active;
      return;
    }
    active = date.value;
    note.value = entries[active] ?? '';
    history();
  }
  index.onclick = event => {
    const button = event.target.closest('button[data-entry]');
    if (!button) return;
    date.value = button.dataset.entry;
    select();
    note.focus();
  };
  date.onchange = select;
  note.onblur = event => {
    remember();
    if (!index.contains(event.relatedTarget)) history();
  };
  // Show the first entry before blur so the Save button stays under the pointer.
  note.oninput = () => {
    remember();
    if (index.hidden || !note.value.trim()) history();
  };
  index.ontoggle = () => { if (index.open) history(); };
  history();

  return () => {
    remember();
    const notes = {};
    for (const [key] of prompts) {
      const value = fields[key].value.trim();
      if (value) notes[key] = value;
    }
    if (Object.keys(entries).length) notes.entries = entries;
    return Object.keys(notes).length ? notes : undefined;
  };
}
