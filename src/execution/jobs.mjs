import { spawn, execFile } from 'node:child_process';
import { StringDecoder } from 'node:string_decoder';
import { z } from 'zod';
import { Permissions, isolatedMode } from '../permissions.mjs';
import { TerminalSandbox } from './sandbox.mjs';
import { translator } from '../../shared/i18n/index.js';
import { promisify } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { clip, ensure, errorText, now, systemExe, trimmedEnv, uid } from '../common.mjs';

const windows = process.platform === 'win32';
const run = promisify(execFile);
// One command line per request. Never hide controls or directional overrides in the approval UI.
export const commandLine = z
  .string()
  .min(1)
  .max(8000)
  .regex(/^[^\u0000-\u001f\u007f-\u009f\u2028-\u202e\u2066-\u2069]+$/)
  .refine((text) => text.trim().length > 0 && text.isWellFormed(), 'Provide a single command line');
export const jobInput = z.strictObject({
  command: commandLine,
  timeoutSec: z.number().int().min(1).max(14400).default(180),
  grantId: z.string().uuid().optional(),
});
export const commandShell = windows ? 'cmd.exe' : '/bin/sh';
// Keep arguments out of persistent events, conversation evidence and shared status summaries.
export function commandName(command) {
  return /^\s*([a-zA-Z0-9_][a-zA-Z0-9_.-]{0,63})(?=\s|$)/.exec(command)?.[1] || commandShell;
}
function shellInvocation(command) {
  return windows
    ? {
        executable: systemExe('System32', 'cmd.exe'),
        args: ['/d', '/s', '/c', `"${command}"`],
      }
    : { executable: '/bin/sh', args: ['-c', command] };
}

