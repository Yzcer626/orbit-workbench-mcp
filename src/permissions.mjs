import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ensure, hash, inside, load, save } from './common.mjs';
import { TerminalSandbox } from './sandbox.mjs';
import { en } from '../ui/locales/en.js';

export const modes = ['review', 'auto', 'turbo'];
const preset = z.enum(modes);
const rule = z.strictObject({
  effect: z.enum(['deny', 'ask', 'allow']),
  name: z.string(),
  args: z.array(z.string()).optional(),
  argumentDigest: z
    .string()
    .regex(/^[a-f0-9]{64}$/)
    .optional(),
});
const settings = z.strictObject({
  mode: preset.nullable().default(null),
  rules: z.array(rule).max(150).default([]),
  trust: z.record(z.string(), z.string()).default({}),
  autoLost: z.boolean().default(false),
});
const fingerprint = (value) => hash(JSON.stringify(value));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sensitive = /token|passw(?:or)?d|api[-_]?key|secret|auth(?:orization)?|cookie/i;
export function safeArgs(args) {
  return args.map((arg, i) =>
    sensitive.test(arg) || sensitive.test(args[i - 1] || '') ? '[redacted]' : arg,
  );
}

// For fixed argv bind trust to the executable, direct script files, manifests,
// npm lifecycle scripts and any additional inputs declared by the operator.
const binaries = new Map();
function binaryVersion(file) {
  const { ino, ctimeMs, size, mtimeMs } = fs.statSync(file);
  const stamp = [ino, ctimeMs, size, mtimeMs].join(':');
  if (binaries.get(file)?.stamp !== stamp) {
    const digest = createHash('sha256'),
      buffer = Buffer.allocUnsafe(65536),
      fd = fs.openSync(file, 'r');
    try {
      for (let n; (n = fs.readSync(fd, buffer)) > 0;) digest.update(buffer.subarray(0, n));
    } finally {
      fs.closeSync(fd);
    }
    if (binaries.size >= 512) binaries.clear();
    binaries.set(file, { stamp, value: digest.digest('hex') });
  }
  return binaries.get(file).value;
}
export function signature(cfg, step) {
  const { root } = cfg;
  const files = new Set(['package.json', 'package-lock.json', ...step.inputs]);
  const add = (arg, configured = false) => {
    if (!arg || arg.includes('\0') || arg.length > 480) return;
    const name = arg.replace(/^--[\w-]+=/, '');
    const file = path.resolve(root, name);
    if (inside(root, file)) files.add(path.relative(root, file));
    else if (configured && path.isAbsolute(name) && /\.(?:[cm]?js|py|ps1|sh)$/i.test(name)) files.add(name);
  };
  step.args.forEach((arg) => add(arg, true));
  const pkg = path.join(root, 'package.json');
  if (fs.lstatSync(pkg, { throwIfNoEntry: false })?.isFile() && fs.statSync(pkg).size < 2e6) {
    let scripts;
    try {
      scripts = load(pkg, {}).scripts;
    } catch {
      /* invalid manifest itself is still fingerprinted */
    }
    for (const script of Object.values(scripts || {}))
      if (typeof script === 'string') script.split(/[\s'";&|]+/).forEach((arg) => add(arg));
  }
  ensure(files.size <= 256, 'Too many command inputs');
  const inputs = [];
  for (const name of files) {
    const file = path.resolve(root, name);
    if (step.inputs.includes(name))
      ensure(inside(root, file), 'Command inputs must be inside the workspace');
    const info = fs.lstatSync(file, { throwIfNoEntry: false });
    if (!info || info.isDirectory()) {
      ensure(!step.inputs.includes(name), 'Missing declared command input');
      continue;
    }
    ensure(
      info.isFile() && (!inside(root, file) || inside(root, fs.realpathSync.native(file))),
      'Unsafe command input',
    );
    inputs.push([name, binaryVersion(file)]);
  }
  return fingerprint([root, step, binaryVersion(step.executable), inputs, cfg.workflows]);
}
export class Permissions {
  constructor(cfg, jobs, sandbox = new TerminalSandbox(cfg)) {
    this.cfg = cfg;
    this.jobs = jobs;
    this.sandbox = sandbox;
    this.globalFile = path.join(cfg.storage, 'permissions.json');
    this.file = path.join(cfg.state, 'permissions.json');
    this.project = settings.parse(load(this.file, {}));
    this.overrides = new Map();
    this.check();
  }
  get global() {
    return preset.parse(load(this.globalFile, 'review'));
  }
  persist(next) {
    const value = settings.parse(next);
    save(this.file, value);
    this.project = value;
  }
  check() {
    try {
      this.available = this.sandbox.probe() === true;
    } catch {
      this.available = false;
    }
    if (
      !this.available &&
      !this.project.autoLost &&
      [this.project.mode ?? this.global, ...this.overrides.values()].includes('auto')
    )
      this.persist({ ...this.project, autoLost: true });
  }
  forget(session) {
    this.overrides.delete(session);
  }
  scope() {
    const commands = Object.keys(this.cfg.commands).map((name) => {
      try {
        const [step] = this.jobs.plan(name);
        const digest = signature(this.cfg, step);
        return { ...step, args: safeArgs(step.args), digest, trusted: this.project.trust[name] === digest };
      } catch (e) {
        return { name, error: e.message, trusted: false };
      }
    });
    return {
      commands,
      digest: fingerprint([this.cfg.root, commands.map((c) => [c.name, c.digest]), this.cfg.workflows]),
    };
  }
  resolve(session) {
    const global = this.global,
      project = this.project.mode,
      defaultMode = project ?? global;
    const override = this.overrides.get(session) ?? null;
    const requested = override ?? defaultMode;
    let reason = '';
    if (this.cfg.readOnly) reason = en['reason.readOnly'];
    else if (requested === 'auto' && (!this.available || this.project.autoLost))
      reason = en['reason.sandboxLost'];
    else if (requested === 'turbo' && !Object.keys(this.project.trust).length)
      reason = en['reason.noTrust'];
    const source = project ? 'project' : 'global';
    return {
      session,
      global,
      project,
      defaultMode,
      source,
      override,
      requested,
      mode: reason ? 'review' : requested,
      reason,
      effectiveSource: override ? 'session' : source,
      sandbox: this.available,
      exceptions: this.project.rules.length,
    };
  }
  update({ scope, mode, session, rules, confirm, commands }) {
    this.check();
    if (scope === 'rules') {
      const parsed = z.array(rule).max(150).parse(rules);
      for (const r of parsed) {
        this.jobs.plan(r.name);
        const configured = this.cfg.commands[r.name]?.args;
        if (r.args) {
          ensure(same(r.args, configured), 'Only the exact configured arguments are allowed');
          r.argumentDigest = fingerprint(configured);
          delete r.args;
        } else if (configured && !r.argumentDigest) r.argumentDigest = fingerprint(configured);
        if (r.argumentDigest && r.effect !== 'deny')
          ensure(
            configured && r.argumentDigest === fingerprint(configured),
            'Command arguments changed. Remove stale exception first.',
          );
      }
      this.persist({ ...this.project, rules: parsed });
      return;
    }
    if (scope === 'untrust') {
      this.persist({ ...this.project, trust: {} });
      return;
    }
    ensure(['session', 'global', 'project', 'trust'].includes(scope), 'Unknown permission scope');
    if (scope !== 'trust') {
      if (mode !== null || scope === 'global') preset.parse(mode);
      if (mode === 'auto') ensure(this.available, 'Terminal sandbox is unavailable');
    }
    const target = mode ?? (scope === 'project' ? this.global : (this.project.mode ?? this.global));
    const trust = scope === 'trust' || (target === 'turbo' && confirm);
    let next = { ...this.project };
    if (trust) {
      ensure(!this.cfg.readOnly, 'Read only');
      const current = this.scope();
      ensure(confirm === current.digest, 'Review the current project and command scope again');
      ensure(Array.isArray(commands) && commands.length, 'Select at least one trusted command');
      next.trust = Object.fromEntries(
        commands.map((name) => {
          const item = current.commands.find((c) => c.name === name);
          ensure(item?.digest, 'Cannot trust unavailable commands');
          return [name, item.digest];
        }),
      );
    }
    if (
      mode === 'auto' ||
      (scope === 'session' && mode === null && this.available && (next.mode ?? this.global) === 'auto')
    )
      next.autoLost = false;
    if (scope === 'project') next.mode = mode;
    if (scope === 'session') ensure(session, 'Select a paired session');
    this.persist(next);
    if (scope === 'global') save(this.globalFile, mode);
    if (scope === 'session') {
      if (mode === null || mode === (next.mode ?? this.global)) this.forget(session);
      else this.overrides.set(session, mode);
    }
  }
  evaluate(session, name, index) {
    ensure(!this.cfg.readOnly, 'Read only');
    ensure(fs.realpathSync.native(this.cfg.root) === this.cfg.root, 'Workspace root changed');
    this.check();
    const plan = this.jobs.plan(name),
      step = plan[index];
    ensure(step, 'Missing workflow step');
    const effective = this.resolve(session);
    const { mode, effectiveSource: source } = effective;
    const rules = this.project.rules.filter(
      (r) =>
        (r.name === name || r.name === step.name) &&
        (r.effect === 'deny' ||
          ((!r.args || same(r.args, step.args)) &&
            (!r.argumentDigest || r.argumentDigest === fingerprint(step.args)))),
    );
    const match = ['deny', 'ask', 'allow']
      .map((effect) => rules.find((r) => r.effect === effect))
      .find(Boolean);
    ensure(
      !/^git(?:\.exe)?$/i.test(path.basename(step.executable)),
      'Use git_inspect or a separately reviewed git_change instead',
    );
    const digest = signature(this.cfg, step);
    const sandboxed = this.available && !step.outside && !effective.reason && mode !== 'turbo';
    let action = 'ask',
      reason = effective.reason || en['reason.review'];
    if (match?.effect === 'deny') action = 'deny';
    else if (match?.effect !== 'ask' && !effective.reason) {
      if (sandboxed) {
        action = 'run';
        reason = en['reason.isolated'];
      } else if (mode === 'turbo' && this.project.trust[step.name] === digest) {
        action = 'run';
        reason = en['reason.trusted'];
      } else if (mode === 'turbo') reason = en['reason.changed'];
      // Only a fixed, side-effect-free runtime query is eligible outside isolation in Auto.
      else if (
        mode === 'auto' &&
        match?.effect === 'allow' &&
        step.executable === fs.realpathSync.native(process.execPath) &&
        same(step.args, ['--version'])
      ) {
        action = 'run';
        reason = en['reason.runtime'];
      }
    }
    if (match) reason = `${match.effect.toUpperCase()} · ${match.name} / ${reason}`;
    const key = fingerprint([name, index, plan, digest, sandboxed]);
    return { step, key, sandboxed, action, reason, mode, source, session, recipe: name, index };
  }
}
