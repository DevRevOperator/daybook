import { escape } from './ui.js';
import { manageAgents } from './storage.js';

const when = iso => new Date(iso).toLocaleString(undefined, { dateStyle: 'medium', timeStyle: 'short' });
const active = session => !session.revokedAt && !session.expired;
const operations = {create_task:'Added a task', edit_task:'Edited a task', create_habit:'Added a habit',
  edit_habit:'Edited a habit', check_habit:'Updated a check-in', log_habit_value:'Updated a habit number',
  edit_habit_day:'Edited a habit day', delete_task:'Removed a task', create_group:'Added a group', edit_group:'Edited a group',
  delete_group:'Removed a group', create_list:'Added a list', edit_list:'Edited a list', delete_list:'Removed a list',
  create_rule:'Added a recurring task', edit_rule:'Changed a recurring schedule', stop_rule:'Stopped a recurring schedule'};

export function entry(session) {
  const status = session.revokedAt ? 'Revoked' : session.expired ? 'Expired'
    : session.pending ? 'Waiting for browser' : session.canPlan ? 'Full planner' : session.canEdit ? 'Can edit' : 'Read only';
  return `<article>
    <div class="agent-row"><strong>${escape(session.name)}</strong><span>${status}</span></div>
    <div>Approved ${when(session.approvedAt)}</div>
    <div>${session.lastReadAt ? `Last read ${when(session.lastReadAt)} · ${session.reads} total` : 'No reads yet'}</div>
    ${session.lastWriteAt ? `<div>${operations[session.lastCommand] || 'Updated planner'} · ${when(session.lastWriteAt)} · ${session.writes} edits</div>` : ''}
    <div>${session.revokedAt ? 'Revoked ' + when(session.revokedAt)
      : (session.expired ? 'Expired ' : 'Expires ') + when(session.expiresAt)}</div>
    ${active(session) && !session.pending ? `<details class="agent-permission" ${session.canPlan ? 'open' : ''}>
      <summary>Full planner access · ${session.canPlan ? 'On' : 'Off'}</summary>
      <p>Anyone using this browser can read and change tasks, people you’re waiting on, notes, lists, groups, recurring schedules, habits, goals, reflections and past entries. They can remove tasks, lists and groups. Account settings, backups and agent permissions stay with you.</p>
      <button type="button" class="secondary" data-planner="${escape(session.id)}" data-enable="${!session.canPlan}"
        aria-label="${session.canPlan ? 'Return to read-only for' : 'Allow full planner access for'} ${escape(session.name)}">${session.canPlan ? 'Return to read-only' : 'Allow full planner access'}</button>
    </details>` : ''}
    ${active(session) && !session.pending && !session.canPlan ? `<details class="agent-permission">
      <summary>Editing permissions</summary>
      <p>Editors can create and update open dated tasks, active habits and today’s check-ins. Waiting names, notes, deletions and repeat rules require full planner access.</p>
      <button type="button" class="secondary" data-permission="${escape(session.id)}" data-enable="${!session.canEdit}"
        aria-label="${session.canEdit ? 'Make read-only' : 'Allow editing for'} ${escape(session.name)}">${session.canEdit ? 'Make read-only' : 'Allow task & habit editing'}</button>
    </details>
    <details class="agent-permission">
      <summary>Habit numbers · ${session.canMeasure ? (session.canEdit ? 'View & log' : 'View only') : 'Off'}</summary>
      <p>Share today’s numbers, units, goals and progress summaries for visible habits. Editors can set today’s total for scheduled habits. Past daily entries, goals and units can’t be edited here. Notes stay private.</p>
      <button type="button" class="secondary" data-numbers="${escape(session.id)}" data-enable="${!session.canMeasure}"
        aria-label="${session.canMeasure ? 'Hide habit numbers from' : 'Share habit numbers with'} ${escape(session.name)}">${session.canMeasure ? 'Hide habit numbers' : 'Share habit numbers'}</button>
    </details>` : ''}
    ${active(session) ? `<button class="danger" data-revoke="${escape(session.id)}">Revoke access</button>` : ''}
  </article>`;
}

