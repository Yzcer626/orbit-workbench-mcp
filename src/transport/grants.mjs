import fs from 'node:fs';
import path from 'node:path';
import { z } from 'zod';
import { load, save, ensure, removeIfExists } from '../common.mjs';
import { profileId } from '../startup/config.mjs';

export const officialRedirect = (raw) =>
  /^https:\/\/oauth-redirect(?:-sandbox|-test)?\.googleusercontent\.com\/[ra]\/[A-Za-z0-9._~-]+$/.test(
    raw,
  ) && new URL(raw).href === raw;
const digest = z.string().regex(/^[a-f0-9]{64}$/);
const time = z.number().int().positive();
const registration = z
  .strictObject({
    client_id: z.uuid(),
    redirect_uris: z.array(z.string().refine(officialRedirect)).min(1).max(10),
    client_secret: digest.optional(), // Digest of the high-entropy DCR secret, not the secret.
    client_secret_expires_at: time.optional(),
  })
  .refine((c) => Boolean(c.client_secret) === Boolean(c.client_secret_expires_at));
const grant = z.strictObject({
  clientId: z.union([z.uuid(), z.literal('local')]),
  expiresAt: time,
  refresh: digest.nullable(),
  spent: z.array(digest).max(2000),
  access: z.array(z.tuple([digest, time])).max(16),
});
const snapshot = z.strictObject({
  version: z.literal(1),
  binding: digest,
  clients: z.array(registration).max(100),
  grants: z.array(grant).max(100),
});

// Deliberately serialize a small allowlist, never SDK requests or workbench sessions.
// No plaintext bearer, DCR secret, code, consent, browser data or admin capability.
export class GrantCache {
  constructor(cfg) {
    this.file = path.join(cfg.state, 'grants.json');
    this.binding = profileId(cfg);
    this.remote = !!cfg.publicOrigin;
  }
  clear() {
    removeIfExists(this.file);
  }
  read() {
    if (!fs.existsSync(this.file)) return null;
    try {
      const data = snapshot.parse(load(this.file));
      if (data.binding !== this.binding) {
        this.clear();
        return { reason: 'changed' };
      }
      for (const g of data.grants) {
        const local = g.clientId === 'local';
        const client = data.clients.find((c) => c.client_id === g.clientId);
        ensure(
          local
            ? !this.remote && !g.refresh && g.access.length === 1 && g.access[0][1] === g.expiresAt
            : g.refresh && client,
          'Invalid grant',
        );
        ensure(!client?.client_secret || client.client_secret_expires_at >= g.expiresAt, 'Invalid expiry');
        ensure(
          g.access.every(([, until]) => until <= g.expiresAt),
          'Invalid access',
        );
      }
      return data;
    } catch {
      this.clear();
      return { reason: 'invalid' };
    }
  }
  write(clients, families) {
    if (!families.size) return this.clear();
    const ids = new Set();
    const grants = [];
    for (const { clientId, expiresAt, refresh, spent, access } of families) {
      if (clientId !== 'local') ids.add(clientId);
      grants.push({ clientId, expiresAt, refresh, spent, access });
    }
    save(
      this.file,
      snapshot.parse({
        version: 1,
        binding: this.binding,
        grants,
        clients: [...ids].map((id) => clients.get(id)),
      }),
    );
  }
}
