import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ensure, inside, hash, clip } from '../common.mjs';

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
      /(?:bearer\s+|(?:api[_-]?key|passw(?:or)?d|token|secret|cookie|authorization)["']?\s*[:=]\s*).+/gi,
      '[redacted]',
    )
    .replace(/(?:https?:\/\/[^\s#]+\/#|sk-|gh[pousr]_|github_pat_|AIza)[\w.-]{12,}/g, '[redacted]')
    .replace(/[A-Za-z0-9_-]{40,}(?:\.[A-Za-z0-9_-]+){0,2}/g, '[redacted]')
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
  for (const event of [hint, hint.focus]) if (event?.source === source.id) allowed?.add(event.key);
  const directories = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isDirectory() && uuid.test(e.name))
    .map((e) => path.join(dir, e.name, ...tail))
    .filter((file) => !allowed || allowed.has(transcriptKey(cfg, source.host, file)));
  ensure(
    directories.length <= 500,
    'More than 500 conversations. Authorize individual transcript.jsonl files instead.',
  );
  return directories.filter((file) => fs.existsSync(file) && fs.realpathSync.native(file) === file);
}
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
  if (
    assistant &&
    (row.tool_calls?.length ||
      row.tools?.length ||
      row.partial ||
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
  if (user && /<[A-Z_]+[ >]/.test(content)) {
    const request = content.match(/<USER_REQUEST>([\s\S]*?)<\/USER_REQUEST>/);
    if (!request) return;
    content = request[1];
  }
  const time = row.created_at || row.timestamp || row.at;
  return {
    role: user ? 'user' : 'assistant',
    text: redact(content.trim()),
    at:
      typeof time === 'string' && Number.isFinite(Date.parse(time))
        ? new Date(time).toISOString()
        : undefined,
    final: assistant,
  };
}
function parseLine(data, line, root, expectedId) {
  let row;
  try {
    row = JSON.parse(line);
  } catch {
    data.skipped++;
    return;
  }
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
  const message = visible(row);
  if (message?.role === 'user') {
    data.turns.push({ messages: [message], complete: false });
    return;
  }
  const turn = data.turns.at(-1);
  if (turn && !turn.complete) {
    if (message) {
      turn.messages.push(message);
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
// Revalidate the committed prefix on a changed file before parsing only appended
// complete lines. Keep message bodies in memory, never persist the raw transcript.
export function readTranscript(cfg, file, old, remaining = Infinity) {
  ensure(sourcePath(cfg, file) === file && path.basename(file) === 'transcript.jsonl', 'Invalid source');
  const stat = fs.lstatSync(file);
  ensure(
    stat.isFile() && stat.nlink === 1 && stat.size <= 32 * 1024 * 1024,
    'Expected a regular transcript up to 32 MiB',
  );
  ensure(stat.size <= remaining, 'Index exceeds 96 MiB · select fewer sources');
  const stamp = [stat.dev, stat.ino, stat.birthtimeMs].join(':');
  const version = [stamp, stat.ctimeMs, stat.mtimeMs, stat.size].join(':');
  if (old?.version === version) return old;
  const buf = fs.readFileSync(file);
  const offset = buf.lastIndexOf(10) + 1;
  const append =
    old?.stamp === stamp && offset >= old.offset && hash(buf.subarray(0, old.offset)) === old.digest;
  const data = append
    ? structuredClone(old)
    : { turns: [], skipped: 0, verified: false, nativeId: nativeId(file) };
  const input = new TextDecoder('utf-8', { fatal: true }).decode(
    buf.subarray(append ? old.offset : 0, offset),
  );
  for (const line of input.split('\n')) if (line.trim()) parseLine(data, line, cfg.root, nativeId(file));
  return {
    ...data,
    size: stat.size,
    offset,
    stamp,
    version,
    digest: hash(buf.subarray(0, offset)),
    partial: offset !== buf.length,
    replaced: !!old && !append,
    at: stat.mtime.toISOString(),
  };
}
