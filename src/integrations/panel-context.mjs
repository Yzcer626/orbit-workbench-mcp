import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { installed } from '../startup/startup.mjs';
import { base, home, projectState } from '../startup/config.mjs';
import { ensure, hash, load, trimmedEnv } from '../common.mjs';

const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
const unknown = { issue: 'panelUnknownWorkspace' };

function folder(dir, storage) {
  ensure(path.isAbsolute(dir) && (process.platform !== 'win32' || /^[a-z]:[\\/]/i.test(dir)), 'Not local');
  const root = fs.realpathSync.native(dir);
  ensure(fs.statSync(root).isDirectory(), 'Not a folder');
  return { root, projectId: path.basename(projectState(storage, root)) };
}
function singleRoot(uris, storage) {
  if (!Array.isArray(uris) || uris.length !== 1 || typeof uris[0] !== 'string') return unknown;
  const url = new URL(uris[0]);
  if (url.protocol !== 'file:' || url.host || url.search || url.hash) return unknown;
  return folder(fileURLToPath(url), storage);
}

// Only look up this conversation's workspace metadata. Never open transcripts,
// enumerate other conversations or depend on the last background invocation.
export async function conversationWorkspace(id, database, storage) {
  if (!uuid.test(id)) return unknown;
  const native = id.slice(0, 8);
  let row;
  try {
    if (fs.existsSync(database)) {
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(database, { readOnly: true });
      try {
        db.exec('PRAGMA trusted_schema=OFF');
        row = db
          .prepare('SELECT workspace_uris FROM conversation_summaries WHERE conversation_id = ?')
          .get(id);
      } finally {
        db.close();
      }
    }
  } catch {
    // The local index can be busy or unavailable on older App versions.
  }
  try {
    if (row?.workspace_uris) {
      const value = singleRoot(JSON.parse(row.workspace_uris), storage);
      return value.root ? { ...value, native } : unknown;
    }
    const hint = load(path.join(storage, 'panel-activity.json'), {});
    const age = Date.now() - hint.at;
    if (hint.id === hash(id.toLowerCase()) && age >= 0 && age < 300000) {
      const value = folder(hint.root, storage);
      if (value.root === hint.root) return { ...value, native };
    }
  } catch {}
  return unknown;
}

const projectCache = new Map();

// Resolve a home-screen project picker name to its local folder only when it
// matches one unique directory across Orbit history and Antigravity's index.
export async function projectWorkspace(name, database, storage) {
  if (typeof name !== 'string' || !name.trim() || /[\\/]/.test(name)) return unknown;
  const target = process.platform === 'win32' ? name.toLowerCase() : name;
  const cacheKey = `${storage}\0${database}\0${target}`;
  const cached = projectCache.get(cacheKey);
  if (cached && Date.now() - cached.at < 3000) return cached.value;
  const matches = new Map();
  const consider = (dir) => {
    const rawBase = path.basename(dir.replace(/[\\/]+$/, ''));
    if ((process.platform === 'win32' ? rawBase.toLowerCase() : rawBase) !== target) return;
    try {
      const value = folder(dir, storage);
      const baseName = path.basename(value.root);
      if ((process.platform === 'win32' ? baseName.toLowerCase() : baseName) === target)
        matches.set(value.projectId, value);
    } catch {
      // Ignore deleted or inaccessible folders.
    }
  };
  let saved = [];
  try {
    saved = load(path.join(storage, 'workspaces.json'), []);
  } catch {
    // Ignore corrupt workspace history file.
  }
  if (Array.isArray(saved)) {
    for (const entry of saved) {
      if (typeof entry === 'string') consider(entry);
      else if (typeof entry?.root === 'string') consider(entry.root);
    }
  }
  const profilesDir = path.join(storage, 'profiles');
  if (fs.existsSync(profilesDir)) {
    let files = [];
    try {
      files = fs.readdirSync(profilesDir);
    } catch {
      files = [];
    }
    for (const file of files) {
      if (!file.endsWith('.json')) continue;
      try {
        const profile = load(path.join(profilesDir, file), null);
        if (typeof profile?.root === 'string') consider(profile.root);
      } catch {
        // Ignore individual corrupt profile files.
      }
    }
  }
  try {
    if (fs.existsSync(database)) {
      const { DatabaseSync } = await import('node:sqlite');
      const db = new DatabaseSync(database, { readOnly: true });
      try {
        db.exec('PRAGMA trusted_schema=OFF');
        const rows = db
          .prepare('SELECT DISTINCT workspace_uris FROM conversation_summaries WHERE workspace_uris != ?')
          .all('');
        for (const row of rows) {
          try {
            const value = singleRoot(JSON.parse(row.workspace_uris), storage);
            if (value.root) consider(value.root);
          } catch {}
        }
      } finally {
        db.close();
      }
    }
  } catch {
    // The local index can be busy or unavailable on older App versions.
  }
  const result = matches.size === 1 ? [...matches.values()][0] : unknown;
  if (projectCache.size >= 32) projectCache.clear();
  projectCache.set(cacheKey, { at: Date.now(), value: result });
  return result;
}

export async function detectAntigravityWorkspace(storage = home) {
  if (!installed()) return null;
  try {
    const { stdout } = await promisify(execFile)(
      path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe'),
      [
        '-NoProfile',
        '-NonInteractive',
        '-File',
        path.join(base, 'platform/windows/antigravity.ps1'),
        '-PanelContext',
      ],
      { cwd: base, env: trimmedEnv(), windowsHide: true, timeout: 6000, maxBuffer: 8192 },
    );
    const id = stdout.trim();
    const database = path.join(os.homedir(), '.gemini', 'antigravity', 'conversation_summaries.db');
    if (id === 'global') return {};
    if (id === 'ambiguous') return unknown;
    if (id.startsWith('project:')) return projectWorkspace(id.slice('project:'.length), database, storage);
    if (uuid.test(id)) return conversationWorkspace(id, database, storage);
  } catch {
    // When desktop integration is unavailable, fall back to host-reported roots or default workspace.
  }
  return null;
}

export async function panelContext(host) {
  // Prefer the foreground conversation over process-wide MCP roots, which
  // may describe a different project in a long-lived Antigravity process.
  const desktop = await detectAntigravityWorkspace(home);
  if (desktop) return desktop;
  if (host.getClientCapabilities()?.roots) {
    try {
      const { roots } = await host.listRoots({}, { timeout: 2500 });
      return roots.length
        ? singleRoot(
            roots.map((r) => r.uri),
            home,
          )
        : {};
    } catch {}
  }
  return unknown;
}
