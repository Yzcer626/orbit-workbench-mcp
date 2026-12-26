import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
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
// Check the browser module graph and concatenated embedded panel script without adding a bundler.
const panelTmp = path.join(os.tmpdir(), `orbit-panel-check-${process.pid}.mjs`);
fs.writeFileSync(panelTmp, panelMatch[1], 'utf8');
try {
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
      panelTmp,
    ],
    { cwd: base, stdio: 'inherit', windowsHide: true },
  );
} finally {
  fs.rmSync(panelTmp, { force: true });
}
execFileSync(
  process.execPath,
  [path.join(base, 'node_modules', 'prettier', 'bin', 'prettier.cjs'), '--check', '.'],
  { cwd: base, stdio: 'inherit', windowsHide: true },
);
