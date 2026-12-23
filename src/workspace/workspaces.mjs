import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { base, projectLocation } from '../startup/config.mjs';
import { Workbench } from '../workbench.mjs';
import { ensure, inside, lockWorkspace, trimmedEnv } from '../common.mjs';
import { translator } from '../../shared/i18n/index.js';

// Run the picker on the local desktop, not in the sandboxed App. No
// command, path or executable is supplied by the iframe or the MCP caller.
export async function pickFolder(locale, signal) {
  const unavailable = 'Could not open the Windows folder picker. Try again from the desktop.';
  ensure(process.platform === 'win32', unavailable);
  const t = translator(locale);
  const labels = {
    title: t('pickFolderTitle'),
    path: t('workspacePath'),
    placeholder: t('workspacePlaceholder'),
    browse: t('browseFolder'),
    cancel: t('cancel'),
    next: t('confirmInPanel'),
    absolute: t('error.absoluteWorkspace'),
    local: t('error.localFolder'),
    file: t('error.directory'),
    missing: t('error.folderMissing'),
    found: t('folderFound'),
  };
  try {
    const { stdout } = await promisify(execFile)(
      path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      [
        '-NoLogo',
        '-NoProfile',
        '-NonInteractive',
        '-STA',
        '-File',
        path.join(base, 'platform', 'windows', 'folder.ps1'),
      ],
      {
        cwd: base,
        windowsHide: true,
        env: { ...trimmedEnv(), ORBIT_PICK_LABELS: JSON.stringify(labels) },
        signal,
        timeout: 300000,
      },
    );
    return stdout || null;
  } catch (error) {
    if (error.killed || signal.aborted) return null;
    throw new Error(unavailable);
  }
}

function locationFor(cfg, folder) {
  ensure(typeof folder === 'string' && path.isAbsolute(folder), 'Select an absolute workspace path');
  const location = projectLocation(folder, cfg.storage, cfg.filename);
  ensure(location.root !== cfg.root, 'Workspace already selected');
  return location;
}

function workspaceChoice({ root, projectId }) {
  const choice = { root, projectId };
  if (inside(root, base) || inside(base, root)) choice.overlapsOrbit = true;
  return choice;
}

export function workspaceFolder(cfg, folder) {
  try {
    return workspaceChoice(locationFor(cfg, folder));
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code))
      throw new Error('Folder not found or inaccessible. Check the path.');
    throw error;
  }
}

// The listener, Funnel, OAuth issuer and credentials belong to the service.
// Only project state and the filesystem lock follow a confirmed folder change.
export class Workspaces {
  constructor(auth, panel, startup) {
    this.auth = auth;
    this.panel = panel;
    this.startup = startup;
    this.visited = new Map();
  }
  list(embedded) {
    const current = this.auth.w.cfg.projectId;
    return [...this.visited.values()].filter(
      ({ projectId }) =>
        projectId !== current && (!embedded || this.panel.control?.folders?.has(projectId)),
    );
  }
  async open(folder, expectedMode, verify = () => {}, seed) {
    const { auth, panel, startup } = this;
    const previous = auth.w;
    const check = () => {
      ensure(!startup.controller.signal.aborted && previous === auth.w, 'Workspace root changed');
      verify();
      ensure(expectedMode, 'Permissions changed; request a new review');
      previous.permissions.evaluate({ expectedMode });
      ensure(
        !previous.busy &&
          !previous.jobs.list().some((j) => j.status === 'running') &&
          ![...previous.reviews.values()].some((r) => r.status === 'running'),
        'Stop active tasks before switching workspaces',
      );
      const target = locationFor(previous.cfg, folder.root);
      ensure(
        target.root === folder.root && target.projectId === folder.projectId,
        'Workspace root changed',
      );
      return target;
    };
    const checked = check();
    // Keep the launch profile locked until the service exits, even while it
    // is serving another directory. Never take over a second live service.
    const original = folder.projectId === auth.cfg.projectId;
    const lock = original ? undefined : await lockWorkspace(folder.root);
    let next;
    try {
      const location = lock ? check() : checked;
      fs.mkdirSync(location.state, { recursive: true, mode: 0o700 });
      next = new Workbench(original ? auth.cfg : { ...auth.cfg, ...location, browserOrigins: [] });
      next.permissions.evaluate({ expectedMode });
      this.panel = panel.changeWorkspace(next, seed);
    } catch (error) {
      lock?.close();
      await next?.close();
      throw error;
    }
    const oldLock = this.lock;
    this.lock = lock;
    this.visited.set(previous.cfg.projectId, workspaceChoice(previous.cfg));
    startup.tickets.clear();
    auth.changeWorkspace(next);
    try {
      await previous.close();
    } finally {
      oldLock?.close();
    }
    return { projectId: next.cfg.projectId };
  }
}
