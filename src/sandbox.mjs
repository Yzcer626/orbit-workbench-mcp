import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { ensure, inside } from './common.mjs';

// No user supplied shell, flags or host capability hints. A failed probe is never a license
// to retry a sandboxed command as the local user.
const binary = '/usr/bin/bwrap';
const system = ['/usr', '/bin', '/lib', '/lib64'];
export class TerminalSandbox {
  constructor(cfg) {
    this.cfg = cfg;
  }
  wrap({ executable, args }) {
    const { root } = this.cfg;
    const mounts = system.filter((p) => fs.existsSync(p)).flatMap((p) => ['--ro-bind', p, p]);
    return {
      executable: binary,
      args: [
        '--unshare-all',
        '--unshare-user',
        '--disable-userns',
        '--die-with-parent',
        '--new-session',
        ...mounts,
        '--dev',
        '/dev',
        '--proc',
        '/proc',
        '--tmpfs',
        '/tmp',
        '--setenv',
        'HOME',
        '/tmp',
        '--setenv',
        'TMPDIR',
        '/tmp',
        '--ro-bind',
        root,
        '/workspace',
        '--chdir',
        '/workspace',
        '--',
        executable,
        ...args,
      ],
    };
  }
  probe() {
    if (process.platform !== 'linux' || this.cfg.sandbox !== 'bubblewrap') return false;
    try {
      const stat = fs.statSync(binary);
      ensure(
        stat.uid === 0 &&
          !(stat.mode & 0o022) &&
          !system.some((d) => inside(d, this.cfg.storage) || inside(d, this.cfg.root)),
        'Unsafe mount',
      );
      const net = fs.readlinkSync('/proc/self/ns/net');
      const probe = `const fs=require('node:fs');
        if(process.cwd()!=='/workspace'||fs.existsSync('/etc/passwd')||fs.readlinkSync('/proc/self/ns/net')===process.argv[1])process.exit(1);
        if(!fs.statfsSync('/tmp').type || fs.statfsSync('/tmp').type!==0x01021994)process.exit(1);
        const mount=fs.readFileSync('/proc/self/mountinfo','utf8').split('\\n').find(l=>l.split(' ')[4]==='/workspace');
        if(!mount?.split(' ')[5].split(',').includes('ro'))process.exit(1);`;
      const child = `require('node:child_process').execFileSync(process.execPath,['-e',${JSON.stringify(probe)},${JSON.stringify(net)}]);`;
      const cmd = this.wrap({ executable: process.execPath, args: ['-e', child] });
      return (
        spawnSync(cmd.executable, cmd.args, {
          env: { PATH: '/usr/bin:/bin' },
          stdio: 'ignore',
          timeout: 3000,
        }).status === 0
      );
    } catch {
      return false;
    }
  }
}
