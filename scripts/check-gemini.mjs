// A real endpoint preflight, not a client: never register, pair or refresh on Gemini's behalf.
import path from 'node:path';
import { globalMode } from '../src/permissions.mjs';
import { parseArgs } from 'node:util';
import { getConfig, home } from '../src/startup/config.mjs';
import { runningProfile } from '../src/startup/startup.mjs';
import { readEndpoint } from '../src/transport/endpoint.mjs';

async function discovery(origin, mcpPath) {
  // Keep the private console capability entirely out of this request path.
  const check = async (route, validate, method = 'GET') => {
    try {
      const res = await fetch(origin + route, {
        method,
        redirect: 'error',
        signal: AbortSignal.timeout(10000),
      });
      if (method === 'POST') {
        await res.body?.cancel();
        return res.status === 401 && validate(res.headers.get('www-authenticate') || '');
      }
      return res.status === 200 && validate(await res.json());
    } catch {
      return false;
    }
  };
  const resource = '/.well-known/oauth-protected-resource' + mcpPath;
  const matches = (url) => url === origin || url === origin + '/';
  const supports = (list, value) => Array.isArray(list) && list.includes(value);
  return {
    health: await check('/health', (data) => data.ok === true),
    resource: await check(
      resource,
      (data) => data.resource === origin + mcpPath && data.authorization_servers.some(matches),
    ),
    oauth: await check(
      '/.well-known/oauth-authorization-server',
      (data) =>
        matches(data.issuer) &&
        data.authorization_endpoint === origin + '/authorize' &&
        data.token_endpoint === origin + '/token' &&
        data.registration_endpoint === origin + '/register' &&
        supports(data.response_types_supported, 'code') &&
        supports(data.scopes_supported, 'mcp') &&
        supports(data.grant_types_supported, 'authorization_code') &&
        supports(data.grant_types_supported, 'refresh_token') &&
        supports(data.code_challenge_methods_supported, 'S256'),
    ),
    challenge: await check(
      mcpPath,
      (value) =>
        /^Bearer\s/i.test(value) &&
        value.includes('resource_metadata=' + JSON.stringify(origin + resource)),
      'POST',
    ),
  };
}

try {
  const { values } = parseArgs({ options: { config: { type: 'string' } } });
  const cfg = getConfig(values.config ? path.resolve(values.config) : path.join(home, 'gemini-demo.json'));
  if (
    globalMode(cfg.storage) !== 'review' ||
    path.dirname(cfg.root) !== cfg.storage ||
    !/^(gemini-)?playground-[\w-]+$/.test(path.basename(cfg.root))
  )
    throw new Error('Playground must be inside ORBIT_HOME and running in Approval (review) mode.');
  const running = await runningProfile(cfg, path.join(home, `console-${cfg.adminPort}.txt`));
  if (!running || running.state.root !== cfg.root)
    throw new Error('No matching running Orbit playground found for this config.');
  const { connection, evidence } = running.state;
  const { reconnect, authorized, restored, state } = connection;
  const { mcpPath, oauthEnabled } = readEndpoint(cfg);
  const checks = await discovery(cfg.issuer, mcpPath);
  console.log(
    JSON.stringify(
      {
        checkedAt: new Date().toISOString(),
        preflight: cfg.publicOrigin ? 'https' : 'loopback-only',
        projectId: cfg.projectId,
        checks,
        oauthEnabled,
        reconnect,
        authorized,
        restored,
        state,
        evidence: evidence ?? null,
      },
      null,
      2,
    ),
  );
  if (!Object.values(checks).every(Boolean)) process.exitCode = 1;
  else if (!cfg.publicOrigin || !reconnect || !Array.isArray(evidence)) process.exitCode = 2;
} catch (err) {
  const detail = err instanceof Error && err.message ? ` (${err.message})` : '';
  console.error(
    `Expected a running isolated Orbit playground in Approval mode. Check --config and ORBIT_HOME.${detail}`,
  );
  process.exitCode = 1;
}
