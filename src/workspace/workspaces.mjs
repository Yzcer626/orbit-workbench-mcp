import fs from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { base, configure, projectLocation } from '../startup/config.mjs';
import { Workbench } from '../workbench.mjs';
import { ensure, inside, load, loadSafe, lockWorkspace, save, systemExe, trimmedEnv } from '../common.mjs';
import { translator } from '../../shared/i18n/index.js';

// Run the picker on the local desktop, not in the sandboxed App. No
// command, path or executable is supplied by the iframe or the MCP caller.
export async function pickFolder(locale, signal, { direct = false, initial = '' } = {}) {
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
  const env = { ...trimmedEnv(), ORBIT_PICK_LABELS: JSON.stringify(labels) };
  if (direct) env.ORBIT_PICK_DIRECT = '1';
  const candidate = typeof initial === 'string' ? initial.trim().replace(/^"(.*)"$/, '$1') : '';
  if (candidate && !/^[\\/]{2}/.test(candidate)) env.ORBIT_PICK_INITIAL = candidate;
  try {
    const { stdout } = await promisify(execFile)(
      systemExe('System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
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
        env,
        signal,
        timeout: 300000,
      },
    );
    return stdout || null;
  } catch (error) {
    if (error.killed || signal?.aborted) return null;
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

const maxRecent = 20;

// The listener, Funnel, OAuth issuer and credentials belong to the service.
// Only project state and the filesystem lock follow a confirmed folder change.
export class Workspaces {
  constructor(auth, panel, startup, { initialFollow = false } = {}) {
    this.auth = auth;
    this.panel = panel;
    this.startup = startup;
    this.initialFollow = initialFollow;
    this.file = path.join(auth.cfg.storage, 'workspaces.json');
    this.visited = new Map();
    this.loadHistory();
    this.remember(auth.w.cfg);
  }
  loadHistory() {
    const candidates = [];
    const saved = loadSafe(this.file, []);
    if (Array.isArray(saved)) {
      for (const entry of saved) {
        if (typeof entry === 'string') candidates.push(entry);
        else if (typeof entry?.root === 'string') candidates.push(entry.root);
      }
    }
    const profilesDir = path.join(this.auth.cfg.storage, 'profiles');
    if (fs.existsSync(profilesDir)) {
      let names = [];
      try {
        names = fs.readdirSync(profilesDir);
      } catch {
        names = [];
      }
      for (const name of names) {
        if (!name.endsWith('.json')) continue;
        try {
          const profile = load(path.join(profilesDir, name), null);
          if (typeof profile?.root === 'string') candidates.push(profile.root);
        } catch {
          // Ignore individual corrupt profile files when seeding workspace history.
        }
      }
    }
    for (const root of candidates) {
      if (this.visited.size >= maxRecent) break;
      try {
        const location = projectLocation(root, this.auth.cfg.storage, this.auth.cfg.filename);
        if (!this.visited.has(location.projectId))
          this.visited.set(location.projectId, workspaceChoice(location));
      } catch {
        // Skip deleted, moved or disallowed folders from persisted history.
      }
    }
  }
  remember(cfg, { persist = true } = {}) {
    const choice = workspaceChoice(cfg);
    const ordered = [[choice.projectId, choice]];
    for (const [id, item] of this.visited) {
      if (id !== choice.projectId && ordered.length < maxRecent) ordered.push([id, item]);
    }
    this.visited = new Map(ordered);
    if (!persist) return;
    try {
      save(
        this.file,
        ordered.map(([, item]) => item.root),
      );
    } catch {
      // History persistence is best-effort and must not block workspace operations.
    }
  }
  list() {
    const items = [];
    for (const [id, item] of this.visited) {
      if (id === this.auth.w.cfg.projectId) continue;
      try {
        const location = projectLocation(item.root, this.auth.cfg.storage, this.auth.cfg.filename);
        if (location.projectId === id) items.push(workspaceChoice(location));
      } catch {
        // Skip folders that were removed, moved or became inaccessible.
      }
    }
    return items;
  }
  ensureIdle() {
    const current = this.auth.w;
    ensure(
      !current.busy &&
        !current.jobs.list().some((j) => j.status === 'running') &&
        ![...current.reviews.values()].some((r) => r.status === 'running'),
      'Stop active tasks before switching workspaces',
    );
  }
  async open(folder, expectedMode, verify = () => {}) {
    const { auth, panel, startup } = this;
    const previous = auth.w;
    const check = () => {
      ensure(!startup.controller.signal.aborted && previous === auth.w, 'Workspace root changed');
      verify();
      ensure(expectedMode, 'Permissions changed; request a new review');
      previous.permissions.evaluate({ expectedMode });
      this.ensureIdle();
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
      let nextCfg = auth.cfg;
      if (!original) {
        let ignore = [];
        let browserOrigins = [];
        const profileFile = path.join(auth.cfg.storage, 'profiles', `${location.projectId}.json`);
        if (fs.existsSync(profileFile)) {
          try {
            const parsed = configure(load(profileFile), auth.cfg.storage, profileFile);
            if (parsed.root === location.root) {
              ignore = parsed.ignore;
              browserOrigins = parsed.browserOrigins;
            }
          } catch {
            /* Fall back to empty defaults when saved profile is unreadable. */
          }
        }
        nextCfg = { ...auth.cfg, ...location, ignore, browserOrigins };
      }
      next = new Workbench(nextCfg);
      next.permissions.evaluate({ expectedMode });
      this.panel = panel.changeWorkspace(next);
    } catch (error) {
      lock?.close();
      await next?.close();
      throw error;
    }
    const oldLock = this.lock;
    this.lock = lock;
    this.initialFollow = false;
    this.remember(previous.cfg, { persist: false });
    this.remember(next.cfg);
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
