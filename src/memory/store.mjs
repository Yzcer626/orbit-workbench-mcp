import fs from 'node:fs';
import path from 'node:path';
import { atomic, ensure, hash, loadSafe, now, removeIfExists, save, uid } from '../common.mjs';

export const MAX_MEMORY_CHARS = 4000;
export const MAX_MEMORY_SNAPSHOTS = 3;
const MAX_ACTIVE_NOTES = 100;
const MAX_NOTE_BODY = 32000;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function redactSecrets(text) {
  return text
    .replace(
      /-----BEGIN [^\n-]*PRIVATE KEY-----[\s\S]*?-----END [^\n-]*PRIVATE KEY-----/gi,
      '[private key removed]',
    )
    .replace(
      /\b(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9_]{20,}|github_pat_[A-Za-z0-9_]{20,}|AIza[0-9A-Za-z_-]{30,})\b/g,
      '[redacted]',
    )
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/\b(bearer\s+)[A-Za-z0-9._~+/=-]{16,}/gi, '$1[redacted]')
    .replace(
      /\b((?:api[_-]?key|password|passwd|secret|access[_-]?token|refresh[_-]?token|token|cookie)\s*[:=]\s*["']?)[^\s"'&;,\n]{6,}/gi,
      '$1[redacted]',
    )
    .replace(/(#(?:key|token|access_token)=)[^\s&]+/gi, '$1[redacted]');
}

function emptyMemory() {
  return {
    body: '',
    version: hash(''),
    at: null,
    updatedBy: null,
    snapshots: [],
  };
}

function parseMemory(raw) {
  ensure(raw && typeof raw === 'object' && !Array.isArray(raw), 'Invalid workspace memory');
  const body = typeof raw.body === 'string' ? raw.body.slice(0, MAX_MEMORY_CHARS) : '';
  const snapshots = Array.isArray(raw.snapshots)
    ? raw.snapshots
        .filter(
          (s) => s && typeof s === 'object' && typeof s.body === 'string' && typeof s.version === 'string',
        )
        .slice(0, MAX_MEMORY_SNAPSHOTS)
        .map((s) => ({
          body: s.body.slice(0, MAX_MEMORY_CHARS),
          version: s.version,
          at: typeof s.at === 'string' ? s.at : null,
          updatedBy: typeof s.updatedBy === 'string' ? s.updatedBy : null,
        }))
    : [];
  return {
    body,
    version:
      typeof raw.version === 'string' && /^[0-9a-f]{64}$/.test(raw.version) ? raw.version : hash(body),
    at: typeof raw.at === 'string' ? raw.at : null,
    updatedBy: typeof raw.updatedBy === 'string' ? raw.updatedBy : null,
    snapshots,
  };
}

export class WorkspaceMemory {
  constructor(stateDir) {
    this.file = path.join(stateDir, 'memory.json');
    this.data = loadSafe(this.file, emptyMemory(), parseMemory);
  }
  read(includeSnapshots = false) {
    const { body, version, at, updatedBy, snapshots } = this.data;
    return {
      body,
      version,
      at,
      updatedBy,
      chars: body.length,
      maxChars: MAX_MEMORY_CHARS,
      ...(includeSnapshots ? { snapshots } : {}),
    };
  }
  update({ body, version }, session = 'console') {
    ensure(typeof body === 'string', 'Invalid memory body');
    const cleanBody = redactSecrets(body);
    ensure(cleanBody.length <= MAX_MEMORY_CHARS, `Workspace memory exceeds ${MAX_MEMORY_CHARS} characters`);
    if (this.data.body && version !== undefined) {
      ensure(this.data.version === version, 'Stale memory version. Read workspace memory again.');
    } else if (this.data.body && session !== 'console') {
      ensure(this.data.version === version, 'Stale memory version. Read workspace memory again.');
    }
    const redacted = cleanBody !== body;
    const nextVersion = hash(cleanBody);
    const ts = now();
    const snapshots = [...this.data.snapshots];
    if (this.data.body && this.data.body !== cleanBody) {
      snapshots.unshift({
        body: this.data.body,
        version: this.data.version,
        at: this.data.at,
        updatedBy: this.data.updatedBy,
      });
      if (snapshots.length > MAX_MEMORY_SNAPSHOTS) snapshots.length = MAX_MEMORY_SNAPSHOTS;
    }
    this.data = {
      body: cleanBody,
      version: nextVersion,
      at: ts,
      updatedBy: session,
      snapshots,
    };
    save(this.file, this.data);
    return {
      ...this.read(false),
      ...(redacted ? { redacted: true } : {}),
    };
  }
  rollback(snapshotVersion, session = 'console') {
    ensure(typeof snapshotVersion === 'string', 'Invalid snapshot version');
    const idx = this.data.snapshots.findIndex((s) => s.version === snapshotVersion);
    ensure(idx >= 0, 'Unknown memory snapshot');
    const target = this.data.snapshots[idx];
    const remaining = this.data.snapshots.filter((_, i) => i !== idx);
    if (this.data.body && this.data.body !== target.body) {
      remaining.unshift({
        body: this.data.body,
        version: this.data.version,
        at: this.data.at,
        updatedBy: this.data.updatedBy,
      });
    }
    if (remaining.length > MAX_MEMORY_SNAPSHOTS) remaining.length = MAX_MEMORY_SNAPSHOTS;
    this.data = {
      body: target.body,
      version: hash(target.body),
      at: now(),
      updatedBy: session,
      snapshots: remaining,
    };
    save(this.file, this.data);
    return this.read(true);
  }
  copyTo(targetStateDir) {
    if (!fs.existsSync(this.file)) return;
    fs.mkdirSync(targetStateDir, { recursive: true, mode: 0o700 });
    fs.copyFileSync(this.file, path.join(targetStateDir, 'memory.json'));
  }
}

function parseNoteIndex(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : null;
  ensure(list, 'Invalid notes index');
  return list
    .filter(
      (n) =>
        n &&
        typeof n === 'object' &&
        typeof n.id === 'string' &&
        UUID_RE.test(n.id) &&
        typeof n.title === 'string' &&
        typeof n.at === 'string' &&
        typeof n.version === 'string',
    )
    .map((n) => ({
      id: n.id,
      title: n.title,
      status: n.status === 'archived' ? 'archived' : 'active',
      createdAt: typeof n.createdAt === 'string' ? n.createdAt : n.at,
      at: n.at,
      ...(typeof n.updatedBy === 'string' ? { updatedBy: n.updatedBy } : {}),
      version: n.version,
      ...(Number.isInteger(n.chars) ? { chars: n.chars } : {}),
      ...(Number.isInteger(n.lines) ? { lines: n.lines } : {}),
    }));
}

function parseLegacyNotes(raw) {
  const list = Array.isArray(raw) ? raw : Array.isArray(raw?.items) ? raw.items : null;
  ensure(list, 'Invalid legacy notes');
  return list.filter(
    (n) =>
      n &&
      typeof n === 'object' &&
      typeof n.id === 'string' &&
      UUID_RE.test(n.id) &&
      typeof n.title === 'string' &&
      typeof n.body === 'string' &&
      typeof n.at === 'string',
  );
}

export class NoteStore {
  constructor(dir, { legacyFile } = {}) {
    this.dir = dir;
    this.indexFile = path.join(dir, 'index.json');
    this.items = [];
    if (fs.existsSync(this.indexFile)) {
      this.items = loadSafe(this.indexFile, [], parseNoteIndex);
    } else if (legacyFile && fs.existsSync(legacyFile)) {
      this.migrateLegacy(legacyFile);
    }
  }
  reload() {
    this.items = fs.existsSync(this.indexFile) ? loadSafe(this.indexFile, [], parseNoteIndex) : [];
  }
  bodyPath(id) {
    ensure(typeof id === 'string' && UUID_RE.test(id), 'Unknown note');
    return path.join(this.dir, `${id}.md`);
  }
  migrateLegacy(legacyFile) {
    const legacy = loadSafe(legacyFile, [], parseLegacyNotes);
    if (!legacy.length) return;
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    const migrated = [];
    for (const item of legacy) {
      const body = String(item.body);
      const title = item.title.trim() || 'Untitled';
      const ts = item.at;
      const meta = {
        id: item.id,
        title,
        status: item.status === 'archived' ? 'archived' : 'active',
        createdAt: typeof item.createdAt === 'string' ? item.createdAt : ts,
        at: ts,
        ...(typeof item.updatedBy === 'string' ? { updatedBy: item.updatedBy } : {}),
        version: hash(JSON.stringify([title, body])),
        chars: body.length,
        lines: body.split(/\r?\n/).length,
      };
      atomic(this.bodyPath(meta.id), body);
      migrated.push(meta);
    }
    save(this.indexFile, migrated);
    this.items = migrated;
  }
  list({ includeArchived = false } = {}) {
    return this.items.filter((n) => includeArchived || n.status !== 'archived').map((n) => ({ ...n }));
  }
  read(id, { from, limit } = {}) {
    const meta = this.items.find((n) => n.id === id);
    ensure(meta, 'Unknown note');
    const file = this.bodyPath(id);
    ensure(fs.existsSync(file), 'Note content missing');
    const full = fs.readFileSync(file, 'utf8');
    const allLines = full.split(/\r?\n/);
    const totalLines = allLines.length;
    if (from !== undefined || limit !== undefined) {
      const start = Math.max(1, from ?? 1);
      const count = Math.max(1, limit ?? totalLines);
      const slice = allLines.slice(start - 1, start - 1 + count);
      const truncated = start - 1 + slice.length < totalLines;
      return {
        ...meta,
        body: slice.join('\n'),
        from: start,
        totalLines,
        truncated,
      };
    }
    return { ...meta, body: full, totalLines };
  }
  save({ id, version, title, body }, session = 'console') {
    ensure(!version || id, 'Provide id when updating a note');
    ensure(typeof title === 'string' && title.trim() && title.length <= 160, 'Invalid title');
    ensure(
      typeof body === 'string' && body.length > 0 && body.length <= MAX_NOTE_BODY,
      'Invalid note body',
    );
    const current = id ? this.items.find((n) => n.id === id) : undefined;
    if (id) {
      ensure(current, 'Unknown note');
      ensure(current.version === version, 'Missing note or stale version. Read it again.');
    }
    const trimmedTitle = title.trim();
    const cleanTitle = redactSecrets(trimmedTitle);
    const cleanBody = redactSecrets(body);
    const redacted = cleanTitle !== trimmedTitle || cleanBody !== body;
    const ts = now();
    const meta = {
      id: id || uid(),
      title: cleanTitle,
      status: current?.status || 'active',
      createdAt: current?.createdAt || ts,
      at: ts,
      updatedBy: session,
      version: hash(JSON.stringify([cleanTitle, cleanBody])),
      chars: cleanBody.length,
      lines: cleanBody.split(/\r?\n/).length,
    };
    const next = [meta, ...this.items.filter((n) => n.id !== meta.id)];
    ensure(
      next.filter((n) => n.status !== 'archived').length <= MAX_ACTIVE_NOTES,
      'Update existing notes instead',
    );
    fs.mkdirSync(this.dir, { recursive: true, mode: 0o700 });
    atomic(this.bodyPath(meta.id), cleanBody);
    save(this.indexFile, next);
    this.items = next;
    return { ...meta, ...(redacted ? { redacted: true } : {}) };
  }
  archive(id, archived = true, session = 'console') {
    ensure(typeof archived === 'boolean', 'Invalid archive state');
    const current = this.items.find((n) => n.id === id);
    ensure(current, 'Unknown note');
    const status = archived ? 'archived' : 'active';
    if (current.status === status) return { ...current };
    if (status === 'active') {
      ensure(
        this.items.filter((n) => n.status !== 'archived').length < MAX_ACTIVE_NOTES,
        'Update existing notes instead',
      );
    }
    const updated = { ...current, status, at: now(), updatedBy: session };
    const next = this.items.map((n) => (n.id === id ? updated : n));
    save(this.indexFile, next);
    this.items = next;
    return { ...updated };
  }
  delete(id) {
    const current = this.items.find((n) => n.id === id);
    ensure(current, 'Unknown note');
    const next = this.items.filter((n) => n.id !== id);
    save(this.indexFile, next);
    removeIfExists(this.bodyPath(id));
    this.items = next;
    return { id: current.id, deleted: true };
  }
}
