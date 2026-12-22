import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { base } from '../src/config.mjs';
for (const folder of ['src', 'ui', 'ui/locales', 'demo', 'scripts', 'test', 'plugins/antigravity']) {
  for (const file of fs.readdirSync(path.join(base, folder))) {
    if (!/\.m?js$/.test(file)) continue;
    execFileSync(process.execPath, ['--check', path.join(base, folder, file)], {
      stdio: 'inherit',
      windowsHide: true,
    });
  }
}
execFileSync(
  process.execPath,
  [path.join(base, 'node_modules', 'prettier', 'bin', 'prettier.cjs'), '--check', '.'],
  { cwd: base, stdio: 'inherit', windowsHide: true },
);
