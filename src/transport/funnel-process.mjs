// A foreground Funnel lives as long as its CLI process. Windows does not
// terminate child processes when a terminal or its owner is killed. The IPC
// pipe also closes on an unclean Orbit exit, so never leave a forwarding rule
// pointing at a port which another application may subsequently bind.
import { spawn } from 'node:child_process';

if (process.connected) {
  const child = spawn(process.argv[2], process.argv.slice(3), {
    windowsHide: true,
    stdio: ['ignore', 'inherit', 'inherit'],
  });
  const stop = () => child.kill();
  process.once('disconnect', stop);
  process.once('exit', stop);
  child.once('error', () => {
    process.exitCode = 1;
  });
  child.once('close', (code) => {
    process.off('exit', stop);
    process.off('disconnect', stop);
    if (process.connected) process.disconnect();
    process.exitCode = code ?? 1;
  });
}
