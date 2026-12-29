import { readFile } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { validateState } from '../public/model.js';

const [beforePath, afterPath] = process.argv.slice(2);
if (!beforePath || !afterPath) throw new Error('Usage: node scripts/verify-migration.mjs BEFORE.json CLOUD-EXPORT.json');
// Keep both document contents and assertion diffs out of console and CI logs.
async function load(path) {
  let state;
  try { state = JSON.parse(await readFile(path,'utf8')).state; }
  catch { throw new Error('Unable to read a Daybook export.'); }
  return validateState(state);
}
const before = await load(beforePath);
const after = await load(afterPath);
function same(a,b,field) {
  if (!isDeepStrictEqual(a,b)) throw new Error(`Migration mismatch in ${field}. Compare the exports privately.`);
}
for (const key of ['name','groups','lists','rules']) same(after[key],before[key],key);
for (const [key,value] of Object.entries(before.settings)) same(after.settings[key],value,'settings');
const byId = new Map(after.tasks.map(task => [task.id,task]));
for (const task of before.tasks) {
  const migrated = byId.get(task.id);
  if (!migrated) throw new Error('An original task is missing.');
  for (const [key,value] of Object.entries(task)) {
    const rolled = key==='date' && !task.completed && before.settings.autoRollover && value && value<after.lastRollover;
    if (rolled && migrated.date === after.lastRollover) continue;
    same(migrated[key],value,'task data');
  }
}
if (before.habits) {
  // A pre-migration export has no dated goal history. Its current goal and
  // all other fields must still match, including notes, readings and order.
  same(after.habits?.length, before.habits.length, 'habit count');
  for (const [index,habit] of before.habits.entries()) {
    const {goalHistory, ...current} = after.habits[index];
    same(habit.goalHistory ? {...current,goalHistory} : current, habit, 'habit data');
  }
}
console.log(`Verified ${before.tasks.length} original tasks, ${before.lists.length} lists, ${before.groups.length} groups, ${before.rules.length} schedules, ${before.habits?.length ?? 0} habits and all existing preferences.`);
