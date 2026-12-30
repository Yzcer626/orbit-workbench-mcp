import fs from 'node:fs';
import path from 'node:path';
import ignore from 'ignore';
import { RE2JS } from 're2js';
import { createTwoFilesPatch } from 'diff';
import { atomic, clip, ensure, hash, inside, load, now, removeIfExists, save, uid } from '../common.mjs';

const deny =
  /^(?:transcript\.jsonl|\.system_generated|\.gemini|\.git|\.hg|\.svn|\.ssh|\.gnupg|\.aws|\.azure|\.docker|\.kube|\.config|\.npmrc|\.netrc|_netrc|\.pypirc|\.yarnrc.*|\.env.*|\.gitconfig|\.git-credentials|\.orbit.*|id_(?:rsa|ed25519|ecdsa|dsa).*|.*\.(?:pem|key|pfx|p12|jks|keystore|kdbx|der|crt|sqlite3?|db)|.*(?:secret|credential|private[-_]?key|service[-_]?account|access[-_]?token).*|auth\.json|config\.local\..*|.*\.local\..*)$/i;
const invalid =
  /[<>:"|?*~\\\x00-\x1f\x7f\u202A-\u202E\u2066-\u2069]|[. ]$|^(?:aux|con|nul|prn|conin\$|conout\$|com[0-9¹²³]|lpt[0-9¹²³])(?:\.|$)/i;
// Ignore lists control discovery, not whether an explicitly named project
// file can be read, changed or restored under the global policy.
const generated =
  /^(?:node_modules|vendor|\.venv|venv|__pycache__|\.next|dist|build|coverage|\.cache|target|\.idea|\.vscode|\.vs|\.DS_Store|Thumbs\.db)$/i;
const MAX = 2 * 1024 * 1024;
const stamp = (b) => (b === null ? null : hash(b));
const encoded = (b) => (b === null ? null : b.toString('base64'));
const decoded = (b) => (b === null ? null : Buffer.from(b, 'base64'));
const decoder = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true });
export function text(buffer) {
  ensure(!buffer.includes(0), 'Not a text file');
  try {
    return decoder.decode(buffer);
  } catch {
    throw new Error('Only UTF-8 files are editable');
  }
}
export function imageType(b) {
  if (b.subarray(0, 8).toString('hex') === '89504e470d0a1a0a') return 'image/png';
  if (b.subarray(0, 3).toString('hex') === 'ffd8ff') return 'image/jpeg';
  if (b.subarray(0, 4).toString() === 'RIFF' && b.subarray(8, 12).toString() === 'WEBP')
    return 'image/webp';
  if (/^GIF8[79]a$/.test(b.subarray(0, 6).toString())) return 'image/gif';
  throw new Error('Expected PNG/JPEG/WebP/GIF');
}
function fileInfo(file) {
  return fs.lstatSync(file, { throwIfNoEntry: false });
}
export class Workspace {
  constructor(cfg) {
    this.cfg = cfg;
    this.root = cfg.root;
    this.filters = ignore().add(cfg.ignore);
    this.rules = new Map();
    this.checkpointCache = new Map();
    this.checkpoints = path.join(cfg.state, 'checkpoints');
    fs.mkdirSync(this.checkpoints, { recursive: true, mode: 0o700 });
  }
  policy(dir) {
    const name = path.join(dir, '.gitignore');
    const info = fileInfo(name);
    if (!info) {
      this.rules.delete(dir);
      return null;
    }
    ensure(info.isFile() && info.nlink === 1 && info.size <= 256 * 1024, 'Unsafe .gitignore');
    const key = `${info.ino}:${info.mtimeMs}:${info.size}`;
    if (this.rules.get(dir)?.key !== key)
      this.rules.set(dir, { key, rules: ignore().add(fs.readFileSync(name, 'utf8')) });
    return this.rules.get(dir).rules;
  }
  // Validate every ancestor, even for an as-yet nonexistent target.
  _resolve(rel, write = false, discover = false) {
    ensure(typeof rel === 'string' && rel.length > 0 && rel.length < 500, 'Use a project-relative path');
    ensure(fs.realpathSync.native(this.root) === this.root, 'Workspace root changed');
    if (rel === '.' && !write) return { abs: this.root, parts: [], filters: [] };
    const parts = rel.split('/');
    ensure(
      parts.length <= 40 &&
        parts.every((p) => p && p !== '.' && p !== '..' && !invalid.test(p) && !deny.test(p)),
      'Restricted or invalid path. Use / separators.',
    );
    if (discover) ensure(!parts.some((p) => generated.test(p)), 'Ignored path');
    let current = this.root;
    const filters = [];
    for (let i = 0; i < parts.length; i++) {
      const policy = discover && this.policy(current);
      if (policy) filters.push([policy, i]);
      current = path.join(current, parts[i]);
      const info = fileInfo(current);
      if (info) {
        ensure(
          !info.isSymbolicLink() && (info.isDirectory() || (info.isFile() && info.nlink === 1)),
          'Links and special files are not supported',
        );
        ensure(inside(this.root, fs.realpathSync.native(current)), 'Path outside project');
        ensure(i === parts.length - 1 || info.isDirectory(), 'Expected a directory');
        if (info.isDirectory()) ensure(!fileInfo(path.join(current, '.git')), 'Nested repository excluded');
      }
      if (!discover) continue;
      const tail = info?.isDirectory() || i < parts.length - 1 ? '/' : '';
      ensure(!this.filters.ignores(parts.slice(0, i + 1).join('/') + tail), 'Ignored path');
      for (const [rule, start] of filters)
        ensure(!rule.ignores(parts.slice(start, i + 1).join('/') + tail), 'Ignored path');
    }
    return { abs: current, parts, filters };
  }
  resolve(rel, write = false, discover = false) {
    return this._resolve(rel, write, discover).abs;
  }
  bytes(rel, optional = false) {
    const file = this.resolve(rel);
    const st = fileInfo(file);
    if (optional && !st) return null;
    ensure(st?.isFile(), 'File not found');
    ensure(st.size <= MAX, 'File exceeds 2 MiB');
    return fs.readFileSync(file);
  }
  read(rel, from = 1, limit = 250) {
    return this.excerpts([{ path: rel, from, to: from + limit - 1 }], 60000)[0];
  }
  excerpts(ranges, maxChars = 9000) {
    // Multiple ranges of the same file must refer to one snapshot and hash.
    const byPath = new Map();
    for (const [index, range] of ranges.entries()) {
      if (!byPath.has(range.path)) byPath.set(range.path, []);
      byPath.get(range.path).push({ ...range, index });
    }
    const results = [];
    for (const [path, group] of byPath) {
      const b = this.bytes(path);
      const source = text(b);
      const lines = source.split(/\r?\n/);
      const sha256 = hash(b);
      const eol = source.includes('\r\n') ? (/(?<!\r)\n/.test(source) ? 'mixed' : 'CRLF') : 'LF';
      for (const { index, from, to } of group) {
        const part = lines.slice(from - 1, to).join('\n');
        results[index] = {
          path,
          sha256,
          lines: lines.length,
          eol,
          from,
          truncated: part.length > maxChars || to < lines.length,
          text: clip(part, maxChars),
        };
      }
    }
    return results;
  }
  *walk(start = '.', depth = 40, dirs = false) {
    let scanned = 0;
    const initial = this._resolve(start, false, true);
    ensure(fs.statSync(initial.abs).isDirectory(), 'Not a directory');
    const visit = function* (ws, abs, relPrefix, parts, filters, remaining) {
      let localPolicy;
      try {
        localPolicy = ws.policy(abs);
      } catch {
        return;
      }
      const nextFilters = localPolicy ? [...filters, [localPolicy, parts.length]] : filters;
      for (const entry of fs
        .readdirSync(abs, { withFileTypes: true })
        .sort((a, b) => a.name.localeCompare(b.name))) {
        if (++scanned > 12000) throw new Error('Too many entries. Choose a smaller subdirectory.');
        const name = entry.name;
        const rel = relPrefix ? `${relPrefix}/${name}` : name;
        if (
          !name ||
          name === '.' ||
          name === '..' ||
          rel.length >= 500 ||
          parts.length >= 40 ||
          invalid.test(name) ||
          deny.test(name) ||
          generated.test(name) ||
          entry.isSymbolicLink() ||
          (!entry.isDirectory() && !entry.isFile())
        )
          continue;
        const isDir = entry.isDirectory();
        const tail = isDir ? '/' : '';
        if (ws.filters.ignores(rel + tail)) continue;
        const childParts = [...parts, name];
        if (nextFilters.some(([rule, offset]) => rule.ignores(childParts.slice(offset).join('/') + tail)))
          continue;
        const childAbs = path.join(abs, name);
        try {
          const info = fileInfo(childAbs);
          if (
            !info ||
            info.isSymbolicLink() ||
            !(info.isDirectory() || (info.isFile() && info.nlink === 1)) ||
            !inside(ws.root, fs.realpathSync.native(childAbs))
          )
            continue;
          if (info.isDirectory()) {
            if (fileInfo(path.join(childAbs, '.git'))) continue;
            if (dirs) yield rel + '/';
            if (remaining > 1) yield* visit(ws, childAbs, rel, childParts, nextFilters, remaining - 1);
          } else if (info.isFile()) {
            yield rel;
          }
        } catch {
          continue;
        }
      }
    };
    yield* visit(this, initial.abs, initial.parts.join('/'), initial.parts, initial.filters, depth);
  }
  search({ query, queries, paths, regex = false, matchCase = false, dir = '.', suffix = '', limit = 60 }) {
    const hits = [];
    let bytes = 0,
      scanned = 0;
    const normalize = (s) => (matchCase ? s : s.toLowerCase());
    const patterns = [...new Set(queries ?? [query])].map((term) => {
      const pattern = regex ? RE2JS.compile(term, matchCase ? 0 : RE2JS.CASE_INSENSITIVE) : normalize(term);
      return { term, test: (line) => (regex ? pattern.test(line) : line.includes(pattern)) };
    });
    const until = Date.now() + 4500;
    const partial = () => ({ hits, scanned, truncated: true });
    for (const rel of paths ? new Set(paths) : this.walk(dir)) {
      if (Date.now() > until || scanned >= 2000 || bytes >= 24000000) return partial();
      if (!rel.endsWith(suffix)) continue;
      let content;
      try {
        const b = this.bytes(rel);
        bytes += b.length;
        content = text(b);
      } catch (error) {
        if (paths) throw error;
        continue;
      }
      scanned++;
      const lines = content.split(/\r?\n/);
      for (let i = 0; i < lines.length; i++) {
        if (i % 256 === 0 && Date.now() > until) return partial();
        const line = lines[i];
        const target = regex ? line : normalize(line);
        const matched = patterns.filter((pattern) => pattern.test(target));
        if (!matched.length) continue;
        const hit = { path: rel, line: i + 1, text: clip(line, 350) };
        if (queries) hit.matches = matched.map(({ term }) => term);
        hits.push(hit);
        if (hits.length >= limit) return partial();
      }
    }
    return { hits, scanned, truncated: false };
  }
  changes(operations) {
    const result = [];
    for (const op of operations) {
      this.resolve(op.path, true);
      const original = this.bytes(op.path, true);
      if (op.sha256) ensure(stamp(original) === op.sha256, `Stale version: ${op.path}`);
      if (op.kind === 'create') {
        ensure(!original, 'File already exists');
        result.push({ path: op.path, before: null, after: Buffer.from(op.text) });
      } else if (op.kind === 'image') {
        ensure(!original, 'Image target already exists');
        const buffer = Buffer.from(op.base64, 'base64');
        const ext = path.extname(op.path).slice(1).toLowerCase().replace(/^jpg$/, 'jpeg');
        ensure(imageType(buffer) === `image/${ext}`, 'Image extension mismatch');
        result.push({ path: op.path, before: null, after: buffer });
      } else {
        ensure(original !== null, `Missing: ${op.path}`);
        if (op.kind === 'move') {
          this.resolve(op.to, true);
          ensure(!this.bytes(op.to, true), 'Target already exists');
          result.push(
            { path: op.path, before: original, after: null },
            {
              path: op.to,
              before: null,
              after: original,
              mode: fileInfo(this.resolve(op.path)).mode & 0o777,
            },
          );
        } else if (op.kind === 'delete') result.push({ path: op.path, before: original, after: null });
        else if (op.kind === 'write') {
          text(original);
          result.push({ path: op.path, before: original, after: Buffer.from(op.text) });
        } else if (op.kind === 'replace') {
          let content = text(original);
          // read_file normalizes line breaks. Keep the on-disk convention on Windows.
          const crlf = content.includes('\r\n') && !/(?<!\r)\n/.test(content);
          const localize = (s) => (crlf ? s.replace(/\r?\n/g, '\r\n') : s);
          for (const edit of op.edits) {
            const find = localize(edit.find),
              replace = localize(edit.replace);
            const index = content.indexOf(find);
            ensure(
              index !== -1 && content.indexOf(find, index + 1) === -1,
              `Need exactly one match in ${op.path}`,
            );
            content = content.slice(0, index) + replace + content.slice(index + find.length);
          }
          result.push({ path: op.path, before: original, after: Buffer.from(content) });
        } else throw new Error('Unknown edit kind');
      }
    }
    return this.prepare(result);
  }
  prepare(changes) {
    const unique = new Set(changes.map((c) => c.path.normalize('NFC').toLowerCase()));
    ensure(unique.size === changes.length, 'Only one operation per path; combine replacements.');
    for (const x of unique)
      for (const y of unique) ensure(!x.startsWith(y + '/'), 'Conflicting parent paths');
    ensure(
      changes.reduce((n, c) => n + (c.before?.length || 0) + (c.after?.length || 0), 0) <= MAX,
      'Batch exceeds 2 MiB. Split it.',
    );
    const diff = changes
      .map((c) => {
        ensure(stamp(c.before) !== stamp(c.after), `No change: ${c.path}`);
        let a, b;
        try {
          a = c.before ? text(c.before) : '';
          b = c.after ? text(c.after) : '';
        } catch {
          return `${c.path} [binary] ${c.before?.length ?? '∅'} → ${c.after?.length ?? '∅'} bytes, SHA-256: ${stamp(c.after) || 'deleted'}`;
        }
        const patch = createTwoFilesPatch(
          c.before ? `a/${c.path}` : '/dev/null',
          c.after ? `b/${c.path}` : '/dev/null',
          a,
          b,
          '',
          '',
          { context: 3, timeout: 750, maxEditLength: 30000 },
        );
        ensure(patch !== undefined, 'Diff too large, split the change');
        return patch;
      })
      .join('\n');
    ensure(!/[\u202A-\u202E\u2066-\u2069]/u.test(diff), 'Review bidirectional control characters locally');
    ensure(diff.length <= 250000, 'Diff too large for review, split the change');
    return { diff, changes };
  }
  update(c, undo = false) {
    const file = this.resolve(c.path, true);
    const [before, after] = undo ? [c.after, c.before] : [c.before, c.after];
    ensure(stamp(this.bytes(c.path, true)) === stamp(before), `Changed on disk: ${c.path}`);
    if (after === null) fs.unlinkSync(file);
    else {
      fs.mkdirSync(path.dirname(file), { recursive: true });
      this.resolve(c.path, true);
      atomic(file, after, c.mode ?? 0o644);
    }
  }
  apply(plan, title, { restoreId, importPath } = {}) {
    const id = uid();
    const file = path.join(this.checkpoints, id + '.json');
    const files = plan.changes.map((c) => {
      const abs = this.resolve(c.path, true);
      ensure(stamp(this.bytes(c.path, true)) === stamp(c.before), `Changed on disk: ${c.path}`);
      c.mode ??= fileInfo(abs) ? fileInfo(abs).mode & 0o777 : 0o600;
      return { path: c.path, before: encoded(c.before), mode: c.mode, afterHash: stamp(c.after) };
    });
    const record = { id, title, restoreId, importPath, at: now(), status: 'prepared', files };
    save(file, record);
    const done = [];
    try {
      for (const c of plan.changes) {
        this.update(c);
        done.push(c);
      }
      record.status = 'applied';
      save(file, record);
    } catch (err) {
      let damaged = false;
      for (const c of done.reverse()) {
        try {
          this.update(c, true);
        } catch {
          damaged = true;
        }
      }
      record.status = damaged ? 'manual-recovery' : 'rolled-back';
      save(file, record);
      if (damaged) throw new Error(`Manual review required. Local checkpoint ${id}`);
      throw err;
    }
    this.pruneCheckpoints();
    return { checkpoint: id, files: files.map((c) => ({ path: c.path, sha256: c.afterHash })) };
  }
  pruneCheckpoints(limit = 40) {
    try {
      const entries = fs
        .readdirSync(this.checkpoints)
        .filter((f) => /^[a-f\d-]{36}\.json$/.test(f))
        .flatMap((f) => {
          try {
            return [{ f, time: fs.statSync(path.join(this.checkpoints, f)).mtimeMs }];
          } catch {
            return [];
          }
        })
        .sort((a, b) => b.time - a.time);
      let kept = 0;
      for (const { f } of entries) {
        const full = path.join(this.checkpoints, f);
        let status;
        try {
          status = load(full)?.status;
        } catch {
          // Leave unreadable files untouched rather than deleting potential recovery data.
          continue;
        }
        if (status === 'manual-recovery') continue;
        if (++kept > limit) {
          try {
            removeIfExists(full);
            this.checkpointCache.delete(f);
          } catch {
            /* Best-effort pruning; never fail a completed edit. */
          }
        }
      }
    } catch {
      /* Best-effort pruning; never fail a completed edit. */
    }
  }
  list() {
    const names = fs.readdirSync(this.checkpoints).filter((f) => /^[a-f\d-]{36}\.json$/.test(f));
    const present = new Set(names);
    for (const key of this.checkpointCache.keys()) if (!present.has(key)) this.checkpointCache.delete(key);
    const items = names
      .flatMap((f) => {
        try {
          return [{ f, time: fs.statSync(path.join(this.checkpoints, f)).mtimeMs }];
        } catch {
          return [];
        }
      })
      .sort((a, b) => b.time - a.time);
    const out = [];
    for (const { f, time } of items) {
      if (out.length >= 40) break;
      const cached = this.checkpointCache.get(f);
      if (cached && cached.time === time) {
        out.push(cached.entry);
        continue;
      }
      try {
        const { files, ...info } = load(path.join(this.checkpoints, f));
        if (!Array.isArray(files)) continue;
        const entry = { ...info, files: files.map((c) => c.path) };
        this.checkpointCache.set(f, { time, entry });
        out.push(entry);
      } catch {
        // Skip corrupt or partially written checkpoint files rather than breaking polling.
      }
    }
    return out;
  }
  undo(id) {
    ensure(/^[a-f\d-]{36}$/.test(id), 'Invalid checkpoint ID');
    const cp = load(path.join(this.checkpoints, id + '.json'));
    ensure(cp?.status === 'applied', 'Checkpoint not available');
    return this.prepare(
      cp.files.map((c) => {
        this.resolve(c.path, true);
        const current = this.bytes(c.path, true);
        ensure(stamp(current) === c.afterHash, `Newer edit exists in ${c.path}; not overwriting`);
        return { path: c.path, before: current, after: decoded(c.before), mode: c.mode };
      }),
    );
  }
}
