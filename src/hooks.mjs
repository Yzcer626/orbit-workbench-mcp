import fs from 'node:fs';
import path from 'node:path';
import { ensure, load, save, uid, hash } from './common.mjs';
import { sourcePath, nativeId, discover } from './transcripts.mjs';

// A hook is a refresh hint, not authorization. Never persist hook stdin (it can
// contain prompts) or use it to add a directory to the operator's allowlist.
export function signalHistory(cfg, host, event) {
  const { conversationId, transcriptPath, workspacePaths } = event;
  ensure(
    ['SessionStart', 'Stop'].includes(event.hookEventName || event.eventName || event.eventType),
    'Unsupported hook event',
  );
  ensure(
    Array.isArray(workspacePaths) &&
      workspacePaths.length === 1 &&
      fs.realpathSync.native(workspacePaths[0]) === cfg.root,
    'Hook workspace mismatch',
  );
  const file = sourcePath(cfg, transcriptPath);
  ensure(conversationId && nativeId(file) === conversationId, 'Hook ID mismatch');
  const sources = load(path.join(cfg.state, 'conversations.json'), {}).sources || [];
  const source = sources.find((s) => s.host === host && discover(cfg, s).includes(file));
  ensure(source, 'Connect the source in the local console first');
  save(path.join(cfg.state, 'refresh.json'), {
    revision: uid(),
    source: source.id,
    key: hash([host, cfg.projectId, file].join('\0')),
  });
}
export async function hookInput(cfg, host) {
  let text = '';
  process.stdin.setEncoding('utf8');
  for await (const chunk of process.stdin) {
    text += chunk;
    ensure(text.length <= 1024 * 1024, 'Hook payload too large');
  }
  let event;
  try {
    event = JSON.parse(text);
  } catch {
    throw Error('Invalid hook event');
  }
  signalHistory(cfg, host, event);
  process.stdout.write(JSON.stringify(event.hookEventName === 'Stop' ? { decision: 'stop' } : {}));
}
