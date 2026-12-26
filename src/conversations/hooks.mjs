import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { ensure, hash, loadSafe, save, uid } from '../common.mjs';
import { projectState } from '../startup/config.mjs';
import { sourcePath, nativeId, coversTranscript, transcriptKey } from './transcripts.mjs';

const eventName = (event) => event.hookEventName || event.eventName || event.eventType;
function workspace(event) {
  const paths = event.workspacePaths;
  ensure(
    Array.isArray(paths) && paths.length === 1 && path.isAbsolute(paths[0]),
    'Hook workspace mismatch',
  );
  return fs.realpathSync.native(paths[0]);
}
function activity(event) {
  const name = eventName(event);
  ensure(['SessionStart', 'PreInvocation', 'Stop'].includes(name), 'Unsupported hook event');
  if (event.rootConversationId && event.rootConversationId !== event.conversationId) return false;
  if (name === 'PreInvocation' && event.invocationNum !== 0) return false;
  const { conversationId, transcriptPath } = event;
  ensure(
    conversationId && path.isAbsolute(transcriptPath) && nativeId(transcriptPath) === conversationId,
    'Hook ID mismatch',
  );
  return true;
}
// A hook is a refresh hint, not authorization. Never persist hook stdin (it can
// contain prompts) or use it to add a directory to the operator's allowlist.
export function signalHistory(cfg, host, event) {
  if (!activity(event)) return;
  ensure(workspace(event) === cfg.root, 'Hook workspace mismatch');
  notifyHistory(cfg, host, event);
}
function notifyHistory(cfg, host, event) {
  const { conversationId, transcriptPath: file } = event;
  const start = eventName(event) !== 'Stop';
  const sources =
    loadSafe(path.join(cfg.state, 'conversations.json'), {}, (v) =>
      v && typeof v === 'object' && !Array.isArray(v) ? v : ensure(false, 'Invalid conversations'),
    ).sources || [];
  const source = sources.find((s) => {
    if (s.host !== host) return false;
    try {
      return coversTranscript(cfg, s, conversationId, file);
    } catch {
      // A disconnected drive or deleted log must not mask other sources.
      return false;
    }
  });
  ensure(source, 'Connect the source in the local console first');
  if (!start || fs.existsSync(file)) ensure(sourcePath(cfg, file) === file, 'Source path changed');
  const hintFile = path.join(cfg.state, 'refresh.json');
  const prev = loadSafe(hintFile, {}, (v) =>
    v && typeof v === 'object' && !Array.isArray(v) ? v : ensure(false, 'Invalid hint'),
  );
  const hint = { revision: uid(), source: source.id, key: transcriptKey(cfg, host, file) };
  // A background Stop must not steal focus, even if it arrives before Orbit polls.
  const focus = host === 'app' && start ? hint : prev.focus;
  const prior = Array.isArray(prev.events)
    ? prev.events
    : prev.source && prev.key
      ? [{ revision: prev.revision, source: prev.source, key: prev.key }]
      : [];
  const events = [
    hint,
    ...prior.filter(
      (e) =>
        e &&
        typeof e === 'object' &&
        e.source &&
        e.key &&
        !(e.source === hint.source && e.key === hint.key),
    ),
  ].slice(0, 20);
  save(hintFile, { ...hint, focus, events });
}
async function readEvent() {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    text += chunk;
    ensure(text.length <= 1024 * 1024, 'Hook payload too large');
  }
  try {
    const event = JSON.parse(text);
    // Host examples use ~/ and forward slashes even for local log paths.
    if (typeof event.transcriptPath === 'string') {
      const file = event.transcriptPath;
      event.transcriptPath = /^~[\\/]/.test(file)
        ? path.join(os.homedir(), file.slice(2))
        : path.normalize(file);
    }
    return event;
  } catch {
    throw Error('Invalid hook event');
  }
}
function acknowledge(event) {
  process.stdout.write(JSON.stringify(event && eventName(event) === 'Stop' ? { decision: 'stop' } : {}));
}
export async function hookInput(cfg, host) {
  const event = await readEvent();
  signalHistory(cfg, host, event);
  acknowledge(event);
}

// Record a fallback for a just-created conversation that the App hasn't
// indexed yet. A hook never switches a service or authorizes a log source.
export async function pluginHook(storage) {
  let event;
  try {
    event = await readEvent();
    if (!activity(event)) return;
    const selector = path.join(storage, 'panel.json');
    const hint = path.join(storage, 'panel-activity.json');
    const start = eventName(event) !== 'Stop';
    if (event.workspacePaths?.length !== 1) {
      if (start) {
        save(hint, {});
        save(selector, {});
      }
      return;
    }
    if (process.platform === 'win32' && !/^[a-z]:[\\/]/i.test(event.workspacePaths[0])) return;
    const root = workspace(event);
    const state = projectState(storage, root);
    const projectId = path.basename(state);
    if (start) {
      save(hint, { id: hash(event.conversationId.toLowerCase()), root, at: Date.now() });
      const paired = fs.existsSync(path.join(state, 'panel.json'));
      save(selector, paired ? { projectId, native: event.conversationId.slice(0, 8) } : {});
    }
    if (fs.existsSync(path.join(state, 'conversations.json')))
      notifyHistory({ root, state, projectId }, 'app', event);
  } catch {
    // Missing, unapproved or unrelated transcripts must never interrupt the host.
  } finally {
    acknowledge(event);
  }
}
