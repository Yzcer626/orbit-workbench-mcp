import fs from 'node:fs';
import path from 'node:path';
import { translator } from '../../shared/i18n/index.js';
import { ensure, hash, loadSafe, save, uid, now, clip, errorText } from '../common.mjs';

const SYNC_WAIT = new Int32Array(new SharedArrayBuffer(4));
const sleepSync = (ms) => Atomics.wait(SYNC_WAIT, 0, 0, ms);
const validFileId = (id) => typeof id === 'string' && /^[\w-]+$/.test(id);
import {
  sourceRoots,
  sourcePath,
  discover,
  readTranscript,
  redact,
  transcriptKey,
} from './transcripts.mjs';
import { redactSecrets } from '../memory/store.mjs';

const validTitle = (value) => typeof value === 'string' && value.trim() && value.length <= 160;
const versionOf = (value) => hash(JSON.stringify(value));
const complete = (turns) => turns.findLastIndex((turn) => turn.complete) + 1;
const limit = 48000;
function markdown(turns, compact, t) {
  const blocks = turns.map(
    (turn, i) =>
      `### ${i + 1}${turn.complete ? '' : ' · ' + t('incomplete')}\n` +
      turn.messages
        .map((m) => `**${t.value('role', m.role)}** ${m.at || ''}\n${t.transcript(m)}`)
        .join('\n\n'),
  );
  const total = blocks.join('\n\n').length;
  if (!compact && total <= limit)
    return {
      text: blocks.join('\n\n'),
      included: blocks.map((_, i) => i + 1),
      omitted: [],
      clipped: [],
      total,
    };
  const decisions = [];
  const included = [],
    omitted = [],
    clipped = [];
  const reduced = blocks.map((block, i) => {
    if (i > 0 && i < turns.length - 4) {
      omitted.push(i + 1);
      if (decisions.length < 8) {
        const key = block
          .split('\n')
          .find((line) =>
            /^(?:[-*] )?(?:\*\*)?(?:目标|决定|决策|待办|约束|TODO|Decision|Goal|Constraint)(?:\*\*)?[:：]/i.test(
              line,
            ),
          );
        if (key) decisions.push('#' + (i + 1) + ' · ' + clip(key, 240));
      }
      return '';
    }
    included.push(i + 1);
    if (block.length > 8800) {
      clipped.push(i + 1);
      return block.slice(0, 4400) + `\n[… ${t('omitted')} …]\n` + block.slice(-4400);
    }
    return block;
  });
  return {
    text: [...decisions, ...reduced.filter(Boolean)].join('\n\n'),
    included,
    omitted,
    clipped,
    total,
    excerpts: decisions,
  };
}
function parseConversations(raw) {
  ensure(
    raw &&
      typeof raw === 'object' &&
      Array.isArray(raw.sources) &&
      Array.isArray(raw.branches) &&
      raw.meta &&
      typeof raw.meta === 'object' &&
      !Array.isArray(raw.meta),
    'Invalid conversations state',
  );
  return raw;
}
function parseGlobalConversations(raw) {
  ensure(
    raw &&
      typeof raw === 'object' &&
      Array.isArray(raw.branches) &&
      raw.meta &&
      typeof raw.meta === 'object' &&
      !Array.isArray(raw.meta),
    'Invalid global conversations state',
  );
  return raw;
}
function parseGlobalIndex(raw) {
  ensure(
    raw &&
      typeof raw === 'object' &&
      Array.isArray(raw.ids) &&
      raw.meta &&
      typeof raw.meta === 'object' &&
      !Array.isArray(raw.meta),
    'Invalid global conversations index',
  );
  return raw;
}
function parseGlobalBranch(raw) {
  ensure(
    raw && typeof raw === 'object' && typeof raw.id === 'string' && raw.log && Array.isArray(raw.log.turns),
    'Invalid global conversation branch',
  );
  return raw;
}
function parseHint(raw) {
  ensure(raw && typeof raw === 'object' && !Array.isArray(raw), 'Invalid refresh hint');
  return raw;
}
export class Conversations {
  constructor(cfg) {
    this.cfg = cfg;
    this.file = path.join(cfg.state, 'conversations.json');
    this.diffsDir = path.join(cfg.state, 'diffs');
    this.data = loadSafe(
      this.file,
      { sources: [], branches: [], meta: {}, selected: null },
      parseConversations,
    );
    this.globalFile = path.join(cfg.storage, 'global-conversations.json');
    this.globalDir = path.join(cfg.storage, 'global-conversations');
    this.globalIndexFile = path.join(this.globalDir, 'index.json');
    this.globalLockFile = path.join(this.globalDir, '.lock');
    this.globalData = { branches: [], meta: {}, selected: null };
    this.reloadGlobal();
    this.hintFile = path.join(cfg.state, 'refresh.json');
    this.index = new Map();
    this.errors = [];
    this.previews = new Map();
    this.pending = new Map();
    this.refresh();
  }
  withGlobalLock(fn) {
    fs.mkdirSync(this.globalDir, { recursive: true, mode: 0o700 });
    const deadline = Date.now() + 3000;
    let acquired = false;
    while (!acquired) {
      try {
        const fd = fs.openSync(this.globalLockFile, 'wx', 0o600);
        try {
          fs.writeFileSync(fd, String(process.pid));
        } finally {
          fs.closeSync(fd);
        }
        acquired = true;
      } catch (err) {
        if (err?.code !== 'EEXIST') throw err;
        try {
          const st = fs.statSync(this.globalLockFile);
          if (Date.now() - st.mtimeMs > 10_000) {
            fs.rmSync(this.globalLockFile, { force: true });
            continue;
          }
        } catch {
          continue;
        }
        ensure(Date.now() < deadline, 'Global conversations busy. Retry shortly.');
        sleepSync(25);
      }
    }
    try {
      return fn();
    } finally {
      try {
        fs.rmSync(this.globalLockFile, { force: true });
      } catch {}
    }
  }
  globalBranchFile(id) {
    ensure(validFileId(id), 'Invalid global conversation ID');
    return path.join(this.globalDir, `${id}.json`);
  }
  writeDiff(diff) {
    if (typeof diff !== 'string' || !diff.length) return null;
    fs.mkdirSync(this.diffsDir, { recursive: true, mode: 0o700 });
    const file = `${uid()}.diff`;
    fs.writeFileSync(path.join(this.diffsDir, file), diff, { mode: 0o600 });
    return file;
  }
  readDiff(file) {
    if (typeof file !== 'string' || !/^[\w-]+\.diff$/.test(file)) return undefined;
    try {
      return fs.readFileSync(path.join(this.diffsDir, file), 'utf8');
    } catch {
      return undefined;
    }
  }
  cleanupUnreferencedDiffs(candidates) {
    if (!candidates.length) return;
    const active = new Set();
    for (const b of this.data.branches) {
      for (const e of b.evidence || []) if (e?.diffFile) active.add(e.diffFile);
    }
    for (const file of candidates) {
      if (file && !active.has(file) && /^[\w-]+\.diff$/.test(file)) {
        try {
          fs.rmSync(path.join(this.diffsDir, file), { force: true });
        } catch {}
      }
    }
  }
  persist() {
    save(this.file, this.data);
  }
  persistGlobal(changedIds = null, deletedIds = []) {
    fs.mkdirSync(this.globalDir, { recursive: true, mode: 0o700 });
    const toWrite = changedIds
      ? this.globalData.branches.filter((b) => changedIds.includes(b.id))
      : this.globalData.branches;
    for (const branch of toWrite) save(this.globalBranchFile(branch.id), branch);
    for (const id of deletedIds) {
      if (validFileId(id)) {
        try {
          fs.rmSync(this.globalBranchFile(id), { force: true });
        } catch {}
      }
    }
    save(this.globalIndexFile, {
      selected: this.globalData.selected,
      meta: this.globalData.meta,
      ids: this.globalData.branches.map((b) => b.id),
    });
  }
  reloadGlobal() {
    if (!fs.existsSync(this.globalIndexFile) && fs.existsSync(this.globalFile)) {
      this.withGlobalLock(() => {
        if (fs.existsSync(this.globalIndexFile) || !fs.existsSync(this.globalFile)) return;
        const legacy = loadSafe(
          this.globalFile,
          { branches: [], meta: {}, selected: null },
          parseGlobalConversations,
        );
        this.globalData = legacy;
        this.persistGlobal();
        try {
          fs.rmSync(this.globalFile, { force: true });
        } catch {}
      });
    }
    if (!fs.existsSync(this.globalIndexFile)) {
      this.globalData = { branches: [], meta: {}, selected: null };
      return;
    }
    const index = loadSafe(this.globalIndexFile, { selected: null, meta: {}, ids: [] }, parseGlobalIndex);
    const branches = [];
    for (const id of index.ids) {
      if (!validFileId(id)) continue;
      const file = this.globalBranchFile(id);
      if (!fs.existsSync(file)) continue;
      const branch = loadSafe(file, null, parseGlobalBranch);
      if (branch) branches.push(branch);
    }
    this.globalData = {
      selected: index.selected ?? null,
      meta: index.meta || {},
      branches,
    };
  }
  poll() {
    const hint = loadSafe(this.hintFile, {}, parseHint);
    const events = [hint, ...(Array.isArray(hint.events) ? hint.events : [])];
    if (
      hint.revision &&
      hint.revision !== this.revision &&
      events.some((e) => e?.source && this.data.sources.some((s) => s.id === e.source))
    )
      this.refresh();
    return this.revision;
  }
  refresh(locale, scope = 'workspace') {
    this.reloadGlobal();
    const hint = loadSafe(this.hintFile, {}, parseHint);
    this.revision = hint.revision;
    let remaining = 96 * 1024 * 1024;
    const next = new Map();
    const focus = hint.focus;
    const hintEvents = [hint, focus, ...(Array.isArray(hint.events) ? hint.events : [])].filter(
      (e) => e && typeof e === 'object' && e.source && e.key,
    );
    let changed = false;
    this.errors = [];
    for (const source of this.data.sources) {
      try {
        for (const file of discover(this.cfg, source, hint)) {
          try {
            const key = transcriptKey(this.cfg, source.host, file);
            const log = readTranscript(this.cfg, file, this.index.get(key)?.log, remaining);
            remaining -= log.size;
            const focused = source.id === focus?.source && key === focus.key;
            const matched = focused || hintEvents.some((e) => e.source === source.id && e.key === key);
            const id = log.nativeId
              ? hash([source.host, this.cfg.projectId, log.nativeId].join('\0'))
              : key;
            ensure(
              ![...next.values()].some((c) => c.id === id),
              'Duplicate conversation ID in authorized sources',
            );
            if (source.activity && !source.activity.includes(key)) {
              source.activity.push(key);
              changed = true;
            }
            next.set(key, {
              id,
              host: source.host,
              file,
              source: source.id,
              log,
              hook: matched || !!source.activity,
            });
            // Only move the local history cursor, once per new App activity. Never
            // change an authenticated session's branch, outstanding reviews or grants.
            if (focused && source.host === 'app' && focus.revision !== this.data.focusRevision) {
              this.data.focusRevision = focus.revision;
              if (!this.data.meta[id]?.archived) this.data.selected = id;
              changed = true;
            }
          } catch (e) {
            this.errors.push({ source: source.id, error: errorText(e) });
          }
        }
      } catch (e) {
        this.errors.push({ source: source.id, error: errorText(e) });
      }
    }
    this.index = next;
    if (!this.errors.length) {
      for (const source of this.data.sources) {
        if (!Array.isArray(source.activity)) continue;
        const activeKeys = new Set(hintEvents.filter((e) => e.source === source.id).map((e) => e.key));
        const filtered = source.activity.filter((k) => next.has(k) || activeKeys.has(k));
        if (filtered.length !== source.activity.length) {
          source.activity = filtered;
          changed = true;
        }
      }
      const validIds = new Set([
        ...[...next.values()].map((c) => c.id),
        ...this.data.branches.map((b) => b.id),
      ]);
      for (const id of Object.keys(this.data.meta)) {
        if (!validIds.has(id)) {
          delete this.data.meta[id];
          changed = true;
        }
      }
    }
    if (changed) this.persist();
    return this.list(locale, scope);
  }
  connect({ host, path: raw, projectId, activityOnly }) {
    ensure(
      Object.hasOwn(sourceRoots, host) && projectId === this.cfg.projectId,
      'Confirm source and workspace',
    );
    const file = sourcePath(this.cfg, raw);
    ensure(!this.data.sources.some((s) => s.host === host && s.path === file), 'Source already connected');
    const source = { id: uid(), host, path: file };
    if (host === 'app' && activityOnly === true && path.basename(file) !== 'transcript.jsonl')
      source.activity = [];
    discover(this.cfg, source);
    this.data.sources.push(source);
    this.persist();
    return this.refresh();
  }
  cancel(session) {
    for (const [id, p] of this.pending)
      if (!session || p.session === session) {
        p.reject(new Error('Handoff cancelled'));
        this.pending.delete(id);
      }
    for (const [id, p] of this.previews) if (!session || p.session === session) this.previews.delete(id);
  }
  remove(id, scope) {
    this.cancel();
    this.reloadGlobal();
    if (this.globalData.branches.some((b) => b.id === id)) {
      this.withGlobalLock(() => {
        this.reloadGlobal();
        this.globalData.branches = this.globalData.branches.filter((b) => b.id !== id);
        if (this.globalData.selected === id) this.globalData.selected = null;
        delete this.globalData.meta[id];
        this.persistGlobal([], [id]);
      });
      return this.list(undefined, scope || 'global');
    }
    const droppedBranch = this.data.branches.find((b) => b.id === id);
    const droppedDiffs = (droppedBranch?.evidence || []).map((e) => e?.diffFile).filter(Boolean);
    const removed = [...this.index.values()].filter((c) => c.source === id).map((c) => c.id);
    this.data.sources = this.data.sources.filter((s) => s.id !== id);
    this.data.branches = this.data.branches.filter((b) => b.id !== id);
    for (const key of [id, ...removed]) {
      if (this.data.selected === key) this.data.selected = null;
      delete this.data.meta[key];
    }
    this.cleanupUnreferencedDiffs(droppedDiffs);
    this.persist();
    return this.refresh(undefined, scope || 'workspace');
  }
  clear() {
    this.cancel();
    save(this.hintFile, {});
    this.index.clear();
    this.errors = [];
    this.data.meta = {};
    delete this.data.focusRevision;
    for (const source of this.data.sources) if (source.activity) source.activity = [];
    this.data.selected = null;
    this.persist();
    return this.list();
  }
  get(id, locale = 'en', { hydrateDiffs = true } = {}) {
    const globalItem = this.globalData.branches.find((b) => b.id === id);
    const item =
      globalItem ||
      this.data.branches.find((b) => b.id === id) ||
      [...this.index.values()].find((c) => c.id === id);
    ensure(item, 'Conversation unavailable. Check the source and project.');
    const isGlobal = !!globalItem;
    const { log, ...record } = item;
    const meta = (isGlobal ? this.globalData.meta[id] : this.data.meta[id]) || {};
    const last = complete(log.turns);
    const t = translator(locale);
    // Only localize automatically generated prefixes. Renames and imported titles are verbatim.
    const forkDepth = meta.title || !record.parent ? 0 : (record.forkDepth ?? 1);
    const forkTitle = (text, depth) =>
      text?.replace(/^(?:Fork · \d+ · )+/, (prefix) =>
        prefix.replace(/Fork/g, (word) => (depth-- > 0 ? t('forkPrefix') : word)),
      );
    const rawEvidence = record.evidence || [];
    const evidence = hydrateDiffs
      ? rawEvidence.map((e) =>
          e?.diffFile && e.diff === undefined ? { ...e, diff: this.readDiff(e.diffFile) } : e,
        )
      : rawEvidence;
    return {
      ...record,
      ...meta,
      scope: isGlobal ? 'global' : 'workspace',
      title:
        meta.title ||
        forkTitle(record.title, forkDepth) ||
        clip(log.turns[0]?.messages[0]?.text || t('unknownFormat'), 70),
      forkDepth,
      parentTitle: forkTitle(meta.parentTitle || record.parentTitle, (record.forkDepth ?? 1) - 1),
      nativeId: log.nativeId,
      workspace: isGlobal ? record.workspace || null : this.cfg.root,
      at: meta.at || log.at,
      verified: log.verified || record.hook,
      partial: log.partial,
      replaced: log.replaced,
      skipped: log.skipped,
      version: log.digest,
      last,
      turns: log.turns,
      selectedTurn: Math.min(meta.turn || last, last),
      evidence,
    };
  }
  list(locale, scope = 'workspace') {
    if (scope === 'global') {
      const items = [...this.globalData.branches]
        .map(({ id }) => {
          const { turns, evidence, ...meta } = this.get(id, locale, { hydrateDiffs: false });
          return { ...meta, count: turns.length };
        })
        .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.at.localeCompare(a.at));
      return {
        items,
        selected: this.globalData.selected,
        sources: [],
        roots: sourceRoots,
        errors: [],
        scope: 'global',
        globalCount: items.length,
      };
    }
    const items = [...this.index.values(), ...this.data.branches]
      .map(({ id }) => {
        const { turns, evidence, ...meta } = this.get(id, locale, { hydrateDiffs: false });
        return { ...meta, count: turns.length };
      })
      .sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || b.at.localeCompare(a.at));
    return {
      items,
      selected: this.data.selected,
      sources: this.data.sources,
      roots: sourceRoots,
      errors: this.errors,
      scope: 'workspace',
      globalCount: this.globalData.branches.length,
    };
  }
  linkNative({ id, parent, turn }) {
    const child = this.get(id),
      original = this.get(parent);
    ensure(
      child.nativeId && original.nativeId && child.host === original.host && child.id !== original.id,
      'Select two different native IDs from the same host',
    );
    ensure(Number.isInteger(turn) && original.turns[turn - 1]?.complete, 'Select a complete parent turn');
    const visited = new Set();
    for (let cursor = original; cursor && !visited.has(cursor.id);) {
      visited.add(cursor.id);
      ensure(cursor.id !== id, 'Circular parent relationship');
      if (!cursor.parent) break;
      try {
        cursor = this.get(cursor.parent);
      } catch {
        break;
      }
    }
    this.data.meta[id] = {
      ...this.data.meta[id],
      parent,
      parentTitle: original.title,
      parentNativeId: original.nativeId,
      forkTurn: turn,
      manualLink: true,
    };
    this.persist();
    return this.get(id);
  }
  update({ id, title, pinned, archived, turn, select }) {
    this.reloadGlobal();
    const initial = this.get(id, 'en', { hydrateDiffs: false });
    const applyUpdate = () => {
      const c = this.get(id, 'en', { hydrateDiffs: false });
      const store = c.scope === 'global' ? this.globalData : this.data;
      const meta = (store.meta[id] ??= {});
      if (title !== undefined) {
        ensure(validTitle(title), 'Invalid title');
        meta.title = redactSecrets(redact(title));
      }
      if (typeof pinned === 'boolean') meta.pinned = pinned;
      if (typeof archived === 'boolean') meta.archived = archived;
      if (turn !== undefined) {
        ensure(Number.isInteger(turn) && c.turns[turn - 1]?.complete, 'Select a complete turn');
        meta.turn = turn;
      }
      if (select) {
        store.selected = id;
        meta.at = now();
      }
      if (c.scope === 'global') this.persistGlobal([]);
      else this.persist();
    };
    if (initial.scope === 'global') {
      this.withGlobalLock(() => {
        this.reloadGlobal();
        applyUpdate();
      });
    } else {
      applyUpdate();
    }
    return this.get(id);
  }
  saveAi({ scope = 'workspace', id, title, turns }) {
    ensure(scope === 'workspace' || scope === 'global', 'Invalid conversation scope');
    ensure(Array.isArray(turns) && turns.length >= 1 && turns.length <= 100, 'Provide 1 to 100 turns');
    this.reloadGlobal();
    const ts = now();
    const converted = turns.map((turn) => {
      ensure(
        turn &&
          typeof turn.user === 'string' &&
          turn.user.trim() &&
          turn.user.length <= 32000 &&
          typeof turn.assistant === 'string' &&
          turn.assistant.trim() &&
          turn.assistant.length <= 32000,
        'Invalid conversation turn',
      );
      const at = typeof turn.at === 'string' && turn.at.trim() ? turn.at.trim().slice(0, 64) : ts;
      const messages = [{ role: 'user', text: redactSecrets(redact(turn.user)), at }];
      if (Array.isArray(turn.toolCalls) && turn.toolCalls.length) {
        ensure(turn.toolCalls.length <= 50, 'Too many tool calls in one turn');
        const calls = turn.toolCalls.map((tc) => {
          ensure(tc && typeof tc.name === 'string' && tc.name.trim(), 'Invalid tool call');
          return {
            name: redactSecrets(tc.name.trim().slice(0, 120)),
            ...(typeof tc.target === 'string' && tc.target.trim()
              ? { target: redactSecrets(tc.target.trim().slice(0, 480)) }
              : {}),
            ...(typeof tc.status === 'string' && tc.status.trim()
              ? { status: redactSecrets(tc.status.trim().slice(0, 60)) }
              : {}),
            ...(typeof tc.summary === 'string' && tc.summary.trim()
              ? { summary: redactSecrets(redact(tc.summary.trim().slice(0, 1000))) }
              : {}),
          };
        });
        messages.push({
          role: 'tool',
          text: calls
            .map((c) => [c.name, c.target, c.status, c.summary].filter(Boolean).join(' · '))
            .join('\n'),
          calls,
          at,
        });
      }
      messages.push({ role: 'assistant', text: redactSecrets(redact(turn.assistant)), at });
      return { complete: true, messages };
    });
    const applySave = () => {
      const store = scope === 'global' ? this.globalData : this.data;
      const persist = (branchId) => (scope === 'global' ? this.persistGlobal([branchId]) : this.persist());
      if (id) {
        const existing = store.branches.find((b) => b.id === id && b.host === 'ai');
        ensure(existing, 'Unknown AI conversation in this scope');
        if (title !== undefined) {
          ensure(validTitle(title), 'Invalid title');
          existing.title = redactSecrets(redact(title.trim()));
        }
        existing.log.turns.push(...converted);
        existing.log.digest = versionOf(existing.log.turns);
        existing.log.at = ts;
        store.selected = existing.id;
        persist(existing.id);
        return {
          id: existing.id,
          scope,
          title: existing.title,
          turns: existing.log.turns.length,
          version: existing.log.digest,
          at: existing.log.at,
        };
      }
      ensure(validTitle(title), 'Invalid title');
      ensure(store.branches.length < 100, 'Archive externally and remove unused branches');
      const cleanTitle = redactSecrets(redact(title.trim()));
      const branch = {
        id: uid(),
        host: 'ai',
        scope,
        savedByAi: true,
        title: cleanTitle,
        workspace: scope === 'workspace' ? this.cfg.root : null,
        log: { turns: converted, digest: versionOf(converted), at: ts },
        evidence: [],
      };
      store.branches.push(branch);
      store.selected = branch.id;
      persist(branch.id);
      return {
        id: branch.id,
        scope,
        title: branch.title,
        turns: branch.log.turns.length,
        version: branch.log.digest,
        at: branch.log.at,
      };
    };
    if (scope === 'global') {
      return this.withGlobalLock(() => {
        this.reloadGlobal();
        return applySave();
      });
    }
    return applySave();
  }
  slice({ id, turn, version }) {
    this.refresh();
    const c = this.get(id);
    ensure(version === c.version, 'History changed. Preview again.');
    ensure(Number.isInteger(turn) && turn > 0 && c.turns[turn - 1]?.complete, 'Select a complete reply');
    return {
      ...c,
      skipped: turn < c.turns.length ? undefined : c.skipped,
      turns: c.turns.slice(0, turn),
      evidence: c.evidence.filter((e) => e.turn <= turn),
    };
  }
  branch(params, baseline) {
    const c = this.slice(params);
    const evidence = structuredClone(c.evidence).map((e) => {
      if (e?.diffFile && e.diff !== undefined) {
        const { diff, ...rest } = e;
        return rest;
      }
      return e;
    });
    return {
      id: uid(),
      host: 'orbit',
      title: `Fork · ${params.turn} · ${clip(c.title, 100)}`,
      parent: c.id,
      parentTitle: c.title,
      parentHost: c.host,
      parentNativeId: c.nativeId,
      forkTurn: params.turn,
      forkDepth: c.forkDepth + 1,
      sourceVersion: c.version,
      parentWorkspace: c.workspace,
      baseline,
      log: { turns: structuredClone(c.turns), at: now(), digest: versionOf(c.turns), skipped: c.skipped },
      evidence,
    };
  }
  retain(branch) {
    ensure(this.data.branches.length < 100, 'Archive externally and remove unused branches');
    this.data.branches.push(branch);
    this.data.selected = branch.id;
    this.persist();
    return this.get(branch.id);
  }
  importCopy({ text, title }) {
    ensure(
      validTitle(title) && typeof text === 'string' && text.trim() && text.length <= 100000,
      'Enter a public text export',
    );
    const turns = [{ complete: true, messages: [{ role: 'export', text: redact(text) }] }];
    return this.retain({
      id: uid(),
      title: redact(title),
      host: 'orbit',
      copy: true,
      log: { turns, digest: versionOf(turns), at: now() },
      evidence: [],
    });
  }
  append({ id, user, assistant }) {
    const branch = this.data.branches.find((b) => b.id === id);
    ensure(
      branch && [user, assistant].every((t) => typeof t === 'string' && t.trim() && t.length <= 24000),
      'Explicitly enter user and public reply in an Orbit branch',
    );
    branch.log.turns.push({
      complete: true,
      messages: [
        { role: 'user', text: redact(user), at: now() },
        { role: 'assistant', text: redact(assistant), at: now() },
      ],
    });
    branch.log.digest = versionOf(branch.log.turns);
    branch.log.at = now();
    return this.update({ id, turn: branch.log.turns.length, select: true });
  }
  record(id, evidence) {
    const branch = this.data.branches.find((b) => b.id === id);
    if (!branch) return;
    const entry = { ...evidence, turn: branch.log.turns.length, at: now() };
    if (typeof entry.diff === 'string' && entry.diff.length) {
      const diffFile = this.writeDiff(entry.diff);
      if (diffFile) {
        delete entry.diff;
        entry.diffFile = diffFile;
      }
    }
    branch.evidence.push(entry);
    const dropped =
      branch.evidence.length > 30 ? branch.evidence.slice(0, branch.evidence.length - 30) : [];
    branch.evidence = branch.evidence.slice(-30);
    this.cleanupUnreferencedDiffs(dropped.map((e) => e?.diffFile).filter(Boolean));
    this.persist();
  }
  preview(params, context = '') {
    const c = this.slice(params);
    const t = translator(params.locale);
    const { text, ...range } = markdown(c.turns, params.compact, t);
    const body = `# Orbit · ${path.basename(this.cfg.root)} · ${t.value('host', c.host)} · 1–${params.turn}\n\n> ${t('handoffSafety')}\n> ${t('handoffExclusions')}\n\n${text}${context ? '\n\n## ' + t('currentProject') + '\n' + context : ''}`;
    const id = uid(),
      until = Date.now() + 3 * 60_000;
    const snapshot = {
      id,
      until,
      body,
      range,
      branch: c.id,
      turn: params.turn,
      version: c.version,
      digest: hash(body),
      session: params.session,
      project: this.cfg.projectId,
    };
    for (const [key, value] of this.previews)
      if (value.until < Date.now() || value.session === params.session) this.previews.delete(key);
    this.previews.set(id, snapshot);
    return snapshot;
  }
  // No bearer snapshot identifier. Only a live, authenticated call can be answered,
  // and the operator must select the exact preview for that pending call locally.
  read(session, timeout = 55_000) {
    ensure(
      session && ![...this.pending.values()].some((r) => r.session === session),
      'Only one live handoff request per session',
    );
    const id = uid(),
      until = Date.now() + timeout;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        this.pending.delete(id);
        reject(new Error('Local handoff approval expired'));
      }, timeout);
      this.pending.set(id, {
        id,
        session,
        until,
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
    });
  }
  grant({ id, preview, digest, session, allow }) {
    const request = this.pending.get(id);
    ensure(
      request && request.session === session && request.until > Date.now(),
      'No matching live handoff request',
    );
    if (!allow) {
      this.cancel(session);
      return;
    }
    const item = this.previews.get(preview);
    ensure(
      item &&
        item.digest === digest &&
        item.session === session &&
        item.until > Date.now() &&
        item.project === this.cfg.projectId,
      'Preview missing, expired or mismatched',
    );
    this.slice({ id: item.branch, version: item.version, turn: item.turn });
    this.pending.delete(id);
    this.previews.delete(preview);
    request.resolve({ markdown: item.body, version: item.digest, range: item.range });
    return item.branch;
  }
}
