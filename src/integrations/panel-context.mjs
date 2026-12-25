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

export async function panelContext(host) {
  // Prefer the foreground conversation over process-wide MCP roots, which
  // may describe a different project in a long-lived Antigravity process.
  if (installed()) {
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
        { cwd: base, env: trimmedEnv(), windowsHide: true, timeout: 6000, maxBuffer: 1024 },
      );
      const id = stdout.trim();
      if (id === 'global') return {};
      if (id === 'ambiguous') return unknown;
      if (uuid.test(id))
        return conversationWorkspace(
          id,
          path.join(os.homedir(), '.gemini', 'antigravity', 'conversation_summaries.db'),
          home,
        );
    } catch {
      // When desktop integration is unavailable, use only roots reported by the host.
    }
  }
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
