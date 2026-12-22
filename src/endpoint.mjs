import { createHmac, randomBytes } from 'node:crypto';
import path from 'node:path';
import { ensure, load, save } from './common.mjs';

// The tray reads only this project-local file, never the seed or the console key.
export const endpointFile = (cfg) => path.join(cfg.state, 'endpoint.json');
export const readEndpoint = (cfg) => load(endpointFile(cfg), {});

export function oauthEnabled(cfg) {
  try {
    return readEndpoint(cfg)?.oauthEnabled === true;
  } catch {
    return false;
  }
}

export function saveEndpoint(cfg, resource, enabled) {
  ensure(typeof enabled === 'boolean', 'Expected a boolean oauthEnabled');
  save(endpointFile(cfg), { oauthEnabled: enabled, mcpPath: resource.pathname, endpoint: resource.href });
}

// Called under the existing workspace lock. Changing the toggle does not change
// the profile identity used by saved grants or the endpoint's seed.
export function initializeEndpoint(cfg) {
  const file = path.join(cfg.state, 'credentials.json');
  const credentials = load(file, {});
  if (!credentials.mcp_path_seed) {
    credentials.mcp_path_seed = randomBytes(32).toString('hex');
    save(file, credentials);
  }
  const key = createHmac('sha256', credentials.mcp_path_seed)
    .update('gemini-local-mcp-endpoint-v1')
    .digest('base64url')
    .slice(0, 32);
  const resource = new URL(`/${key}/mcp`, cfg.issuer);
  saveEndpoint(cfg, resource, oauthEnabled(cfg));
  return resource;
}
