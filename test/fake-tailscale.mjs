// Preloaded only by the CLI integration test. Substitute the Tailscale binary
// on both platforms, but exercise Orbit's actual foreground process and IPC.
import child from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { promisify } from 'node:util';
import fs from 'node:fs';

const { fork, execFile } = child;
const run = promisify(execFile);
const isTailscale = (exe) => /^tailscale(\.exe)?$/i.test(path.basename(exe));
const log = path.join(process.env.ORBIT_HOME, 'funnel.log');
child.execFile = Object.assign(execFile.bind(child), {
  [promisify.custom]: async (exe, args, ...rest) => {
    if (args.some((arg) => path.basename(arg) === 'tailscale.ps1')) return { stdout: '' };
    if (!isTailscale(exe)) return run(exe, args, ...rest);
    fs.appendFileSync(log, JSON.stringify(args) + '\n');
    if (args[0] === 'funnel') return { stdout: 'null' };
    return { stdout: JSON.stringify({ BackendState: 'Running', Self: { DNSName: 'orbit.test.ts.net.' } }) };
  },
});
child.fork = (module, args, options) => {
  if (!isTailscale(args[0])) return fork(module, args, options);
  const proxy = `
    require('node:fs').appendFileSync(process.argv[1], JSON.stringify([process.pid, ...process.argv.slice(2)]) + '\\n');
    console.log('Available on the internet:');
    console.log('https://orbit.test.ts.net/');
    setInterval(() => {}, 1000);
  `;
  return fork(module, [process.execPath, '-e', proxy, log, ...args.slice(1)], options);
};
syncBuiltinESMExports();
