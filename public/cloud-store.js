import { addDays, newState, maintain, validateState, upgradeState, dateInTimeZone } from './model.js';

const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// A single date can carry a checkmark, a reading, both, or neither. Only
// send a date patch if applying it reproduces the entire intended habit.
function entryChange(before, after) {
  const prior = new Set(before.completed), next = new Set(after.completed);
  const oldValues = before.measurement?.values ?? {}, values = after.measurement?.values ?? {};
  const days = new Set([...prior, ...next, ...Object.keys(oldValues), ...Object.keys(values)]);
  const day = [...days].find(d => prior.has(d) !== next.has(d) || oldValues[d] !== values[d]);
  if (!day) return;
  const check = structuredClone(before);
  if (next.has(day) && !prior.has(day)) check.completed.push(day);
  if (!next.has(day)) check.completed = check.completed.filter(d => d !== day);
  if (check.measurement) {
    if (values[day] === undefined) delete check.measurement.values[day];
    else check.measurement.values[day] = values[day];
  }
  if (same(check, after)) return { kind: 'log', id: after.id, day, done: next.has(day), amount: values[day] ?? null };
}

// Everything else (imports, rollover, deleting, reordering several rows)
// stays one atomic planner save. Postgres updates only changed records.
export function singleChange(before, after) {
  const { tasks, habits, ...header } = before;
  const { tasks: nextTasks, habits: nextHabits, ...nextHeader } = after;
  if (!same(header, nextHeader) || Boolean(habits) !== Boolean(nextHabits)) return;
  let change;
  for (const [kind, previous, next] of [['tasks', tasks, nextTasks], ['habits', habits ?? [], nextHabits ?? []]]) {
    if (next.length < previous.length || next.length > previous.length + 1) return;
    for (let i = 0; i < next.length; i++) {
      const old = previous[i], item = next[i];
      if (same(old, item)) continue;
      if (change || (old && old.id !== item.id)) return;
      if (kind === 'habits' && old) change = entryChange(old, item);
      change ??= { kind, item, position: i + 1 };
    }
  }
  return change;
}

export class CloudStore {
  constructor(client, { owner, timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone, now = () => new Date() } = {}) {
    this.client = client;
    this.owner = owner;
    this.timeZone = timeZone;
    this.now = now;
  }

  async rpc(name, args = {}) {
    const { data, error } = await this.client.rpc(name, args);
    if (error) {
      if (error.code === '42501') this.cached = null;
      const failure = new Error(error.code === '42501' ? 'This account does not have access to this planner.' : error.message || 'Unable to reach your cloud planner. Try again.');
      failure.status = error.code === '42501' ? 403 : 503;
      throw failure;
    }
    return data;
  }

  prepare(state, through) {
    const next = structuredClone(state);
    upgradeState(next);
    next.settings.timeZone ||= this.timeZone;
    const today = dateInTimeZone(this.now(), next.settings.timeZone);
    const horizon = through && through > addDays(today, 35) ? through : addDays(today, 35);
    maintain(next, today, horizon);
    validateState(next);
    return next;
  }

  remember(owner, result, through) {
    // Never persist planner content. Do not let a late refresh roll the
    // baseline backwards, or allow UI edits to mutate a shared snapshot.
    if (this.cached?.owner === owner && this.cached.revision > result.revision) return;
    this.cached = { owner, revision: result.revision, state: structuredClone(result.state), through };
  }

  async load(through, visibleRevision) {
    // Maintenance is revision checked too: two devices cannot duplicate rollover.
    for (let attempt = 0; attempt < 4; attempt++) {
      const base = this.cached;
      const poll = await this.rpc('daybook_poll', base ? { known_revision: base.revision, known_owner: base.owner } : {});
      const { owner, revision, state } = poll.unchanged ? base : poll;
      if (this.owner && owner !== this.owner) {
        this.cached = null;
        throw new Error('Your signed-in account changed. Reload Daybook.');
      }
      if (poll.unchanged && base.through && (!through || through <= base.through) &&
          state.lastRollover === dateInTimeZone(this.now(), state.settings.timeZone)) {
        if (visibleRevision === revision) return { revision, unchanged: true };
        return { revision, state: structuredClone(state) };
      }
      const current = { revision, state };
      const initial = current.state || newState(dateInTimeZone(this.now(), this.timeZone));
      const next = this.prepare(initial, through);
      const saved = state && same(next, state) ? current : await this.rpc('daybook_apply', {
        expected_owner: owner, expected_revision: revision, changes: { kind: 'planner', state: next, reason: 'maintenance' }
      });
      if (!saved.conflict) {
        this.remember(owner, saved, through || addDays(next.lastRollover, 35));
        return saved;
      }
    }
    throw new Error('Your planner is changing on another device. Try again in a moment.');
  }

  async handle(path, options = {}) {
    const url = new URL(path, 'https://daybook.invalid');
    const method = options.method || 'GET';
    const through = url.searchParams.get('through');
    try {
      if (url.pathname === '/api/state' && method === 'GET') {
        const visible = url.searchParams.has('since') ? Number(url.searchParams.get('since')) : undefined;
        return { status: 200, body: await this.load(through, visible) };
      }
      if (url.pathname === '/api/state' && method === 'PUT') {
        const input = JSON.parse(options.body);
        const next = this.prepare(input.state, through);
        if (!this.cached) await this.load(through);
        const base = this.cached;
        const patch = !input.importing && input.revision === base.revision && singleChange(base.state, next);
        const changes = patch || { kind: 'planner', state: next, reason: input.importing ? 'before-import' : 'edit' };
        const result = await this.rpc('daybook_apply', { expected_owner: base.owner, expected_revision: input.revision, changes });
        if (patch && !result.conflict) result.state = next;
        if (result.state) this.remember(base.owner, result, result.conflict ? null : through || addDays(next.lastRollover, 35));
        return { status: result.conflict ? 409 : 200, body: result.conflict ? { ...result, error: 'Your planner changed on another device. Please try this change again.' } : result };
      }
      if (url.pathname === '/api/capture' && method === 'POST') {
        const input = JSON.parse(options.body);
        await this.load(through);
        const result = await this.rpc('daybook_capture', { capture_id: input.id, capture_title: input.title, capture_notes: input.notes || '' });
        return { status: result.created ? 201 : 200, body: result };
      }
      if (url.pathname === '/api/export') {
        await this.load(through);
        return { status: 200, body: { format: 'daybook', exportedAt: this.now().toISOString(), ...await this.rpc('daybook_export') } };
      }
      if (url.pathname === '/api/usage') return { status: 200, body: await this.rpc('daybook_usage') };
      if (url.pathname === '/api/backups') return { status: 200, body: await this.rpc('daybook_list_backups') };
      if (url.pathname.startsWith('/api/backups/')) return { status: 200, body: { format: 'daybook', ...await this.rpc('daybook_get_backup', { backup_id: Number(url.pathname.split('/').pop()) }) } };
      if (url.pathname === '/api/companion') return { status: 200, body: { active: false, cloud: true } };
      return { status: 404, body: { error: 'Unknown planner action.' } };
    } catch (error) {
      return { status: error.status || 400, body: { error: error.message } };
    }
  }
}
