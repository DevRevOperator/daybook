import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { newState, captureTask, isInboxTask, addDays } from '../public/model.js';
import { phonePage, phoneWeek, installPhoneSwipes } from '../public/mobile.js';
import { savePlannerChange } from '../public/sync.js';

const today = '2026-12-31';
const tomorrow = addDays(today, 1);
const draft = { type: 'capture', id: 'capture-00000000-0000-4000-8000-000000000123', title: 'Call Ada', date: tomorrow };
const asset = name => readFile(new URL('../public/' + name, import.meta.url));

test('phone habits reflect the shared order, due dates, completed count and streak', () => {
  const state = newState(today);
  const habit = { name: 'Walk', id: 'walk', period: 'morning', completed: [today],
    schedules: [{ from: today, days: [4,5], paused: false }] };
  state.habits = [
    { ...habit, name: 'Read', id: 'read', period: 'night' },
    habit,
    { ...habit, name: 'Tea & toast', id: 'tea', completed: [] },
    { ...habit, name: 'Not due', id: 'later', schedules: [{from: tomorrow, days: [5], paused: false}], completed: [] }
  ];
  const html = phonePage(state, 'habits', today, today);
  assert.match(html, /2 of 3 done/);
  assert.ok(html.indexOf('Walk') < html.indexOf('Tea &amp; toast'));
  assert.ok(html.indexOf('Tea &amp; toast') < html.indexOf('Read'));
  assert.match(html, /Details for Walk, 1 day streak/);
  assert.doesNotMatch(html, /Not due/);
  const future = phonePage(state, 'habits', tomorrow, today);
  assert.match(future, /4 scheduled/);
  assert.match(future, /aria-label="Walk" disabled/);
  assert.doesNotMatch(future, /day streak/);
});

test('week spans year boundaries and supports swipe by day or week', () => {
  const html = phoneWeek(tomorrow, today);
  assert.equal(html.match(/data-action="phone-date"/g).length, 7);
  assert.match(html, /data-date="2027-01-01" aria-pressed="true"/);
  assert.match(html, /2026-12-28[\s\S]*2027-01-03/);
  const handlers = {}, moves = [];
  const root = { addEventListener(name, fn) { handlers[name] = fn; }, clientWidth: 390 };
  installPhoneSwipes(root, offset => moves.push(offset));
  const swipe = (week, x, y, endX) => {
    handlers.touchstart({ touches: [{clientX:x,clientY:0}], target: { closest: s => week || s.includes('scroll') } });
    handlers.touchend({ changedTouches: [{clientX:endX,clientY:y}] });
  };
  swipe(false, 220, 2, 90);
  swipe(true, 90, 0, 221);
  swipe(false, 80, 180, 175);
  swipe(false, 5, 0, 220);
  assert.deepEqual(moves, [1,-7]);
});

test('capture, lists and scheduled days stay separate and escaped', () => {
  const state = newState(today);
  captureTask(state, { ...draft, title: '<tag> & "text"' });
  captureTask(state, { ...draft, id: draft.id.replace('123','124') }, today);
  state.tasks[1].listId = 'projects';
  const html = phonePage(state, 'inbox', today, today);
  assert.match(html, /&lt;tag&gt; &amp; &quot;text&quot;/);
  assert.doesNotMatch(html, /Call Ada|<tag>/);
  const day = phonePage(state, 'tasks', today, today);
  assert.match(day, /Call Ada/);
  assert.match(day, /Projects/);
  assert.doesNotMatch(day, /&lt;tag/);
  state.tasks[1].completed = true;
  state.settings.showCompleted = false;
  assert.doesNotMatch(phonePage(state, 'tasks', today, today), /Call Ada/);
  assert.equal(state.settings.days, 5);
});

test('a scheduled phone capture rebases on a concurrent change once, preserving the other device', async () => {
  const initial = { state: newState(today), revision: 1 };
  const latest = structuredClone(initial);
  latest.revision = 2;
  latest.state.name = 'New planner name';
  const write = async (state, revision) => {
    if (revision === 1) throw Object.assign(new Error('Conflict'), {status:409,latest});
    return {state, revision: revision+1};
  };
  const {saved} = await savePlannerChange(initial, draft, write, () => today);
  assert.equal(saved.state.name, latest.state.name);
  assert.equal(saved.state.tasks[0].date, tomorrow);
  assert.equal(saved.revision, 3);
  assert.equal(isInboxTask(saved.state.tasks[0]), false);
  const retry = await savePlannerChange(saved, draft, assert.fail, () => today);
  assert.equal(retry.before, null);
  assert.equal(retry.saved.state.tasks.length, 1);
  const inbox = await savePlannerChange(initial, {...draft,date:null}, async state => ({state}), () => today);
  assert.equal(isInboxTask(inbox.saved.state.tasks[0]), true);
  await assert.rejects(savePlannerChange(initial, {...draft,date:'tomorrow'}, assert.fail, () => today), /valid capture date/);
});

test('the install manifest and icons resolve under the Pages project path', async () => {
  const html = String(await asset('index.html'));
  assert.match(html, /rel="manifest" href="\.\/manifest.webmanifest"/);
  assert.match(html, /rel="apple-touch-icon"[^>]+apple-touch-icon.png/);
  const manifest = JSON.parse(await asset('manifest.webmanifest'));
  const base = 'https://example.github.io/daybook/';
  for (const value of [manifest.start_url, manifest.scope, manifest.id]) assert.equal(new URL(value,base).href,base);
  assert.equal(manifest.display,'standalone');
  for (const {src, sizes} of [...manifest.icons, {src:'apple-touch-icon.png', sizes:'180x180'}]) {
    assert.ok(new URL(src,base).href.startsWith(base));
    const png = await asset(src);
    assert.equal(png.toString('ascii',1,4),'PNG');
    assert.equal(png.readUInt32BE(16)+'x'+png.readUInt32BE(20),sizes);
  }
});

test('offline page handles only a normal launch, excluding OAuth callbacks, API traffic and sibling sites', async () => {
  const scope = 'https://example.github.io/daybook/';
  let handler;
  const self = { registration: {scope}, addEventListener(event, fn) { if (event === 'fetch') handler = fn; } };
  runInNewContext(String(await asset('sw.js')), {self, URL, Response, fetch: async () => { throw new Error('offline'); }});
  function run(url, mode = 'navigate', method = 'GET') {
    let result;
    handler({ request: {url,mode,method}, respondWith(value) { result = value; } });
    return result;
  }
  assert.match(await (await run(scope)).text(), /offline/);
  assert.equal(run(scope+'?code=example'), undefined);
  assert.equal(run(scope+'api/state','cors','POST'), undefined);
  assert.equal(run('https://example.github.io/another/'), undefined);
  assert.equal(run('https://other.example/daybook/'), undefined);
});
