import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile, spawn } from 'node:child_process';
import { promisify } from 'node:util';
import { once } from 'node:events';
import fs from 'node:fs';
import path from 'node:path';
import { fixture } from './fixture.mjs';
import { base } from '../src/config.mjs';
import { load, save, pause } from '../src/common.mjs';

const run = promisify(execFile);
test('isolated Gemini demo defaults to read only, doctor and panel builder expose no credentials; stop targets the private service', async (t) => {
  const { storage, cfg } = await fixture(t);
  const options = {
    cwd: base,
    windowsHide: true,
    env: { ...process.env, ORBIT_HOME: storage },
    timeout: 30000,
  };
  const node = (...args) => run(process.execPath, args, options);
  const cli = (...args) => node('src/cli.mjs', ...args);
  await node('scripts/panel.mjs');
  const manifest = load(path.join(storage, 'plugins', 'orbit-workbench', 'mcp_config.json'));
  assert.equal(manifest.mcpServers.panel.command, process.execPath);
  // Use an isolated ORBIT_HOME. Prepare the offline demo without listening on default ports.
  await node('--input-type=module', '-e', "import {geminiDemo} from './src/system.mjs'; geminiDemo()");
  const file = path.join(storage, 'gemini-demo.json');
  const config = load(file);
  assert.equal(config.publicOrigin, '');
  assert.equal(config.readOnly, true);
  assert.equal(config.allowPush, false);
  save(file, { ...config, adminPort: cfg.adminPort, mcpPort: cfg.mcpPort });
  const child = spawn(process.execPath, ['src/cli.mjs', 'gemini'], { ...options, stdio: 'ignore' });
  const exited = once(child, 'exit');
  const link = path.join(storage, `console-${cfg.adminPort}.txt`);
  try {
    for (let i = 0; i < 200 && !fs.existsSync(link); i++) await pause(40);
    assert.ok(fs.existsSync(link));
    const secret = new URL(fs.readFileSync(link, 'utf8')).hash.slice(1);
    const out = await cli('doctor', '--config', file);
    assert.equal(out.stdout.includes(secret), false);
    assert.match(out.stdout, /正常，仅核对本机元数据/);
    await assert.rejects(node('scripts/check-gemini.mjs', '--config', file), (error) => {
      assert.equal(error.code, 2);
      assert.ok(!(error.stdout + error.stderr).includes(secret));
      const report = JSON.parse(error.stdout);
      assert.equal(report.preflight, 'loopback-only');
      assert.deepEqual(report.checks, { health: true, resource: true, oauth: true, challenge: true });
      assert.deepEqual(report.evidence, []);
      assert.equal(report.authorized, 0);
      return true;
    });
    save(path.join(storage, 'preferences.json'), { locale: 'en' });
    const english = await cli('doctor', '--config', file);
    assert.match(english.stdout, /OK · local metadata only/);
    assert.doesNotMatch(english.stdout, /未检测到|仅核对|已停用/);
    const stop = await cli('stop', '--config', file);
    assert.ok(!stop.stdout.includes(secret));
    assert.equal((await exited)[0], 0);
    assert.equal(fs.existsSync(link), false);
  } finally {
    if (child.exitCode === null) child.kill();
  }
});
