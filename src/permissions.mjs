import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ensure, load, save } from './common.mjs';
import { en } from '../shared/i18n/en.js';

const mode = z.enum(['review', 'sandbox', 'workspace', 'turbo']);
export const isolatedMode = (value) => value === 'sandbox' || value === 'workspace';
const policy = z.strictObject({ version: z.literal(2), mode });
const update = z.strictObject({
  mode,
  scope: z.literal('global').optional(),
  expectedMode: mode.optional(),
});
const file = (storage) => path.join(storage, 'permissions.json');

const modeCache = new Map();
// A pre-v2 Turbo grant did not cover edits, Git or previously read-only
// workspaces. Never widen a saved grant on upgrade. Re-read across services.
export function globalMode(storage) {
  const target = file(storage);
  let key = 'missing';
  try {
    const stat = fs.statSync(target);
    key = `${stat.ino}:${stat.mtimeMs}:${stat.size}`;
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err;
  }
  const cached = modeCache.get(target);
  if (cached && cached.key === key) return cached.mode;
  let resolved = 'review';
  if (key !== 'missing') {
    try {
      const saved = policy.safeParse(load(target, null));
      resolved = saved.success ? saved.data.mode : 'review';
    } catch (error) {
      if (!(error instanceof SyntaxError)) throw error;
    }
  }
  if (modeCache.size > 64) modeCache.clear();
  modeCache.set(target, { key, mode: resolved });
  return resolved;
}

export class Permissions {
  constructor(cfg) {
    this.cfg = cfg;
  }
  resolve() {
    return { mode: globalMode(this.cfg.storage), source: 'global' };
  }
  update(input) {
    const { mode, expectedMode } = update.parse(input);
    this.evaluate({ expectedMode });
    const target = file(this.cfg.storage);
    save(target, { version: 2, mode });
    modeCache.delete(target);
  }
  evaluate({ external = false, expectedMode } = {}) {
    ensure(fs.realpathSync.native(this.cfg.root) === this.cfg.root, 'Workspace root changed');
    const { mode, source } = this.resolve();
    ensure(
      expectedMode === undefined || mode === expectedMode,
      'Permissions changed; request a new review',
    );
    ensure(!external || mode !== 'sandbox', 'Sandbox blocks operations outside the workspace');
    return { mode, source, action: mode === 'review' ? 'ask' : 'run', reason: en[`reason.${mode}`] };
  }
}
