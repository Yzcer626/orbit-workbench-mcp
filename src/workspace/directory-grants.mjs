import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { base, projectLocation } from '../startup/config.mjs';
import { Workspace } from './workspace.mjs';
import { ensure, inside, now, uid } from '../common.mjs';

export const GRANT_SCOPES = ['read', 'write', 'exec'];
export const DEFAULT_TTL_MINUTES = 30;
export const MIN_TTL_MINUTES = 1;
export const MAX_TTL_MINUTES = 1440;
export const MAX_ACTIVE_GRANTS = 10;

const scopeSchema = z.enum(['read', 'write', 'exec']);
const createSchema = z.strictObject({
  root: z.string().min(1).refine(path.isAbsolute, 'Select an absolute directory path'),
  label: z.string().trim().max(120).optional(),
  scopes: z.array(scopeSchema).min(1).max(3).default(['read']),
  ttlMinutes: z.number().int().min(MIN_TTL_MINUTES).max(MAX_TTL_MINUTES).default(DEFAULT_TTL_MINUTES),
});

function formatView(entry) {
  return {
    id: entry.id,
    root: entry.root,
    label: entry.label,
    scopes: [...entry.scopes],
    createdAt: entry.createdAt,
    expiresAt: entry.expiresAt,
    remainingMs: Math.max(0, entry.expiresAt - Date.now()),
  };
}

// Memory-only, workspace-scoped temporary directory grants.
// Grants are intentionally never persisted so restarts always fail closed.
export class DirectoryGrants {
  constructor(cfg, { onRevoke, onAudit } = {}) {
    this.cfg = cfg;
    this.onRevoke = onRevoke;
    this.onAudit = onAudit;
    this.grants = new Map();
  }

  create(input) {
    this.prune();
    const parsed = createSchema.parse(input);
    let location;
    try {
      location = projectLocation(parsed.root, this.cfg.storage, this.cfg.filename);
    } catch (error) {
      if (['ENOENT', 'ENOTDIR', 'EACCES', 'EPERM'].includes(error.code)) {
        throw new Error('Folder not found or inaccessible. Check the path.');
      }
      throw error;
    }
    ensure(location.root !== this.cfg.root, 'Directory is already the active workspace');
    const orbitRoot = fs.realpathSync.native(base);
    ensure(
      !inside(orbitRoot, location.root) && !inside(location.root, orbitRoot),
      'Directory overlaps the Orbit installation',
    );
    ensure(
      ![...this.grants.values()].some((g) => g.root === location.root),
      'Directory already has an active grant',
    );
    ensure(
      this.grants.size < MAX_ACTIVE_GRANTS,
      `At most ${MAX_ACTIVE_GRANTS} active directory grants allowed`,
    );
    const id = uid();
    const state = path.join(this.cfg.state, 'grants', id);
    const scopes = new Set(parsed.scopes);
    const createdAt = Date.now();
    const expiresAt = createdAt + parsed.ttlMinutes * 60 * 1000;
    const label = parsed.label || path.basename(location.root) || location.root;
    const ws = new Workspace({
      ...this.cfg,
      root: location.root,
      state,
      projectId: location.projectId,
    });
    const entry = {
      id,
      root: location.root,
      label,
      scopes,
      createdAt,
      expiresAt,
      revoked: false,
      revokedAt: null,
      ws,
    };
    this.grants.set(id, entry);
    this.onAudit?.('grant_created', id, 'directory_grant', {
      at: now(),
      root: entry.root,
      scopes: [...scopes],
      ttlMinutes: parsed.ttlMinutes,
    });
    return formatView(entry);
  }

  list() {
    this.prune();
    return [...this.grants.values()].map(formatView);
  }

  get(id) {
    ensure(typeof id === 'string' && id.length > 0, 'Invalid directory grant ID');
    const entry = this.grants.get(id);
    ensure(entry && !entry.revoked, 'Directory grant not found or revoked');
    if (Date.now() >= entry.expiresAt) {
      this._remove(entry, 'expired');
      throw new Error('Directory grant expired');
    }
    return entry;
  }

  resolveWorkspace(id, requiredScope) {
    const entry = this.get(id);
    ensure(
      GRANT_SCOPES.includes(requiredScope) && entry.scopes.has(requiredScope),
      `Directory grant does not allow ${requiredScope}`,
    );
    ensure(fs.realpathSync.native(entry.root) === entry.root, 'Directory grant root changed');
    return { grant: formatView(entry), ws: entry.ws, entry };
  }

  revoke(id, reason = 'revoked') {
    const entry = this.grants.get(id);
    ensure(entry && !entry.revoked, 'Unknown directory grant');
    this._remove(entry, reason);
    return { id, revoked: true, reason };
  }

  revokeAll(reason = 'workspace_switched') {
    const entries = [...this.grants.values()];
    for (const entry of entries) {
      this._remove(entry, reason);
    }
    return entries.length;
  }

  prune() {
    const timestamp = Date.now();
    let count = 0;
    for (const entry of [...this.grants.values()]) {
      if (timestamp >= entry.expiresAt) {
        this._remove(entry, 'expired');
        count++;
      }
    }
    return count;
  }

  _remove(entry, reason) {
    if (entry.revoked) return;
    entry.revoked = true;
    entry.revokedAt = Date.now();
    this.grants.delete(entry.id);
    try {
      this.onRevoke?.(entry, reason);
    } catch {
      // Never let a revoke listener block cleanup of remaining grants.
    }
    try {
      fs.rmSync(entry.ws.cfg.state, { recursive: true, force: true });
    } catch {
      /* Best-effort cleanup of grant state folder. */
    }
    this.onAudit?.(reason, entry.id, 'directory_grant', { root: entry.root });
  }
}
