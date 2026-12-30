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
  let forceTimer;
  const killChild = () => {
    try {
      child.kill();
    } catch {
      /* Child already exited. */
    }
  };
  const stop = () => {
    killChild();
    if (!forceTimer) {
      forceTimer = setTimeout(() => {
        try {
          child.kill('SIGKILL');
        } catch {
          /* Ignore */
        }
        process.exit(0);
      }, 1500);
      forceTimer.unref();
    }
  };
  process.once('disconnect', stop);
  process.once('exit', killChild);
  child.once('error', () => {
    clearTimeout(forceTimer);
    process.exitCode = 1;
  });
  child.once('close', (code) => {
    clearTimeout(forceTimer);
    process.off('exit', killChild);
    process.off('disconnect', stop);
    if (process.connected) process.disconnect();
    process.exitCode = code ?? 1;
  });
}