export function connectedAgents(body) {
  const url = new URL('./agent.html', location.href).href;
  body.innerHTML = `<section class="agent-manager">
    <div class="agent-row"><h3>Browser access</h3><button class="secondary" id="refresh-agents">Refresh</button></div>
    <div id="agent-list">Checking access…</div>
    <p role="status" id="agent-message"></p>
    <h3>Pair a browser</h3>
    <p>Ask your agent to open this address in a dedicated browser profile, generate a code and keep the tab open. Never sign in to Google there.</p>
    <div class="agent-row agent-url"><code>${escape(url)}</code><button type="button" class="secondary" id="copy-agent">Copy</button></div>
    <form autocomplete="off" method="dialog">
      <label class="field"><span>Pairing code · valid for 5 minutes</span>
        <input id="agent-code" autocapitalize="characters" spellcheck="false" required maxlength="18" placeholder="XXXX-XXXX-XXXX"></label>
      <label class="field"><span>Name this browser</span>
        <input id="agent-name" required maxlength="48" placeholder="e.g. Dot"></label>
      <section class="agent-scope"><strong>Read only · 30 days</strong>
        <p>Unfinished task titles and dates through the next 7 days, including overdue tasks. Today’s habits, check-ins and streaks.</p>
        <p>No names from Waiting, notes, undated tasks, lists or backups. Choose permissions for this browser after it connects.</p></section>
      <label class="agent-check"><input type="checkbox" required>
        <span>I requested this code and trust everyone who can use this browser to see these reminders.</span></label>
      <button class="primary">Approve read-only access</button>
      <p role="alert"></p>
    </form>
  </section>`;
  const form = body.querySelector('form');
  const message = body.querySelector('#agent-message');
  const error = form.querySelector('[role=alert]');
  const list = body.querySelector('#agent-list');
  const refresh = body.querySelector('#refresh-agents');
  body.querySelector('#copy-agent').onclick = async event => {
    const button = event.currentTarget;
    try { await navigator.clipboard.writeText(url); button.textContent = 'Copied'; }
    catch { button.textContent = 'Select'; window.getSelection().selectAllChildren(body.querySelector('code')); }
  };

  let busy = false, timer;
  async function load(action = 'sessions', args) {
    if (busy) return;
    clearTimeout(timer);
    busy = true;
    message.textContent = error.textContent = '';
    const disabled = value => {
      for (const control of body.querySelectorAll('input, button')) control.disabled = value;
    };
    disabled(true);
    try {
      if (action === 'approve') {
        if (!await manageAgents(action, args)) {
          error.textContent = 'Invalid, expired or already used. Ask for a fresh code.';
          return;
        }
        form.reset();
        message.textContent = 'Approved. The browser must connect before the code expires.';
      } else if (action === 'set_planner') {
        const changed = await manageAgents(action, args);
        message.textContent = !changed ? 'This browser is no longer connected.' : args.enabled
          ? 'Full planner access enabled. Reload the agent page to use it.' : 'This browser is back to read-only reminders. Habit numbers are off.';
      } else if (action === 'set_editing') {
        const changed = await manageAgents(action, args);
        message.textContent = !changed ? 'This browser is no longer connected.' : args.enabled
          ? 'Task and habit editing enabled. Refresh the agent page to use it.' : 'Editing turned off. This browser is read-only.';
      } else if (action === 'set_measurements') {
        const changed = await manageAgents(action, args);
        message.textContent = !changed ? 'This browser is no longer connected.' : args.enabled
          ? 'Habit numbers shared. Reload the agent page to see them.' : 'Habit numbers hidden from this browser.';
      } else if (action === 'revoke') {
        await manageAgents(action, args);
        message.textContent = 'Access revoked. New reads are blocked.';
      }
      const sessions = await manageAgents('sessions');
      const current = sessions.filter(active);
      const past = sessions.filter(s => !active(s));
      list.innerHTML = (current.length ? current.map(entry).join('') : '<p>No browsers have access.</p>') +
        (past.length ? `<details><summary>Past connections (${past.length})</summary>${past.map(entry).join('')}</details>` : '');
      if (action === 'approve') body.closest('dialog')?.scrollTo(0, 0);
      if (current.some(s => s.pending)) {
        timer = setTimeout(() => {
          if (form.isConnected && body.closest('dialog')?.open && !form.contains(document.activeElement)) load();
        }, 7000);
      }
    } catch {
      message.textContent = 'Couldn’t verify access. Refresh to check the current connections.';
      if (action === 'approve') error.textContent = message.textContent;
    } finally {
      disabled(false);
      busy = false;
    }
  }
  refresh.onclick = () => load();
  list.onclick = event => {
    const plan = event.target.closest('[data-planner]');
    if (plan) {
      const enabled = plan.dataset.enable === 'true';
      if (enabled && !confirm(`Allow full planner access for ${plan.closest('article').querySelector('strong').textContent}? This includes follow-up names, notes, habit history and permission to remove tasks, lists and groups.`)) return;
      return load('set_planner', {session_id:plan.dataset.planner, enabled});
    }
    const numbers = event.target.closest('[data-numbers]');
    if (numbers) return load('set_measurements', { session_id: numbers.dataset.numbers, enabled: numbers.dataset.enable === 'true' });
    const button = event.target.closest('[data-permission]');
    if (button) return load('set_editing', { session_id: button.dataset.permission, enabled: button.dataset.enable === 'true' });
    const id = event.target.closest('[data-revoke]')?.dataset.revoke;
    if (id) load('revoke', { session_id: id });
  };
  form.onsubmit = event => {
    event.preventDefault();
    const code = form.querySelector('#agent-code').value.replace(/[\s-]/g, '').toUpperCase();
    const name = form.querySelector('#agent-name').value.trim();
    if (!/^[0-9A-F]{12}$/.test(code) || !name) {
      error.textContent = 'Enter all 12 characters of the code and a browser name.';
      return;
    }
    load('approve', { pairing_code: code, agent_name: name });
  };
  load();
}
