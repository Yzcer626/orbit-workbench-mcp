#!/usr/bin/env node
import path from 'node:path';
import fs from 'node:fs';
import { parseArgs } from 'node:util';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { defaultConfig, demoConfig, getConfig, home, init } from './config.mjs';
import { Workbench } from './workbench.mjs';
import { serve } from './http.mjs';
import { buildMcp } from './mcp.mjs';
import { atomic, ensure, hash } from './common.mjs';

async function main() {
  const {
    values,
    positionals: [command = 'help', target],
  } = parseArgs({ options: { config: { type: 'string' } }, allowPositionals: true });
  let filename = values.config ? path.resolve(values.config) : defaultConfig;
  if (command === 'work') {
    ensure(target && !values.config, 'Pass a project directory to work (without --config)');
    const root = fs.realpathSync.native(path.resolve(target));
    filename = path.join(home, 'profiles', hash(root).slice(0, 24) + '.json');
    if (!fs.existsSync(filename)) init(root, filename);
  }
  if (command === 'init') {
    ensure(target, 'Pass a project directory to init');
    console.log('Created:', init(path.resolve(target), filename));
    return;
  }
  if (!['work', 'demo', 'serve', 'stdio', 'console', 'doctor'].includes(command)) {
    console.log(
      'node src/cli.mjs init <project> | work <project> | demo | serve | stdio | doctor | console [--config <file>]',
    );
    return;
  }
  const isDemo =
    command === 'demo' || (command !== 'work' && !values.config && !fs.existsSync(defaultConfig));
  const cfg = getConfig(isDemo ? demoConfig : filename);
  if (command === 'work')
    ensure(cfg.root === fs.realpathSync.native(path.resolve(target)), 'Profile directory mismatch');
  const link = path.join(home, `console-${cfg.adminPort}.txt`);
  if (command === 'console') {
    ensure(fs.existsSync(link), 'No running workbench. Start it first.');
    console.log(fs.readFileSync(link, 'utf8'));
    return;
  }
  if (command === 'doctor') {
    console.log({
      node: process.version,
      project: cfg.root,
      config: cfg.filename,
      state: cfg.state,
      mode: cfg.publicOrigin ? 'remote OAuth' : 'loopback',
      admin: cfg.admin,
      endpoint: cfg.issuer + '/mcp',
      browser: cfg.browser,
      browserOrigins: cfg.browserOrigins,
      recipes: Object.entries(cfg.commands).map(([name, c]) => ({
        name,
        available: fs.existsSync(c.executable),
      })),
    });
    return;
  }
  const stdio = command === 'stdio';
  const w = new Workbench(cfg);
  const service = await serve(w, stdio);
  const url = `${cfg.admin}/#${service.key}`;
  try {
    atomic(link, url);
  } catch (e) {
    await service.close();
    throw e;
  }
  let closing = false;
  const stop = async () => {
    if (closing) return;
    closing = true;
    if (fs.existsSync(link) && fs.readFileSync(link, 'utf8') === url) fs.unlinkSync(link);
    await service.close();
  };
  for (const signal of ['SIGINT', 'SIGTERM'])
    process.once(signal, () => {
      stop().finally(() => process.exit(0));
    });
  if (stdio) {
    const api = buildMcp(w);
    api.server.onclose = () => {
      stop().finally(() => process.exit(0));
    };
    process.stdin.once('end', () => {
      void api.close();
    });
    await api.connect(new StdioServerTransport());
  } else {
    console.log(
      `\n  ORBIT  /  ${isDemo ? 'PLAYGROUND' : 'WORKSPACE'}\n  Project    ${cfg.root}\n  Config     ${cfg.filename}\n  MCP        ${cfg.issuer}/mcp\n  Console    ${url}\n\n  Keep the console URL private. Ctrl+C to stop.\n`,
    );
  }
}
main().catch((err) => {
  console.error('Orbit:', err.message);
  process.exitCode = 1;
});
