import fs from 'node:fs';
import path from 'node:path';
import { portAvailable } from './system.mjs';
import { configure, base as installation } from './config.mjs';
import os from 'node:os';
import { ensure, hash, inside, save } from './common.mjs';
import { git, inspectGit } from './jobs.mjs';
import { Conversations } from './conversations.mjs';
import { en } from '../ui/locales/en.js';

export async function baseline(ws) {
  const head = (await git(ws, ['rev-parse', '--verify', 'HEAD'], true))?.trim();
  if (!head) return { head: null, warning: en['baseline.noGit'] };
  const status = await inspectGit(ws, { action: 'status' });
  return { head, ...status, warning: en['baseline.git'] };
}
export async function planWorktree(w, params) {
  const { cfg } = w;
  ensure(!cfg.readOnly, 'Read only');
  const base = await baseline(w.ws);
  ensure(base.head, 'Git worktree requires a repository with a commit');
  const { target, adminPort, mcpPort } = params;
  ensure(
    typeof target === 'string' &&
      path.isAbsolute(target) &&
      path.resolve(target) === target &&
      !fs.existsSync(target) &&
      !inside(cfg.root, target) &&
      !inside(installation, target) &&
      !inside(path.join(os.homedir(), '.gemini'), target) &&
      !inside(cfg.storage, target),
    'Select a new absolute target outside the project, Orbit and state directory',
  );
  const parent = path.dirname(target);
  ensure(
    fs.realpathSync.native(parent) === parent && fs.statSync(parent).isDirectory(),
    'Parent must exist and be a real directory',
  );
  ensure(
    adminPort !== mcpPort &&
      [adminPort, mcpPort].every(
        (p) =>
          Number.isInteger(p) &&
          p >= 1024 &&
          p <= 65535 &&
          ![cfg.adminPort, cfg.mcpPort, ...cfg.browserOrigins.map((u) => +new URL(u).port)].includes(p),
      ),
    'Choose two distinct new ports',
  );
  ensure((await portAvailable(adminPort)) && (await portAvailable(mcpPort)), 'Target ports in use');
  ensure(
    !fs.existsSync(path.join(cfg.storage, 'profiles', hash(target).slice(0, 24) + '.json')),
    'Target already has a project profile',
  );
  ensure(
    !fs.existsSync(path.join(cfg.storage, 'data', hash(target).slice(0, 24))),
    'Use a new workspace path without existing authorizations',
  );
  const branch = w.history.branch(params, base);
  return {
    target,
    adminPort,
    mcpPort,
    base,
    branch: branch.id,
    gitBranch: `orbit-${branch.id}`,
    snapshot: branch,
    config: {
      root: target,
      adminPort,
      mcpPort,
      readOnly: true,
      allowPush: false,
      ignore: cfg.ignore,
      commands: cfg.commands,
      workflows: cfg.workflows,
    },
  };
}
export async function createWorktree(w, plan, params) {
  const next = await planWorktree(w, params);
  ensure(JSON.stringify(next.base) === JSON.stringify(plan.base), 'Git state changed; preview again');
  await git(w.ws, ['worktree', 'add', '-b', plan.gitBranch, '--', plan.target, plan.base.head]);
  const cfg = configure(plan.config, w.cfg.storage);
  ensure(cfg.root === plan.target, 'Worktree path changed');
  const filename = path.join(cfg.storage, 'profiles', `${hash(cfg.root).slice(0, 24)}.json`);
  fs.mkdirSync(path.dirname(filename), { recursive: true, mode: 0o700 });
  ensure(!fs.existsSync(filename), 'Existing profile: review the new worktree manually');
  save(filename, plan.config);
  new Conversations(cfg).retain(plan.snapshot);
  return {
    workspace: cfg.root,
    projectId: cfg.projectId,
    filename,
    adminPort: cfg.adminPort,
    mcpPort: cfg.mcpPort,
    branch: plan.branch,
    readOnly: true,
  };
}
