import { spawn, execFile } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { clip, ensure, errorText, now, trimmedEnv, uid, inside } from './common.mjs';

const windows = process.platform === 'win32';
const run = promisify(execFile);
export class Jobs {
  constructor(cfg) {
    this.cfg = cfg;
    this.jobs = new Map();
  }
  recipes() {
    return [
      ...Object.entries(this.cfg.commands).map(([name, c]) => ({
        name,
        description: c.description,
        timeoutSec: c.timeoutSec,
      })),
      ...Object.entries(this.cfg.workflows).map(([name, steps]) => ({ name, steps })),
    ];
  }
  plan(name) {
    const names = Object.hasOwn(this.cfg.workflows, name) ? this.cfg.workflows[name] : [name];
    return names.map((key) => {
      ensure(Object.hasOwn(this.cfg.commands, key), 'Unknown recipe; check project_info');
      const command = this.cfg.commands[key];
      const executable = fs.realpathSync.native(command.executable);
      ensure(
        !inside(this.cfg.root, executable) && fs.statSync(executable).isFile(),
        'Untrusted executable',
      );
      return { name: key, ...command, executable };
    });
  }
  start(name) {
    ensure(!this.cfg.readOnly, 'Read only');
    ensure(this.list().filter((j) => j.status === 'running').length < 4, 'At most four jobs can run');
    const steps = this.plan(name);
    const job = { id: uid(), name, at: now(), status: 'running', log: '', step: 0, steps: steps.length };
    this.jobs.set(job.id, job);
    if (this.jobs.size > 40) {
      const old = [...this.jobs.values()].find((j) => j.status !== 'running');
      if (old) this.jobs.delete(old.id);
    }
    job.finished = this.execute(job, steps);
    return { jobId: job.id };
  }
  async execute(job, steps) {
    const append = (data) => {
      job.log = (job.log + data).slice(-96000);
    };
    try {
      for (const step of steps) {
        if (job.cancelled) break;
        job.step++;
        append(`\n[${job.step}/${job.steps}] ${step.name}\n`);
        const child = spawn(step.executable, step.args, {
          cwd: this.cfg.root,
          env: trimmedEnv(),
          shell: false,
          windowsHide: true,
          detached: !windows,
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        job.child = child;
        const timer = setTimeout(() => {
          this.stop(job.id, 'timeout').catch((e) => append(errorText(e)));
        }, step.timeoutSec * 1000);
        for (const pipe of [child.stdout, child.stderr]) {
          const decoder = new StringDecoder('utf8');
          pipe.on('data', (chunk) => append(decoder.write(chunk)));
          pipe.on('end', () => append(decoder.end()));
        }
        try {
          job.code = await new Promise((resolve, reject) => {
            child.once('error', reject);
            child.once('close', resolve);
          });
        } finally {
          clearTimeout(timer);
          job.child = null;
        }
        if (job.code !== 0) break;
      }
      job.status = job.cancelled || (job.code === 0 ? 'passed' : 'failed');
    } catch (err) {
      append(errorText(err));
      job.status = 'failed';
    }
    job.ended = now();
  }
  get(id) {
    const job = this.jobs.get(id);
    ensure(job, 'Unknown job');
    return job;
  }
  list() {
    return [...this.jobs.values()].reverse().map(({ id, name, at, ended, status, code, step, steps }) => ({
      id,
      name,
      at,
      ended,
      status,
      code,
      step,
      steps,
    }));
  }
  async logs(id, waitSeconds = 0) {
    const job = this.get(id);
    if (waitSeconds && job.status === 'running') {
      let timer;
      try {
        await Promise.race([
          job.finished,
          new Promise((r) => {
            timer = setTimeout(r, waitSeconds * 1000);
          }),
        ]);
      } finally {
        clearTimeout(timer);
      }
    }
    return { ...this.list().find((j) => j.id === id), log: job.log.slice(-32000) };
  }
  async stop(id, reason = 'stopped') {
    const job = this.get(id);
    const child = job.child;
    if (child?.pid && child.exitCode === null && !child.signalCode) {
      job.cancelled = reason;
      if (windows) {
        const exe = path.join(process.env.SystemRoot, 'System32', 'taskkill.exe');
        try {
          await run(exe, ['/PID', String(child.pid), '/T', '/F'], { windowsHide: true, timeout: 8000 });
        } catch {
          child.kill();
        }
      } else {
        try {
          process.kill(-child.pid, 'SIGKILL');
        } catch {
          child.kill('SIGKILL');
        }
      }
    }
    return this.logs(id, 2);
  }
  async close() {
    await Promise.allSettled(
      this.list()
        .filter((j) => j.status === 'running')
        .map((j) => this.stop(j.id)),
    );
  }
}
export async function git(ws, args, allowFailure = false) {
  const env = { ...trimmedEnv(), GIT_LITERAL_PATHSPECS: '1', GIT_OPTIONAL_LOCKS: '0', GIT_PAGER: 'cat' };
  const options = {
    cwd: ws.root,
    env,
    windowsHide: true,
    timeout: 45000,
    maxBuffer: 1024 * 1024,
    encoding: 'utf8',
  };
  try {
    const { stdout } = await run(
      'git',
      [
        '--no-pager',
        '-c',
        'core.fsmonitor=false',
        '-c',
        'core.quotepath=false',
        '-c',
        'color.ui=false',
        ...args,
      ],
      options,
    );
    return stdout;
  } catch (e) {
    if (allowFailure) return null;
    throw new Error(clip(e.stderr?.trim() || 'Git command failed or output too large', 1200));
  }
}
async function repo(ws) {
  const root = (await git(ws, ['rev-parse', '--show-toplevel'])).trim();
  ensure(fs.realpathSync.native(root) === ws.root, 'Git tools require the repository root as the project');
}
const diffArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];
export async function inspectGit(ws, { action, paths = [], limit = 20, staged = false }) {
  await repo(ws);
  for (const rel of paths) {
    ensure(rel !== '.', 'Select explicit files');
    const file = ws.resolve(rel);
    ensure(!fs.existsSync(file) || fs.statSync(file).isFile(), 'Select files only');
  }
  if (action === 'branches') return clip(await git(ws, ['branch', '--list', '--no-color']), 12000);
  if (action === 'log')
    return clip(await git(ws, ['log', `-n${limit}`, '--format=%h %as %s', '--', ...paths]), 30000);
  if (action === 'diff') {
    ensure(paths.length, 'Diff requires explicit file paths');
    const tracked = (await git(ws, ['ls-files', '-z', '--', ...paths])).split('\0').filter(Boolean);
    ensure(
      tracked.every((file) => paths.includes(file)),
      'Select exact, case-sensitive file names, not directories',
    );
    return clip(await git(ws, [...diffArgs, ...(staged ? ['--cached'] : []), '--', ...paths]), 60000);
  }
  const raw = await git(ws, ['status', '--porcelain=v1', '--no-renames', '-z', '-uall', '--', ...paths]);
  const files = [];
  for (const line of raw.split('\0').filter(Boolean)) {
    const name = line.slice(3);
    try {
      ws.resolve(name);
    } catch {
      continue;
    }
    files.push({ path: name, status: line.slice(0, 2) });
    if (files.length === 500) break;
  }
  return { branch: (await git(ws, ['branch', '--show-current'])).trim(), files };
}
export async function planGit(ws, { action, branch, message, paths = [] }) {
  await repo(ws);
  const head = (await git(ws, ['rev-parse', '--verify', 'HEAD'], true))?.trim() || 'unborn';
  const current = (await git(ws, ['branch', '--show-current'])).trim();
  ensure(current, 'Detached HEAD is not supported');
  const plan = { action, current, head };
  if (action === 'commit') {
    ensure(message?.trim() && paths.length, 'Commit requires paths and a message');
    ensure(
      !(await git(ws, ['diff', '--cached', '--name-only'])).trim(),
      'Index is not empty. Handle staged work locally first.',
    );
    for (const rel of paths) ws.resolve(rel, true);
    const diff = await inspectGit(ws, { action: 'diff', paths });
    const untracked = await git(ws, ['ls-files', '--others', '--exclude-standard', '-z', '--', ...paths]);
    const added = untracked
      .split('\0')
      .filter(Boolean)
      .map((p) => ws.read(p, 1, 10000));
    ensure(
      !diff.endsWith('… [truncated]') && added.every((f) => !f.truncated),
      'Commit too large for review',
    );
    ensure(diff || added.length, 'No changes to commit');
    return { ...plan, message, paths, diff, added };
  }
  ensure(!(await git(ws, ['status', '--porcelain'])).trim(), 'A clean working tree is required');
  if (action === 'push') {
    ensure(ws.cfg.allowPush, 'Push disabled in local config');
    return { ...plan, remote: 'origin', ref: `refs/heads/${current}` };
  }
  ensure(branch && /^[A-Za-z0-9][\w.\/-]{0,100}$/.test(branch), 'Provide a valid branch');
  await git(ws, ['check-ref-format', '--branch', branch]);
  if (action === 'create') return { ...plan, branch };
  ensure(['switch', 'merge_ff'].includes(action), 'Unknown Git action');
  const target = (await git(ws, ['rev-parse', '--verify', `refs/heads/${branch}`])).trim();
  return { ...plan, branch, target };
}
export async function applyGit(ws, params, plan) {
  ensure(!ws.cfg.readOnly, 'Read only');
  ensure(
    JSON.stringify(await planGit(ws, params)) === JSON.stringify(plan),
    'Git state changed; request a new review',
  );
  if (plan.action === 'commit') {
    await git(ws, ['add', '--', ...plan.paths]);
    return await git(ws, ['commit', '--only', '-m', plan.message, '--', ...plan.paths]);
  }
  if (plan.action === 'push')
    return (await git(ws, ['push', 'origin', `${plan.head}:${plan.ref}`])) || 'Push completed';
  if (plan.action === 'merge_ff')
    return await git(ws, ['merge', '--ff-only', '--no-overwrite-ignore', plan.target]);
  return (
    (await git(ws, [
      'switch',
      '--no-overwrite-ignore',
      ...(plan.action === 'create' ? ['-c'] : ['--no-guess']),
      plan.branch,
    ])) || `Switched to ${plan.branch}`
  );
}
