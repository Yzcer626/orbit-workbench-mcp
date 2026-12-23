import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { ensure, load, save } from './common.mjs';
import { en } from '../ui/locales/en.js';

const policy = z.strictObject({ mode: z.enum(['review', 'turbo']) });
const update = policy.extend({ scope: z.literal('global').optional(), session: z.string().optional() });
const file = (storage) => path.join(storage, 'permissions.json');

// Re-read for every request: multiple projects can share the same Orbit home.
// A legacy string (including 'turbo') only authorized fixed, trusted recipes.
// Never silently turn it into permission to run arbitrary shell commands.
export function globalMode(storage) {
  const saved = policy.safeParse(load(file(storage), null));
  return saved.success ? saved.data.mode : 'review';
}

export class Permissions {
  constructor(cfg) {
    this.cfg = cfg;
  }
  resolve() {
    return {
      mode: globalMode(this.cfg.storage),
      source: 'global',
      reason: this.cfg.readOnly ? en['reason.readOnly'] : '',
    };
  }
  update(input) {
    const { mode } = update.parse(input);
    save(file(this.cfg.storage), { mode });
  }
  evaluate() {
    ensure(!this.cfg.readOnly, 'Read only');
    ensure(fs.realpathSync.native(this.cfg.root) === this.cfg.root, 'Workspace root changed');
    const { mode, source } = this.resolve();
    const automatic = mode === 'turbo';
    return {
      mode,
      source,
      action: automatic ? 'run' : 'ask',
      reason: automatic ? en['reason.turbo'] : en['reason.review'],
    };
  }
}
