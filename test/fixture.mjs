import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { configure } from '../src/startup/config.mjs';
import { Workbench } from '../src/workbench.mjs';
import { ensure } from '../src/common.mjs';

export async function port() {
  const server = net.createServer();
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await new Promise((resolve) => server.close(resolve));
  return port;
}
export async function fixture(t, extra = {}) {
  const parent = fs.realpathSync.native(os.tmpdir());
  const folder = fs.mkdtempSync(path.join(parent, 'orbit-test-'));
  const root = path.join(folder, 'project'),
    storage = path.join(folder, 'cache');
  fs.mkdirSync(root);
  const raw = { root, adminPort: await port(), mcpPort: await port(), ...extra };
  const cfg = configure(raw, storage);
  const w = new Workbench(cfg);
  const write = (rel, data) => {
    const dest = path.join(root, rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.writeFileSync(dest, data);
  };
  t.after(async () => {
    await w.close();
    const resolved = fs.realpathSync.native(folder);
    ensure(
      resolved === folder &&
        path.dirname(resolved) === parent &&
        /^orbit-test-\w{6}$/.test(path.basename(resolved)),
      'Unexpected test folder',
    );
    fs.rmSync(resolved, { recursive: true, force: true, maxRetries: 4, retryDelay: 100 });
  });
  return { w, ws: w.ws, cfg, raw, root, folder, write, storage };
}
