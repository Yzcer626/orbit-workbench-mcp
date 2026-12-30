import { timingSafeEqual } from 'node:crypto';
import express from 'express';
import {
  mcpAuthRouter,
  getOAuthProtectedResourceMetadataUrl,
} from '@modelcontextprotocol/sdk/server/auth/router.js';
import { requireBearerAuth } from '@modelcontextprotocol/sdk/server/auth/middleware/bearerAuth.js';
import {
  InvalidClientMetadataError,
  InvalidGrantError,
  InvalidScopeError,
  InvalidTargetError,
  InvalidTokenError,
} from '@modelcontextprotocol/sdk/server/auth/errors.js';
import { inlineStyles, orbitBrandHtml } from '../integrations/styles.mjs';
import path from 'node:path';

import { preferredLocale } from '../startup/preferences.mjs';
import { translator } from '../../shared/i18n/index.js';
import { token, ensure, uid, hash } from '../common.mjs';
import { GrantCache, officialRedirect } from './grants.mjs';
import { oauthEnabled } from './endpoint.mjs';

export function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a),
    right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
const DAY = 86400;
const CLIENT_SECRET_LIFETIME = 365 * DAY;
const REFRESH_IDLE_LIMIT = 90 * DAY;
const MAX_ACTIVE_ACCESS = 16;
const MAX_SPENT_REFRESH = 2000;
const ROTATION_GRACE_MS = 10_000;
const UNUSED_PUBLIC_CLIENT_TTL = 3600;
const epoch = () => Math.floor(Date.now() / 1000);
const valid = (entry) => entry && entry.expiresAt > epoch();
const safe = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export class Provider {
  constructor(cfg, w, reconnect = false, resource) {
    this.w = w;
    this.cfg = cfg;
    this.resource = resource;
    this.clients = new Map();
    this.sessions = new Map();
    this.cache = new GrantCache(cfg);
    this.reconnect = reconnect;
    this.families = new Set();
    this.evidence = [];
    this.grantNumber = 0;
    this.refreshed = new WeakSet();
    this.reason = 'empty';
    this.codes = new Map();
    this.rotationGrace = new Map();
    this.clientRegisteredAt = new Map();
    this.clientsStore = {
      getClient: (key) => this.clients.get(key),
      registerClient: (client) => {
        if (
          !client.redirect_uris.length ||
          client.redirect_uris.length > 10 ||
          !client.redirect_uris.every(officialRedirect)
        )
          throw new InvalidClientMetadataError(
            'Only official Google Connected Apps callbacks are accepted',
          );
        this.prune();
        if (this.clients.size >= 100) this.evictUnusedClient();
        if (this.clients.size >= 100) throw new InvalidClientMetadataError('Registration limit reached');
        if (
          client.token_endpoint_auth_method &&
          !['client_secret_basic', 'client_secret_post', 'none'].includes(client.token_endpoint_auth_method)
        )
          throw new InvalidClientMetadataError(
            'Only client_secret_basic, client_secret_post and none are supported',
          );
        const { client_id, redirect_uris, client_secret, client_secret_expires_at } = client;
        this.clients.set(client_id, {
          client_id,
          redirect_uris,
          client_secret: client_secret && hash(client_secret),
          client_secret_expires_at,
        });
        this.clientRegisteredAt.set(client_id, epoch());
        this.observe('registered', client_id);
        return client;
      },
    };
  }
  // Local, process-only evidence. A DCR client tag correlates restarts, not a Google identity.
  // Never pass request bodies, OAuth responses, tool arguments or session IDs here.
  observe(event, clientId, grant, fields) {
    if (!this.cfg.publicOrigin || clientId === 'local') return;
    this.evidence.push({
      at: new Date().toISOString(),
      event,
      ...(clientId && { client: hash(clientId).slice(0, 16) }),
      ...(grant && { grant: grant.number, restored: !!grant.restored }),
      ...fields,
    });
    if (this.evidence.length > 64) this.evidence.shift();
  }
  restore() {
    if (!this.reconnect) return this.cache.clear();
    const data = this.cache.read();
    if (!data) return;
    if (data.reason) {
      this.reason = data.reason;
      return;
    }
    for (const client of data.clients) this.clients.set(client.client_id, client);
    // Restore authorizations, not session overrides, pending reviews or handoffs.
    for (const grant of data.grants)
      this.families.add({ ...grant, number: ++this.grantNumber, restored: true, sessionId: uid() });
    this.prune();
    for (const grant of this.families) this.observe('restored', grant.clientId, grant);
  }
  status() {
    const grants = [...this.families];
    const lastRequest = Math.max(0, ...grants.map((g) => g.lastRequest || 0));
    const restored = grants.filter((g) => g.restored).length;
    return {
      reconnect: this.reconnect,
      authorized: grants.length,
      restored,
      lastRequest,
      expiresAt: grants.length ? Math.min(...grants.map((g) => g.expiresAt)) : null,
      state: lastRequest ? 'received' : restored ? 'restored' : grants.length ? 'ready' : this.reason,
    };
  }
  persist() {
    if (!this.reconnect) return;
    try {
      this.cache.write(this.clients, this.families);
    } catch {
      // Never acknowledge an issuance/rotation if its durable state is uncertain.
      this.reset();
      this.reason = 'invalid';
      throw new Error('Cannot save MCP grants');
    }
  }
  reset() {
    this.dispose();
    this.reason = 'revoked';
    this.cache.clear();
  }
  dispose() {
    for (const record of this.families) this.w?.endSession(record.sessionId);
    for (const map of [
      this.clients,
      this.sessions,
      this.families,
      this.codes,
      this.rotationGrace,
      this.clientRegisteredAt,
    ])
      map.clear();
    this.evidence.length = 0;
    this.pairing = null;
  }
  clientReferenced(clientId) {
    for (const record of this.families) if (record.clientId === clientId) return true;
    for (const item of this.sessions.values()) if (item.clientId === clientId) return true;
    for (const item of this.codes.values()) if (item.clientId === clientId) return true;
    return false;
  }
  evictUnusedClient() {
    for (const [id] of this.clients) {
      if (this.clientReferenced(id)) continue;
      this.clients.delete(id);
      this.clientRegisteredAt.delete(id);
      return true;
    }
    return false;
  }
  pruneRotationGrace() {
    const now = Date.now();
    for (const [key, entry] of this.rotationGrace) {
      if (entry.expiresAtMs <= now || !this.families.has(entry.record)) this.rotationGrace.delete(key);
    }
  }
  clearRotationGrace(record) {
    for (const [key, entry] of this.rotationGrace) {
      if (entry.record === record) this.rotationGrace.delete(key);
    }
  }
  prune() {
    this.pruneRotationGrace();
    for (const map of [this.sessions, this.codes])
      for (const [key, item] of map) if (!valid(item)) map.delete(key);
    let dirty = false;
    for (const record of this.families) {
      if (!valid(record)) {
        this.families.delete(record);
        this.clearRotationGrace(record);
        this.w?.endSession(record.sessionId);
        this.reason = 'expired';
        dirty = true;
      } else {
        const kept = record.access.filter(([, until]) => until > epoch());
        if (kept.length !== record.access.length) {
          record.access = kept;
          dirty = true;
        }
      }
    }
    const nowSec = epoch();
    for (const [id, client] of this.clients) {
      if (client.client_secret_expires_at && client.client_secret_expires_at <= nowSec) {
        this.clients.delete(id);
        this.clientRegisteredAt.delete(id);
      } else if (!client.client_secret && !this.clientReferenced(id)) {
        const registeredAt = this.clientRegisteredAt.get(id);
        if (registeredAt && registeredAt + UNUSED_PUBLIC_CLIENT_TTL <= nowSec) {
          this.clients.delete(id);
          this.clientRegisteredAt.delete(id);
        }
      }
    }
    if (dirty) this.persist();
  }
  begin(clientId, expiresAt, refresh = null) {
    this.prune();
    ensure(this.families.size < 100 && expiresAt > epoch(), 'Authorization unavailable');
    const sessionId = uid();
    const grant = {
      clientId,
      expiresAt,
      refresh,
      sessionId,
      number: ++this.grantNumber,
      access: [],
      spent: [],
    };
    this.families.add(grant);
    this.w?.openSession(sessionId, clientId === 'local' ? 'Local MCP' : 'Gemini OAuth');
    return grant;
  }
  changeWorkspace(next) {
    // Issued grants authenticate the service. Pending consent and conversation
    // bindings refer to the old root and must not be redeemable in the new one.
    this.pairing = null;
    this.sessions.clear();
    this.codes.clear();
    this.w = next;
    for (const grant of this.families) {
      grant.sessionId = uid();
      next.openSession(grant.sessionId, grant.clientId === 'local' ? 'Local MCP' : 'Gemini OAuth');
    }
  }
  makePairing() {
    this.pairing = { value: token(), expiresAt: epoch() + 300 };
    return this.pairing;
  }
  localToken() {
    ensure(!this.cfg.publicOrigin, 'Only OAuth is enabled in remote mode');
    this.prune();
    const value = token(),
      expiresAt = epoch() + 8 * 3600;
    this.begin('local', expiresAt).access.push([hash(value), expiresAt]);
    this.persist();
    return { value, expiresAt };
  }
  check(resource, scopes) {
    if (resource && resource.href !== this.resource.href)
      throw new InvalidTargetError('Incorrect MCP resource');
    if (scopes?.some((s) => s !== 'mcp')) throw new InvalidScopeError('Only mcp scope supported');
  }
  async authorize(client, params, res) {
    this.prune();
    this.check(params.resource, params.scopes);
    if (
      !officialRedirect(params.redirectUri) ||
      !client.redirect_uris.includes(params.redirectUri) ||
      !/^[\w-]{43}$/.test(params.codeChallenge)
    )
      throw new InvalidGrantError('Invalid callback or challenge');
    const t = translator(preferredLocale(this.cfg.storage));
    const policy = client.client_secret ? 'pair.rememberConfidential' : 'pair.remember';
    const nonce = token();
    this.sessions.set(nonce, { ...params, clientId: client.client_id, expiresAt: epoch() + 300 });
    // A native form POST from a no-referrer document sends Origin: null.
    // Preserve the exact origin, not the OAuth query. The return page keeps no-referrer.
    res.set('Referrer-Policy', 'strict-origin');
    res.set(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
    );
    res.type('html').send(
      `<!doctype html><html lang="${t.locale}"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${t('pair.title')}</title>
<style>${inlineStyles()}</style>
<body class="pair"><section>${orbitBrandHtml()}<small>ORBIT / MCP · ${t('preset.global')} · ${t.value('mode', this.w.permissions.resolve().mode)}</small>
<h1>${safe(t('pair.prompt', { project: path.basename(this.w.cfg.root) }))}</h1>
<p>${t('field.project')} · ${safe(this.w.cfg.projectId)}</p>
<p>${t('pair.service')}</p>
<p>${t('pair.read')} ${t('pair.write')}</p>
<p>${t(this.reconnect ? policy : 'pair.temporary')}</p>
<p>${t('pair.check')}</p><code>${safe(params.redirectUri)}</code>
<form method="post" action="/consent"><input type="hidden" name="nonce" value="${nonce}">
<label for="pair">${t('pair.code')}</label><input id="pair" name="pair" required type="password" autocomplete="off" placeholder="${t('pairingCode')}">
<button>${t('pair.submit')}</button></form><p>${t('pair.cancel')}</p></section></html>`,
    );
  }
  consent(nonce, pair) {
    const session = this.sessions.get(nonce);
    this.sessions.delete(nonce);
    ensure(
      valid(session) && valid(this.pairing) && sameSecret(pair, this.pairing.value),
      'Invalid or expired consent',
    );
    this.pairing = null;
    const code = token();
    this.codes.set(code, { ...session, expiresAt: epoch() + 90 });
    const url = new URL(session.redirectUri);
    url.searchParams.set('code', code);
    if (session.state !== undefined) url.searchParams.set('state', session.state);
    return { location: url.href, clientId: session.clientId };
  }
  grant(map, key, client) {
    const data = map.get(key);
    if (!valid(data) || data.clientId !== client.client_id)
      throw new InvalidGrantError('Invalid or expired grant');
    return data;
  }
  async challengeForAuthorizationCode(client, code) {
    return this.grant(this.codes, code, client).codeChallenge;
  }
  grantExpiry(client) {
    const lifetime = this.reconnect ? (client.client_secret ? REFRESH_IDLE_LIMIT : 30 * DAY) : DAY;
    return Math.min(epoch() + lifetime, client.client_secret_expires_at || Infinity);
  }
  async exchangeAuthorizationCode(client, code, _verifier, redirect, resource) {
    const item = this.grant(this.codes, code, client);
    this.codes.delete(code);
    this.check(resource);
    if (redirect !== item.redirectUri) throw new InvalidGrantError('Redirect mismatch');
    const link = token();
    const until = this.grantExpiry(client);
    return this.issue(this.begin(client.client_id, until, hash(link)), link);
  }
  issue(record, link, refreshed = false) {
    const access_token = token(),
      expiresAt = Math.min(record.expiresAt, epoch() + 3600);
    const entry = [hash(access_token), expiresAt];
    record.access = record.access.filter(([, until]) => until > epoch());
    record.access.push(entry);
    if (record.access.length > MAX_ACTIVE_ACCESS) record.access = record.access.slice(-MAX_ACTIVE_ACCESS);
    this.persist();
    if (refreshed) this.refreshed.add(entry);
    this.observe(refreshed ? 'refresh_token' : 'authorization_code', record.clientId, record, {
      accessExpiresAt: new Date(expiresAt * 1000).toISOString(),
    });
    return {
      access_token,
      token_type: 'Bearer',
      expires_in: expiresAt - epoch(),
      refresh_token: link,
      scope: 'mcp',
    };
  }
  remove(record) {
    this.families.delete(record);
    this.clearRotationGrace(record);
    this.w?.endSession(record.sessionId);
    this.reason = 'revoked';
    this.persist();
  }
  async exchangeRefreshToken(client, link, scopes, resource) {
    this.check(resource, scopes);
    this.prune();
    const key = hash(link);
    const grace = this.rotationGrace.get(key);
    if (
      grace &&
      grace.clientId === client.client_id &&
      this.families.has(grace.record) &&
      valid(grace.record) &&
      grace.expiresAtMs > Date.now()
    ) {
      return {
        ...grace.response,
        expires_in: Math.max(1, grace.accessExpiresAt - epoch()),
      };
    }
    for (const record of this.families) {
      if (record.clientId !== client.client_id) continue;
      if (record.spent.includes(key)) {
        this.remove(record);
        break;
      }
      if (record.refresh !== key) continue;
      // Public clients rotate; replay invalidates the whole authorization, except
      // an in-memory grace window for concurrent refresh races on the just-rotated token.
      // DCR confidential clients authenticate separately and may reuse the refresh token.
      if (!client.client_secret) {
        if (record.spent.length >= MAX_SPENT_REFRESH) {
          this.remove(record);
          throw new InvalidGrantError('Refresh rotation limit reached; reauthorize');
        }
        record.spent.push(key);
        link = token();
        record.refresh = hash(link);
        const issued = this.issue(record, link, true);
        this.clearRotationGrace(record);
        this.rotationGrace.set(key, {
          clientId: client.client_id,
          record,
          response: issued,
          accessExpiresAt: epoch() + issued.expires_in,
          expiresAtMs: Date.now() + ROTATION_GRACE_MS,
        });
        return issued;
      } else if (this.reconnect) {
        record.expiresAt = this.grantExpiry(client);
      }
      return this.issue(record, link, true);
    }
    throw new InvalidGrantError('Invalid or expired grant');
  }
  async revokeToken(client, request) {
    const key = hash(request.token);
    for (const record of this.families) {
      if (record.clientId !== client.client_id) continue;
      if (
        record.refresh === key ||
        record.spent.includes(key) ||
        record.access.some(([digest]) => digest === key)
      )
        return this.remove(record);
    }
  }
  async verifyAccessToken(value) {
    const key = hash(value);
    for (const record of this.families) {
      if (!valid(record)) continue;
      const entry = record.access.find(([digest, until]) => digest === key && until > epoch());
      if (!entry) continue;
      const { clientId, sessionId } = record;
      this.w?.openSession(sessionId, clientId === 'local' ? 'Local MCP' : 'Gemini OAuth');
      return {
        clientId,
        token: value,
        extra: { sessionId, refreshedHere: this.refreshed.has(entry) },
        scopes: ['mcp'],
        resource: this.resource,
        expiresAt: entry[1],
      };
    }
    throw new InvalidTokenError('Invalid or expired token');
  }
  received({ sessionId, refreshedHere }, tool) {
    for (const grant of this.families) {
      if (grant.sessionId !== sessionId) continue;
      grant.lastRequest = Date.now();
      if (tool === 'project_info') this.observe(tool, grant.clientId, grant, { refreshedHere });
    }
  }
}
// A browser can apply form-action to the whole 303 → Google → Gemini chain.
// End the POST on our own origin; start a separate GET from a script-free page.
// Only use the provider's registered and validated target, never a submitted URL.
function returnToGemini(res, location, t) {
  const target = safe(location);
  res.set(
    'Content-Security-Policy',
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
  );
  res.type('html').send(
    `<!doctype html><html lang="${t.locale}"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${t('pair.title')}</title><meta http-equiv="refresh" content="0;url=${target}">
<style>${inlineStyles()}</style></head>
<body class="pair"><section>${orbitBrandHtml()}<h1>${t('pair.returning')}</h1><p>${t('pair.once')}</p>
<a rel="noreferrer" href="${target}">${t('pair.continue')}</a></section></body></html>`,
  );
}
function consentFailedPage(t) {
  return `<!doctype html><html lang="${t.locale}"><head><meta charset="UTF-8">
<meta name="viewport" content="width=device-width,initial-scale=1">
<title>${t('pair.title')}</title><style>${inlineStyles()}</style></head>
<body class="pair"><section>${orbitBrandHtml()}<h1>${t('pair.title')}</h1><p class="danger">${t('pair.failed')}</p></section></body></html>`;
}
export function mountAuth(app, provider) {
  const issuerUrl = new URL(provider.cfg.issuer);
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(provider.resource);
  // Serve only the SDK's path-specific resource metadata. The root document
  // would disclose the derived endpoint to clients that don't know its path.
  function requireLogin(_req, res, next) {
    if (!oauthEnabled(provider.cfg)) return res.sendStatus(404);
    next();
  }
  app.use(['/authorize', '/login', '/register', '/consent'], requireLogin);
  // A failed exchange is different from a browser that never completed the callback.
  // Record only a known client tag and fixed categories; no headers, bodies or errors.
  app.post('/token', (req, res, next) => {
    const basicAuth = /^Basic\s/i.test(req.headers.authorization || '');
    res.once('finish', () => {
      if (res.statusCode < 400) return;
      const client = provider.clients.get(req.body?.client_id);
      provider.observe('token_rejected', client?.client_id, undefined, {
        status: res.statusCode,
        stage: req.client ? 'grant' : 'client',
        method: basicAuth ? 'basic' : typeof req.body?.client_secret === 'string' ? 'post' : 'other',
      });
    });
    next();
  });
  // Match SDK client_secret_basic and client_secret_post authentication against a verifier, not plaintext.
  // Both SDK routes parse the same non-inflated form; a supplied digest is hashed too.
  app.use(
    ['/token', '/revoke'],
    express.urlencoded({ extended: false, inflate: false }),
    (req, _res, next) => {
      if (typeof req.body?.client_secret === 'string')
        req.body.client_secret = hash(req.body.client_secret);
      const auth = req.headers.authorization;
      if (typeof auth === 'string' && /^Basic\s+/i.test(auth)) {
        delete req.headers.authorization;
        const decoded = Buffer.from(auth.replace(/^Basic\s+/i, '').trim(), 'base64').toString('utf8');
        const sep = decoded.indexOf(':');
        if (sep > 0 && !req.body?.client_secret) {
          const formDecode = (part) => {
            try {
              return decodeURIComponent(part.replace(/\+/g, ' '));
            } catch {
              return part;
            }
          };
          const id = formDecode(decoded.slice(0, sep));
          const secret = formDecode(decoded.slice(sep + 1));
          req.body = req.body && typeof req.body === 'object' ? req.body : {};
          if (!req.body.client_id) req.body.client_id = id;
          req.body.client_secret = hash(secret);
        }
      }
      next();
    },
  );
  // Closing sign-in does not disconnect already paired clients.
  app.use('/token', (req, res, next) => {
    if (req.body?.grant_type === 'refresh_token') return next();
    requireLogin(req, res, next);
  });
  app.use(
    mcpAuthRouter({
      provider,
      clientRegistrationOptions: { clientSecretExpirySeconds: CLIENT_SECRET_LIFETIME },
      issuerUrl,
      resourceServerUrl: provider.resource,
      scopesSupported: ['mcp'],
      resourceName: 'Orbit Workbench',
    }),
  );
  app.post(
    '/consent',
    express.urlencoded({ extended: false, limit: '2kb', inflate: false }),
    (req, res) => {
      if (req.headers.origin !== issuerUrl.origin) return res.sendStatus(403);
      try {
        const { location, clientId } = provider.consent(req.body.nonce, req.body.pair);
        res.vary('Accept');
        const html = req.accepts('text/plain', 'text/html') === 'text/html';
        res.once('finish', () => {
          if (res.statusCode === (html ? 200 : 303))
            provider.observe('redirect', clientId, undefined, { via: html ? 'page' : '303' });
        });
        if (html) return returnToGemini(res, location, translator(preferredLocale(provider.cfg.storage)));
        res.redirect(303, location);
      } catch {
        const t = translator(preferredLocale(provider.cfg.storage));
        res.vary('Accept');
        if (req.accepts('text/plain', 'text/html') === 'text/html') {
          res.set(
            'Content-Security-Policy',
            "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; frame-ancestors 'none'; form-action 'none'",
          );
          return res.status(403).type('html').send(consentFailedPage(t));
        }
        res.status(403).type('text').send(t('pair.failed'));
      }
    },
  );
  return requireBearerAuth({
    verifier: provider,
    requiredScopes: ['mcp'],
    resourceMetadataUrl,
    expectedResource: provider.resource,
  });
}