// Mark only Orbit's own lines. A command can print identical text and it must remain verbatim.
function renderLog(job, locale) {
  if (!locale) return job.log;
  const t = translator(locale);
  const offset = job.logLength - job.log.length;
  let result = '',
    cursor = 0;
  for (const { start, end, decision, error } of job.markers) {
    if (end <= offset) continue;
    result += job.log.slice(cursor, Math.max(0, start - offset));
    result += decision
      ? [
          t.value('mode', decision.mode),
          t.value('scope', decision.source),
          t.message(decision.reason),
        ].join(' · ') + '\n'
      : t.message(error);
    cursor = end - offset;
  }
  return result + job.log.slice(cursor);
}
export class Jobs {
  constructor(cfg, gate, sandbox = new TerminalSandbox(cfg)) {
    this.gate = gate;
    this.cfg = cfg;
    this.sandbox = sandbox;
    this.jobs = new Map();
    this.starting = 0;
  }
  async start({ command, timeoutSec }, { session, branch, decision, parent, cwd, grantId }) {
    ensure(
      this.list().filter((j) => j.status === 'running').length + this.starting < 4,
      'At most four jobs can run',
    );
    this.starting++;
    let job;
    let invocation;
    try {
      const sandboxed = isolatedMode(decision.mode);
      const network = decision.mode === 'workspace';
      if (sandboxed) {
        const ok = this.sandbox.probeAsync
          ? await this.sandbox.probeAsync({ network })
          : this.sandbox.probe({ network });
        ensure(ok, 'Terminal sandbox is unavailable');
        const spec = { executable: '/bin/sh', args: ['-c', command] };
        invocation = this.sandbox.wrapAsync
          ? await this.sandbox.wrapAsync(spec, { network })
          : this.sandbox.wrap(spec, { network });
      } else invocation = shellInvocation(command);
      // Do not run an already prepared invocation under a different policy.
      this.gate.authorize(session, decision.mode, grantId);
      job = {
        id: uid(),
        name: commandName(command),
        command,
        session,
        branch,
        parent,
        ...(grantId ? { grantId } : {}),
        cwd: cwd || this.cfg.root,
        decision: { ...decision, sandboxed },
        at: now(),
        status: 'running',
        log: '',
        logLength: 0,
        markers: [],
      };
      this.jobs.set(job.id, job);
    } finally {
      this.starting--;
    }
    if (this.jobs.size > 40) {
      const old = [...this.jobs.values()].find((j) => j.status !== 'running');
      if (old) this.jobs.delete(old.id);
    }
    job.finished = this.execute(job, invocation, timeoutSec);
    return { jobId: job.id };
  }
  async execute(job, { executable, args }, timeoutSec) {
    const append = (data, marker) => {
      if (marker) job.markers.push({ start: job.logLength, end: job.logLength + data.length, ...marker });
      job.logLength += data.length;
      job.log = (job.log + data).slice(-96000);
    };
    try {
      const { mode, source, reason } = job.decision;
      append(mode + ' · ' + source + ' · ' + reason + '\n', { decision: job.decision });
      const child = spawn(executable, args, {
        windowsVerbatimArguments: windows && !job.decision.sandboxed,
        cwd: job.cwd || this.cfg.root,
        env: trimmedEnv({ network: job.decision.mode !== 'sandbox' }),
        shell: false,
        windowsHide: true,
        detached: !windows,
        stdio: ['ignore', 'pipe', 'pipe'],
      });
      job.child = child;
      const timer = setTimeout(() => {
        this.stop(job.id, 'timeout').catch((e) => append(errorText(e)));
      }, timeoutSec * 1000);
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
      job.status = job.cancelled || (job.code === 0 ? 'passed' : 'failed');
    } catch (err) {
      const error = errorText(err);
      append(error, { error });
      job.status = job.cancelled || 'failed';
    }
    job.ended = now();
    this.gate.finish(job);
  }
  get(id) {
    const job = this.jobs.get(id);
    ensure(job, 'Unknown job');
    return job;
  }
  list(local = false) {
    return [...this.jobs.values()]
      .reverse()
      .map(({ id, name, command, cwd, at, ended, status, code, session, decision, grantId }) => ({
        id,
        name,
        at,
        ended,
        status,
        code,
        session,
        decision,
        ...(grantId ? { grantId } : {}),
        ...(local && { command, cwd, shell: decision.sandboxed ? '/bin/sh' : commandShell }),
      }));
  }
  async wait(job, waitSeconds) {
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
  }
  async logs(id, waitSeconds = 0, locale) {
    const job = this.get(id);
    await this.wait(job, waitSeconds);
    return { ...this.list().find((j) => j.id === id), log: renderLog(job, locale).slice(-32000) };
  }
  async stop(id, reason = 'stopped') {
    const job = this.get(id);
    const child = job.child;
    if (child?.pid && child.exitCode === null && !child.signalCode) {
      job.cancelled = reason;
      if (windows) {
        const exe = systemExe('System32', 'taskkill.exe');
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
  async stopByGrant(grantId, reason = 'revoked') {
    await Promise.allSettled(
      [...this.jobs.values()]
        .filter((j) => j.status === 'running' && j.grantId === grantId)
        .map((j) => this.stop(j.id, reason)),
    );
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
  const policy = new Permissions(ws.cfg);
  const { mode } = policy.evaluate({
    expectedMode: ws.expectedMode,
    external: ['push', 'worktree'].includes(args[0]),
  });
  const network = mode !== 'sandbox';
  const env = {
    ...trimmedEnv({ network }),
    GIT_LITERAL_PATHSPECS: '1',
    GIT_OPTIONAL_LOCKS: '0',
    GIT_PAGER: 'cat',
  };
  const options = {
    cwd: ws.root,
    env,
    windowsHide: true,
    timeout: 45000,
    maxBuffer: 1024 * 1024,
    encoding: 'utf8',
  };
  const argv = [
    '--no-pager',
    '-c',
    'core.fsmonitor=false',
    '-c',
    'core.quotepath=false',
    '-c',
    'color.ui=false',
    ...args,
  ];
  const isolate = mode === 'sandbox' || (mode === 'workspace' && args[0] !== 'worktree');
  let invocation = { executable: 'git', args: argv };
  if (isolate) {
    const isolation = new TerminalSandbox(ws.cfg);
    ensure(await isolation.probeAsync({ network }), 'Terminal sandbox is unavailable');
    invocation = await isolation.wrapAsync({ executable: '/usr/bin/git', args: argv }, { network });
  }
  policy.evaluate({ expectedMode: mode });
  try {
    const { stdout } = await run(invocation.executable, invocation.args, options);
    return stdout;
  } catch (e) {
    if (allowFailure) return null;
    throw new Error(clip(e.stderr?.trim() || 'Git command failed or output too large', 1200));
  }
}
async function repo(ws) {
  const root = (await git(ws, ['rev-parse', '--show-toplevel'])).trim();
  ensure(
    isolatedMode(ws.expectedMode) ? root === '/workspace' : fs.realpathSync.native(root) === ws.root,
    'Git tools require the repository root as the project',
  );
}
const diffArgs = ['diff', '--no-ext-diff', '--no-textconv', '--no-renames'];
export async function inspectGit(ws, { action, paths = [], limit = 20, staged = false }) {
  if (!ws.expectedMode)
    ws = Object.assign(Object.create(ws), { expectedMode: new Permissions(ws.cfg).resolve().mode });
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
