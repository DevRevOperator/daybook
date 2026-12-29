import { createHash } from 'node:crypto';
import { readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';

// Pages can cache each ES module independently. Tie both entry pages and
// their imports to the same build. Stable paths also work for older HTML.
// Run once on the freshly built, public asset directory only.
export async function versionClient(out) {
  const files = (await readdir(out, { recursive: true })).filter(name => /\.(html|js|css)$/.test(name)).sort();
  const texts = new Map();
  const digest = createHash('sha256');
  for (const file of files) {
    const contents = await readFile(join(out, file), 'utf8');
    texts.set(file, contents);
    digest.update(file).update('\0').update(contents).update('\0');
  }
  const version = digest.digest('hex').slice(0, 16);
  const specifier = /(\b(?:from\s+|import\s*(?:\(\s*)?)["'])(\.\/[\w./-]+\.js)(?=["'])/g;
  const link = /(\b(?:src|href)=["'])(\.\/[\w./-]+\.(?:css|js))(?=["'])/g;
  for (const [file, contents] of texts) {
    if (!file.endsWith('.html') && (!file.endsWith('.js') || file.startsWith('vendor/'))) continue;
    const next = contents.replace(file.endsWith('.html') ? link : specifier,
      (_, prefix, path) => prefix + path + '?v=' + version);
    if (next !== contents) await writeFile(join(out, file), next);
  }
  return version;
}
