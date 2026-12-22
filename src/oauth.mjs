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
import { token, ensure } from './common.mjs';

export function sameSecret(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a),
    right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}
const epoch = () => Math.floor(Date.now() / 1000);
const valid = (entry) => entry && entry.expiresAt > epoch();
const officialRedirect = (raw) =>
  /^https:\/\/oauth-redirect(?:-sandbox|-test)?\.googleusercontent\.com\/[ra]\/[A-Za-z0-9._~-]+$/.test(
    raw,
  ) && new URL(raw).href === raw;
const safe = (s) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
export class Provider {
  constructor(cfg) {
    this.cfg = cfg;
    this.resource = new URL('/mcp', cfg.issuer);
    this.clients = new Map();
    this.sessions = new Map();
    this.access = new Map();
    this.refresh = new Map();
    this.codes = new Map();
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
        if (this.clients.size >= 100) throw new InvalidClientMetadataError('Registration limit reached');
        this.clients.set(client.client_id, client);
        return client;
      },
    };
  }
  reset() {
    for (const map of [this.sessions, this.access, this.refresh, this.codes]) map.clear();
    this.pairing = null;
  }
  prune() {
    for (const map of [this.sessions, this.access, this.refresh, this.codes])
      for (const [key, item] of map) if (!valid(item)) map.delete(key);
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
    this.access.set(value, { clientId: 'local', expiresAt });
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
    const nonce = token();
    this.sessions.set(nonce, { ...params, clientId: client.client_id, expiresAt: epoch() + 300 });
    res.set(
      'Content-Security-Policy',
      "default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'; base-uri 'none'; form-action 'self' https://oauth-redirect.googleusercontent.com https://oauth-redirect-test.googleusercontent.com https://oauth-redirect-sandbox.googleusercontent.com",
    );
    res
      .type('html')
      .send(
        `<!doctype html><html lang="zh-CN"><meta charset="UTF-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>连接 Orbit</title><style>body{font:16px/1.7 system-ui;background:#f4f6f9;color:#163343;margin:10vh auto;padding:24px;max-width:480px}section{background:white;padding:30px;border:1px solid #dde4ec;border-radius:18px}b{color:#007968}input,button{box-sizing:border-box;width:100%;border-radius:10px;padding:14px;font:inherit;border:1px solid #b7c6ca}button{margin-top:18px;color:white;background:#006b60}code{overflow-wrap:anywhere}</style><section><b>ORBIT / MCP</b><h1>允许 Gemini 连接工作区？</h1><p>授权后，客户端可读取允许的项目文件、日志和笔记。改动、运行命令和浏览器操作仍须本机审批。</p><p>仅在你刚刚发起连接并核对回调后继续。</p><code>${safe(params.redirectUri)}</code><form method="post" action="/consent"><input type="hidden" name="nonce" value="${nonce}"><p>从本机控制台获取一次性配对码（5 分钟有效）</p><input name="pair" required type="password" autocomplete="off" placeholder="一次性配对码"><button>授权并返回 Gemini</button></form><p>不同意请关闭此页。不要把配对码发给模型。</p></section></html>`,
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
    return url.href;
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
  async exchangeAuthorizationCode(client, code, _verifier, redirect, resource) {
    const item = this.grant(this.codes, code, client);
    this.codes.delete(code);
    this.check(resource);
    if (redirect !== item.redirectUri) throw new InvalidGrantError('Redirect mismatch');
    const link = token();
    const expiresAt = epoch() + 24 * 3600;
    this.refresh.set(link, { clientId: client.client_id, expiresAt });
    return this.issue(client.client_id, link, expiresAt);
  }
  issue(clientId, link, max) {
    this.prune();
    const session = token(),
      expiresAt = Math.min(max, epoch() + 3600);
    this.access.set(session, { clientId, link, expiresAt });
    return {
      access_token: session,
      token_type: 'Bearer',
      expires_in: expiresAt - epoch(),
      refresh_token: link,
      scope: 'mcp',
    };
  }
  async exchangeRefreshToken(client, link, scopes, resource) {
    this.check(resource, scopes);
    const record = this.grant(this.refresh, link, client);
    return this.issue(client.client_id, link, record.expiresAt);
  }
  async revokeToken(client, request) {
    const entry = this.access.get(request.token) || this.refresh.get(request.token);
    if (!entry || entry.clientId !== client.client_id) return;
    const link = entry.link || request.token;
    this.refresh.delete(link);
    for (const [key, data] of this.access) if (data.link === link) this.access.delete(key);
  }
  async verifyAccessToken(value) {
    const data = this.access.get(value);
    if (!valid(data)) throw new InvalidTokenError('Invalid or expired token');
    return {
      clientId: data.clientId,
      token: value,
      scopes: ['mcp'],
      resource: this.resource,
      expiresAt: data.expiresAt,
    };
  }
}
export function mountAuth(app, provider) {
  const issuerUrl = new URL(provider.cfg.issuer);
  const resourceMetadataUrl = getOAuthProtectedResourceMetadataUrl(provider.resource);
  app.get('/.well-known/oauth-protected-resource', (_req, res) =>
    res.json({
      resource: provider.resource.href,
      authorization_servers: [issuerUrl.href],
      scopes_supported: ['mcp'],
    }),
  );
  app.use(
    mcpAuthRouter({
      provider,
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
        res.redirect(303, provider.consent(req.body.nonce, req.body.pair));
      } catch {
        res.status(403).send('Invalid or expired pairing. Restart linking.');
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
