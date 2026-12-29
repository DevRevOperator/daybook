import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFile, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { versionClient } from '../scripts/version-client.mjs';

test('planner, agent and lazy imports refresh together without changing the service worker path', async t => {
  const out = await mkdtemp(join(tmpdir(),'daybook-release-'));
  t.after(() => rm(out,{recursive:true,force:true}));
  const source = new URL('../public/',import.meta.url);
  const files = (await readdir(source)).filter(f => /\.(js|html)$/.test(f));
  async function release(css) {
    for (const f of files) await copyFile(new URL(f,source),join(out,f));
    await writeFile(join(out,'styles.css'),css);
    return versionClient(out);
  }
  const first = await release('body {}');
  assert.equal(await release('body {}'),first);
  const id = await release('body { color: black }');
  assert.notEqual(id,first);
  let references = 0;
  for (const name of files) {
    const contents = await readFile(join(out,name),'utf8');
    for (const [,path,suffix] of contents.matchAll(/["'](\.\/[\w./-]+\.(?:js|css))([^"']*)["']/g)) {
      assert.equal(suffix,path === './sw.js' ? '' : '?v='+id, name+' → '+path);
      references++;
    }
  }
  assert.ok(references>30);
  const storage = await readFile(join(out,'storage.js'),'utf8');
  assert.ok(storage.includes("import('./vendor/supabase.js?v="+id+"')"));
  assert.ok((await readFile(join(out,'app.js'),'utf8')).includes("register('./sw.js'"));
});
