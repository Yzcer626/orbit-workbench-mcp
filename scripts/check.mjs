import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { base } from '../src/startup/config.mjs';
import { documentHtml } from '../plugins/antigravity/server.mjs';
import './check-docs.mjs';

for (const folder of ['src', 'ui', 'shared', 'demo', 'scripts', 'test', 'plugins']) {
  for (const file of fs.readdirSync(path.join(base, folder), { recursive: true })) {
    if (!/\.m?js$/.test(file)) continue;
    execFileSync(process.execPath, ['--check', path.join(base, folder, file)], {
      stdio: 'inherit',
      windowsHide: true,
    });
  }
}
const panelMatch = documentHtml().match(/<script type="module">([\s\S]+)<\/script>/);
assert.ok(panelMatch, 'Missing embedded panel module script');
assert.doesNotMatch(panelMatch[1], /^\s*import(?:\s|['"{*])/m, 'Embedded panel script contains import');
execFileSync(process.execPath, ['--input-type=module', '--check'], {
  input: panelMatch[1],
  stdio: ['pipe', 'inherit', 'inherit'],
  windowsHide: true,
});
// Check the browser module graph without emitting files or adding a bundler.
execFileSync(
  process.execPath,
  [
    path.join(base, 'node_modules', 'typescript', 'bin', 'tsc'),
    '--allowJs',
    '--checkJs',
    '--noEmit',
    '--target',
    'esnext',
    '--module',
    'nodenext',
    '--skipLibCheck',
    '--noUnusedLocals',
    'ui/app.js',
  ],
  { cwd: base, stdio: 'inherit', windowsHide: true },
);
execFileSync(
  process.execPath,
  [path.join(base, 'node_modules', 'prettier', 'bin', 'prettier.cjs'), '--check', '.'],
  { cwd: base, stdio: 'inherit', windowsHide: true },
);
