import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ensure, inside, hash, clip } from '../common.mjs';

const MAX_TRANSCRIPT_BYTES = 32 * 1024 * 1024;
const CHUNK_BYTES = 256 * 1024;

export const sourceRoots = Object.fromEntries(
  ['app', 'ide', 'cli'].map((host) => [
    host,
    path.join(os.homedir(), '.gemini', host === 'app' ? 'antigravity' : `antigravity-${host}`, 'brain'),
  ]),
);
const tail = ['.system_generated', 'logs', 'transcript.jsonl'];
const uuid = /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i;
export function nativeId(file) {
  const dir = path.dirname(path.dirname(path.dirname(file)));
  return uuid.test(path.basename(dir)) && path.join(dir, ...tail) === file ? path.basename(dir) : null;
}
export function redact(text) {
  return text
    .replace(
      /-----BEGIN [^-\n]*PRIVATE KEY-----[\s\S]*?(?:-----END [^-\n]*PRIVATE KEY-----|$)/gi,
      '[private key removed]',
    )
    .replace(
      /(\b(?:api[_-]?key|passw(?:or)?d|token|secret|cookie|authorization)["']?\s*[:=]\s*)(?:"(?:\\.|[^"\\\r\n])*"|'(?:\\.|[^'\\\r\n])*')/gi,
      '$1"[redacted]"',
    )
    .replace(/(\b(?:authorization|cookie)\s*[:=]\s*)(?!["'\s])[^\r\n]+/gi, '$1[redacted]')
    .replace(/\b(bearer\s+)[^\s"',;}\])&]+/gi, '$1[redacted]')
    .replace(
      /(\b(?:api[_-]?key|passw(?:or)?d|token|secret)\s*[:=]\s*)(?!["'\s])[^\s"',;}\])&]+/gi,
      '$1[redacted]',
    )
    .replace(/(?:https?:\/\/[^\s#]+\/#|sk-|gh[pousr]_|github_pat_|AIza)[\w.-]{12,}/g, '[redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, '[redacted]')
    .replace(/[A-Za-z0-9_-]{40,}(?:\.[A-Za-z0-9_-]+){0,2}/g, (match) => {
      if (/^[a-f0-9]{40}$|^[a-f0-9]{64}$/i.test(match)) return match;
      if (
        /^(?:[a-z]+(?:[_-][a-z]+){2,}|[A-Z]+(?:_[A-Z]+){2,}|[A-Za-z][a-z]+(?:[A-Z][a-z]+){3,})$/.test(match)
      )
        return match;
      return '[redacted]';
    })
    .replace(
      /<\s*(thinking|think|analysis|system|system_message|additional_metadata)\b[^>]*>[\s\S]*?(?:<\/\1>|$)/gi,
      '[omitted]',
    );
}
export function sourcePath(cfg, raw) {
  ensure(typeof raw === 'string' && path.isAbsolute(raw), 'Choose an absolute path');
  const file = fs.realpathSync.native(raw);
  ensure(
    !inside(cfg.root, file) && !inside(cfg.state, file) && !inside(file, cfg.root),
    'Keep conversation sources outside the workspace and Orbit state',
  );
  ensure(!fs.lstatSync(raw).isSymbolicLink(), 'Linked sources are not supported');
  return file;
}
export const transcriptKey = (cfg, host, file) => hash([host, cfg.projectId, file].join('\0'));

function sourceTarget(cfg, source) {
  const target = sourcePath(cfg, source.path);
  ensure(target === source.path, 'Source path changed');
  if (fs.statSync(target).isFile()) {
    ensure(path.basename(target) === 'transcript.jsonl', 'Select transcript.jsonl');
    return { file: target };
  }
  const dir = path.basename(target) === 'brain' ? target : path.join(target, 'brain');
  ensure(fs.realpathSync.native(dir) === dir, 'Select a brain directory or its parent');
  return { dir };
}
// SessionStart can precede creation of the first log. Match the exact layout now;
// discover() and readTranscript() still revalidate real files before any read.
export function coversTranscript(cfg, source, id, candidate) {
  const { file, dir } = sourceTarget(cfg, source);
  return (file || path.join(dir, id, ...tail)) === candidate;
}
export function discover(cfg, source, hint = {}) {
  const { file, dir } = sourceTarget(cfg, source);
  if (file) return [file];
  // A shared brain can contain logs without workspace metadata. Filter scoped
  // sources by validated hook keys before opening any transcript.
  const allowed = source.activity && new Set(source.activity);
  const hintEvents = [hint, hint.focus, ...(Array.isArray(hint.events) ? hint.events : [])];
  for (const event of hintEvents) if (event?.source === source.id && event.key) allowed?.add(event.key);
  const candidates = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && uuid.test(e.name))
    .map((e) => path.join(dir, e.name, ...tail))
    .filter((file) => !allowed || allowed.has(transcriptKey(cfg, source.host, file)));
  const existing = [];
  for (const candidate of candidates) {
    if (!fs.existsSync(candidate)) continue;
    ensure(
      existing.length < 500,
      'More than 500 conversations. Authorize individual transcript.jsonl files instead.',
    );
    existing.push(candidate);
  }
  return existing.filter((file) => fs.realpathSync.native(file) === file);
}
const hasTruncatedContent = (row) => {
  const fields = row?.truncated_fields;
  if (Array.isArray(fields)) return fields.includes('content');
  return !!(fields && typeof fields === 'object' && Object.hasOwn(fields, 'content'));
};
function visible(row) {
  if (
    !row ||
    typeof row !== 'object' ||
    row.hidden ||
    row.internal ||
    row.thought === true ||
    row.visibility === 'hidden' ||
    row.isHidden ||
    row.isThought
  )
    return;
  const type = String(row.type || row.role || '').toUpperCase();
  if (row.status && !['DONE', 'COMPLETED', 'SUCCESS'].includes(String(row.status).toUpperCase())) return;
  const user = ['USER_INPUT', 'USER'].includes(type),
    assistant = ['PLANNER_RESPONSE', 'ASSISTANT'].includes(type);
  if (user && row.source && !['USER_EXPLICIT', 'USER'].includes(row.source)) return;
  if (assistant && row.source && row.source !== 'MODEL') return;
  if (!user && !assistant) return;
  const hasToolCalls = !!(row.tool_calls?.length || row.tools?.length);
  if (
    assistant &&
    (row.partial ||
      (row.target && !['USER', 'USER_EXPLICIT'].includes(row.target)) ||
      row.is_intermediate ||
      row.isIntermediate)
  )
    return;
  let content = row.content ?? row.text;
  if (Array.isArray(content))
    content = content
      .filter((p) => p?.type === 'text' && !p.hidden && !p.thought && typeof p.text === 'string')
      .map((p) => p.text)
      .join('\n');
  if (typeof content !== 'string' || !content.trim()) return;
  if (user) {
    const request = content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
    if (request) content = request[1];
    else if (
      /^\s*<(?:SYSTEM_MESSAGE|ADDITIONAL_METADATA|USER_SETTINGS_CHANGE|EPHEMERAL_MESSAGE|CONTEXT|SKILL)\b/i.test(
        content,
      )
    )
      return;
  }
  const time = row.created_at || row.timestamp || row.at;
  return {
    role: user ? 'user' : 'assistant',
    text: redact(content.trim()),
    at:
      typeof time === 'string' && Number.isFinite(Date.parse(time))
        ? new Date(time).toISOString()
        : undefined,
    final: assistant && !hasToolCalls,
  };
}
function checkRowIdentity(data, row, root, expectedId) {
  if (row?.workspacePaths !== undefined) {
    ensure(
      Array.isArray(row.workspacePaths) &&
        row.workspacePaths.length > 0 &&
        row.workspacePaths.every(
          (p) => typeof p === 'string' && path.isAbsolute(p) && !path.relative(root, p),
        ),
      'Workspace mismatch: transcript belongs to another project',
    );
    data.verified = true;
  }
  const id = row?.conversationId || row?.conversation_id;
  if (id) {
    ensure(
      typeof id === 'string' &&
        (!expectedId || expectedId === id) &&
        (!data.nativeId || data.nativeId === id),
      'Conversation ID mismatch',
    );
    if (expectedId && uuid.test(id)) data.nativeId = id;
  }
}
function parseLine(data, line, root, expectedId) {
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    data.skipped++;
    return;
  }
  checkRowIdentity(data, row, root, expectedId);
  const message = visible(row);
  const recordTruncated = (turnIndex, msgIndex) => {
    if (hasTruncatedContent(row) && Number.isInteger(row.step_index)) {
      data.truncated ??= [];
      data.truncated.push({ step: row.step_index, turn: turnIndex, msg: msgIndex, role: message.role });
    }
  };
  if (message?.role === 'user') {
    data.turns.push({ messages: [message], complete: false });
    recordTruncated(data.turns.length - 1, 0);
    return;
  }
  const turn = data.turns.at(-1);
  if (turn && !turn.complete) {
    if (message) {
      turn.messages.push(message);
      recordTruncated(data.turns.length - 1, turn.messages.length - 1);
      turn.complete = message.final;
      return;
    }
    if (['TOOL_RESULT', 'RUN_COMMAND', 'VIEW_FILE', 'ARTIFACT', 'GENERIC'].includes(row?.type)) {
      const summary = [
        row.type,
        ['DONE', 'ERROR', 'FAILED'].includes(row.status) ? row.status : '',
        Number.isInteger(row.exit_code) ? `exit ${row.exit_code}` : '',
      ];
      if (row.type === 'ARTIFACT' && typeof row.name === 'string')
        summary.push(clip(redact(path.basename(row.name)), 100));
      turn.messages.push({ role: 'summary', text: summary.filter(Boolean).join(' ') });
      return;
    }
  }
  data.skipped++;
}
function hashPrefix(fd, endOffset, hasher) {
  const chunk = Buffer.allocUnsafe(Math.min(CHUNK_BYTES, Math.max(1, endOffset)));
  let position = 0;
  while (position < endOffset) {
    const length = Math.min(chunk.length, endOffset - position);
    const bytesRead = fs.readSync(fd, chunk, 0, length, position);
    if (bytesRead === 0) return false;
    hasher.update(chunk.subarray(0, bytesRead));
    position += bytesRead;
  }
  return true;
}
function scanCompleteLines(fd, startOffset, checkSize, onLine, hasher) {
  const chunk = Buffer.allocUnsafe(CHUNK_BYTES);
  const decoder = new TextDecoder('utf-8', { fatal: false });
  let position = startOffset;
  let offset = startOffset;
  let pending = [];
  for (;;) {
    const bytesRead = fs.readSync(fd, chunk, 0, CHUNK_BYTES, position);
    if (bytesRead === 0) break;
    position += bytesRead;
    if (checkSize && checkSize(position) === false) return { offset, totalBytes: position, aborted: true };
    let lineStart = 0;
    for (;;) {
      const nl = chunk.indexOf(10, lineStart);
      if (nl === -1 || nl >= bytesRead) break;
      const slice = chunk.subarray(lineStart, nl + 1);
      if (pending.length) {
        pending.push(slice);
        const lineBytes = Buffer.concat(pending);
        pending = [];
        hasher?.update(lineBytes);
        offset += lineBytes.length;
        onLine(decoder.decode(lineBytes.subarray(0, -1)));
      } else {
        hasher?.update(slice);
        offset += slice.length;
        onLine(decoder.decode(slice.subarray(0, -1)));
      }
      lineStart = nl + 1;
    }
    if (lineStart < bytesRead) pending.push(Buffer.from(chunk.subarray(lineStart, bytesRead)));
  }
  return { offset, totalBytes: position, aborted: false };
}
// When Antigravity truncates visible USER_INPUT or PLANNER_RESPONSE content in
// transcript.jsonl, hydrate only those step indices from the sibling
// transcript_full.jsonl without caching the full raw file in memory.
function fullTranscriptInfo(cfg, file, remaining = Infinity) {
  const fullFile = path.join(path.dirname(file), 'transcript_full.jsonl');
  if (!fs.existsSync(fullFile)) return null;
  let stat;
  try {
    if (sourcePath(cfg, fullFile) !== fullFile) return null;
    stat = fs.lstatSync(fullFile);
  } catch {
    return null;
  }
  if (!stat.isFile() || stat.nlink !== 1 || stat.size > MAX_TRANSCRIPT_BYTES || stat.size > remaining)
    return null;
  return {
    fullFile,
    fullVersion: [stat.dev, stat.ino, stat.birthtimeMs, stat.ctimeMs, stat.mtimeMs, stat.size].join(':'),
  };
}
function hydrateTruncated(cfg, file, data, expectedId, remaining = Infinity, info) {
  if (!data.truncated?.length) return;
  const target = info ?? fullTranscriptInfo(cfg, file, remaining);
  if (!target || data.fullVersion === target.fullVersion) return;
  const { fullFile, fullVersion } = target;
  const needed = new Map();
  for (const item of data.truncated) {
    const list = needed.get(item.step) || [];
    list.push(item);
    needed.set(item.step, list);
  }
  const resolved = new Set();
  const fd = fs.openSync(fullFile, 'r');
  try {
    const scan = scanCompleteLines(
      fd,
      0,
      (total) => total <= MAX_TRANSCRIPT_BYTES,
      (line) => {
        if (!line.trim()) return;
        let row;
        try {
          row = JSON.parse(line);
        } catch {
          return;
        }
        const items = Number.isInteger(row?.step_index) ? needed.get(row.step_index) : undefined;
        if (!items) return;
        checkRowIdentity(data, row, cfg.root, expectedId);
        const message = visible(row);
        if (!message) return;
        for (const item of items) {
          if (item.role !== message.role) continue;
          const target = data.turns[item.turn]?.messages[item.msg];
          if (target && message.text.length > target.text.length) target.text = message.text;
          resolved.add(item);
        }
      },
    );
    if (scan.aborted) return;
  } finally {
    fs.closeSync(fd);
  }
  data.truncated = data.truncated.filter((item) => !resolved.has(item));
  data.fullVersion = data.truncated.length ? fullVersion : undefined;
}
// Revalidate the committed prefix on a changed file before parsing only appended
// complete lines. Keep message bodies in memory, never persist the raw transcript.
export function readTranscript(cfg, file, old, remaining = Infinity) {
  ensure(sourcePath(cfg, file) === file && path.basename(file) === 'transcript.jsonl', 'Invalid source');
  const stat = fs.lstatSync(file);
  ensure(
    stat.isFile() && stat.nlink === 1 && stat.size <= MAX_TRANSCRIPT_BYTES,
    'Expected a regular transcript up to 32 MiB',
  );
  ensure(stat.size <= remaining, 'Index exceeds 96 MiB · select fewer sources');
  const stamp = [stat.dev, stat.ino, stat.birthtimeMs].join(':');
  const version = [stamp, stat.ctimeMs, stat.mtimeMs, stat.size].join(':');
  if (old?.version === version) {
    if (!old.truncated?.length) return old;
    const info = fullTranscriptInfo(cfg, file, remaining - old.size);
    if (!info || old.fullVersion === info.fullVersion) return old;
    const data = structuredClone(old);
    hydrateTruncated(cfg, file, data, nativeId(file), remaining - old.size, info);
    return data;
  }
  const expectedId = nativeId(file);
  const checkSize = (total) => {
    ensure(total <= MAX_TRANSCRIPT_BYTES, 'Expected a regular transcript up to 32 MiB');
    ensure(total <= remaining, 'Index exceeds 96 MiB · select fewer sources');
    return true;
  };
  let append = false;
  let data;
  let digest = createHash('sha256');
  let offset = 0;
  let totalBytes = 0;
  const fd = fs.openSync(file, 'r');
  try {
    if (old?.stamp === stamp && old.offset <= stat.size) {
      const prefixHasher = createHash('sha256');
      if (hashPrefix(fd, old.offset, prefixHasher) && prefixHasher.copy().digest('hex') === old.digest) {
        append = true;
        digest = prefixHasher;
        data = structuredClone(old);
      }
    }
    if (!append) {
      digest = createHash('sha256');
      data = { turns: [], skipped: 0, verified: false, nativeId: expectedId, truncated: [] };
    }
    const scan = scanCompleteLines(
      fd,
      append ? old.offset : 0,
      checkSize,
      (line) => {
        if (line.trim()) parseLine(data, line, cfg.root, expectedId);
      },
      digest,
    );
    offset = scan.offset;
    totalBytes = scan.totalBytes;
  } finally {
    fs.closeSync(fd);
  }
  hydrateTruncated(cfg, file, data, expectedId, remaining - totalBytes);
  return {
    ...data,
    size: totalBytes,
    offset,
    stamp,
    version,
    digest: digest.digest('hex'),
    partial: offset !== totalBytes,
    replaced: !!old && !append,
    at: stat.mtime.toISOString(),
  };
}
