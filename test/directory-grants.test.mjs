import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fixture } from './fixture.mjs';
import { serve } from '../src/transport/http.mjs';
import { buildMcp } from '../src/transport/mcp.mjs';
import { pause } from '../src/common.mjs';

function makeExternalDir(folder, name = 'external') {
  const dir = path.join(folder, name);
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'hello.txt'), 'hello from external\n', 'utf8');
  return dir;
}

test('default scope is read-only and blocks write/exec independently of review mode', async (t) => {
  const { w, folder, write } = await fixture(t);
  write('main.txt', 'main workspace');
  const ext = makeExternalDir(folder);

  // Global mode is review by default.
  assert.equal(w.permissions.resolve().mode, 'review');

  const grant = w.directoryGrants.create({ root: ext, label: 'Study Notes' });
  assert.deepEqual(grant.scopes, ['read']);
  assert.ok(grant.remainingMs > 0 && grant.remainingMs <= 30 * 60 * 1000);

  // Without grantId, review mode still returns pending review for reads.
  const mainRead = await w.read('read_file', { path: 'main.txt' }, 'console', (_p, _m, ws) =>
    ws.read('main.txt'),
  );
  assert.equal(mainRead.status, 'pending');

  // With grantId + read scope, review mode still requires approval before executing.
  const extRead = await w.read(
    'read_file',
    { path: 'hello.txt', grantId: grant.id },
    'console',
    (_p, _m, ws) => ws.read('hello.txt'),
  );
  assert.equal(extRead.status, 'pending');
  await w.decide(extRead.id, true);
  const approvedRead = await w.review(extRead.id, 'console');
  assert.equal(approvedRead.result.text, 'hello from external\n');

  // Write is rejected on read-only grant.
  assert.throws(
    () =>
      w.propose(
        {
          title: 'try write',
          grantId: grant.id,
          operations: [{ kind: 'create', path: 'nope.txt', text: 'blocked' }],
        },
        'console',
      ),
    /does not allow write/,
  );

  // Exec is rejected on read-only grant.
  await assert.rejects(
    () => w.run({ command: 'node -e "console.log(1)"', grantId: grant.id }, 'console'),
    /does not allow exec/,
  );
});

test('explicit write and exec scopes follow global review mode and execute after approval', async (t) => {
  const { w, folder } = await fixture(t);
  const ext = makeExternalDir(folder, 'ext-rw');
  const grant = w.directoryGrants.create({
    root: ext,
    scopes: ['read', 'write', 'exec'],
    ttlMinutes: 15,
  });

  const edit = await w.propose(
    {
      title: 'create note',
      grantId: grant.id,
      operations: [{ kind: 'create', path: 'created.txt', text: 'written via grant\n' }],
    },
    'console',
  );
  assert.equal(edit.status, 'pending');
  const approvedEdit = await w.decide(edit.id, true);
  assert.equal(approvedEdit.status, 'done');
  assert.equal(fs.readFileSync(path.join(ext, 'created.txt'), 'utf8'), 'written via grant\n');

  const run = await w.run(
    {
      command: 'node -e "console.log(process.cwd())"',
      grantId: grant.id,
    },
    'console',
  );
  assert.equal(run.status, 'pending');
  await w.decide(run.id, true);
  const approvedRun = await w.review(run.id, 'console');
  assert.equal(approvedRun.status, 'done');
  const logs = await w.jobs.logs(approvedRun.result.jobId, 10);
  assert.equal(logs.status, 'passed');
  assert.equal(fs.realpathSync.native(logs.log.trim().split(/\r?\n/).at(-1)), fs.realpathSync.native(ext));
});

test('TTL expiration invalidates grant and prune cleans it up', async (t) => {
  const { w, folder } = await fixture(t);
  const ext = makeExternalDir(folder, 'ext-ttl');
  const grant = w.directoryGrants.create({ root: ext, scopes: ['read'], ttlMinutes: 1 });
  const entry = w.directoryGrants.grants.get(grant.id);
  entry.expiresAt = Date.now() - 1;

  assert.throws(() => w.directoryGrants.resolveWorkspace(grant.id, 'read'), /expired/i);
  assert.equal(w.directoryGrants.list().length, 0);
});

test('active revocation immediately invalidates grant and stops linked running job', async (t) => {
  const { w, folder } = await fixture(t);
  w.permissions.update({ mode: 'turbo' });
  const ext = makeExternalDir(folder, 'ext-revoke');
  const grant = w.directoryGrants.create({ root: ext, scopes: ['read', 'exec'] });

  const started = await w.run(
    {
      command: 'node -e "setTimeout(() => console.log(1), 60000)"',
      grantId: grant.id,
    },
    'console',
  );
  const jobId = started.result.jobId;
  await pause(200);
  assert.equal(w.jobs.get(jobId).status, 'running');

  w.directoryGrants.revoke(grant.id);
  assert.throws(() => w.directoryGrants.get(grant.id), /not found or revoked/);

  const logs = await w.jobs.logs(jobId, 10);
  assert.notEqual(logs.status, 'running');
});

test('rejects path traversal, sensitive files, drive root, home dir, storage and active workspace', async (t) => {
  const { w, folder, root, storage } = await fixture(t);
  const driveRoot = path.parse(root).root;

  assert.throws(() => w.directoryGrants.create({ root: driveRoot }), /drive|home/i);
  assert.throws(() => w.directoryGrants.create({ root: os.homedir() }), /drive|home/i);
  assert.throws(() => w.directoryGrants.create({ root: storage }), /Orbit state|profiles/i);
  assert.throws(() => w.directoryGrants.create({ root }), /already the active workspace/i);

  const ext = makeExternalDir(folder, 'ext-sec');
  fs.writeFileSync(path.join(ext, '.env'), 'SECRET=1', 'utf8');
  const grant = w.directoryGrants.create({ root: ext, scopes: ['read', 'write'] });
  const { ws } = w.directoryGrants.resolveWorkspace(grant.id, 'read');

  assert.throws(() => ws.resolve('../project/main.txt'), /Restricted|invalid/i);
  assert.throws(() => ws.resolve('.env'), /Restricted|invalid/i);
});

test('sandbox/workspace mode allows external read/write but blocks external exec', async (t) => {
  const { w, folder } = await fixture(t);
  const ext = makeExternalDir(folder, 'ext-sandbox');
  const grant = w.directoryGrants.create({ root: ext, scopes: ['read', 'write', 'exec'] });

  w.permissions.update({ mode: 'sandbox' });
  const read = await w.read(
    'read_file',
    { path: 'hello.txt', grantId: grant.id },
    'console',
    (_p, _m, ws) => ws.read('hello.txt'),
  );
  assert.equal(read.text, 'hello from external\n');

  const write = await w.propose(
    {
      title: 'write in sandbox',
      grantId: grant.id,
      operations: [{ kind: 'create', path: 'ok.txt', text: 'ok' }],
    },
    'console',
  );
  assert.equal(write.status, 'done');

  await assert.rejects(
    () => w.run({ command: 'node -e "console.log(1)"', grantId: grant.id }, 'console'),
    /sandbox\/workspace mode/i,
  );
});

test('closing/switching workspace revokes all grants and stops linked jobs', async (t) => {
  const { w, folder } = await fixture(t);
  w.permissions.update({ mode: 'turbo' });
  const ext = makeExternalDir(folder, 'ext-switch');
  const grant = w.directoryGrants.create({ root: ext, scopes: ['read', 'exec'] });
  const started = await w.run(
    { command: 'node -e "setTimeout(() => {}, 60000)"', grantId: grant.id },
    'console',
  );
  await pause(200);
  await w.close();
  assert.equal(w.directoryGrants.list().length, 0);
  assert.notEqual(w.jobs.get(started.result.jobId).status, 'running');
});

test('HTTP admin routes enforce x-orbit-admin and MCP exposes only read-only grant listing', async (t) => {
  const { w, cfg, folder } = await fixture(t);
  const ext = makeExternalDir(folder, 'ext-http');
  const service = await serve(w);
  t.after(() => service.close());

  const unauth = await fetch(`${cfg.admin}/api/directory-grants`);
  assert.equal(unauth.status, 401);

  const headers = { 'x-orbit-admin': service.key, 'Content-Type': 'application/json' };
  const createdRes = await fetch(`${cfg.admin}/api/directory-grants`, {
    method: 'POST',
    headers,
    body: JSON.stringify({ root: ext, scopes: ['read'], ttlMinutes: 30 }),
  });
  assert.equal(createdRes.status, 201);
  const { grant } = await createdRes.json();
  assert.equal(grant.scopes[0], 'read');

  const listRes = await fetch(`${cfg.admin}/api/directory-grants`, { headers });
  const listData = await listRes.json();
  assert.equal(listData.grants.length, 1);

  const mcp = buildMcp(w, 'console');
  const toolNames = Object.keys(mcp._registeredTools);
  assert.ok(toolNames.includes('directory_grant_list'));
  assert.ok(!toolNames.some((name) => /grant.*(create|add|set|update|revoke|delete)/i.test(name)));

  const revokeRes = await fetch(`${cfg.admin}/api/directory-grants/${grant.id}/revoke`, {
    method: 'POST',
    headers,
  });
  assert.equal(revokeRes.status, 200);
  const afterRes = await fetch(`${cfg.admin}/api/directory-grants`, { headers });
  assert.equal((await afterRes.json()).grants.length, 0);
});

test('directory grants deduplicate same root, enforce active cap of 10, and support verifyCommand', async (t) => {
  const { w, folder } = await fixture(t);
  w.permissions.update({ mode: 'turbo' });

  const ext = makeExternalDir(folder, 'ext-dedup');
  const first = w.directoryGrants.create({ root: ext, scopes: ['read'] });
  assert.throws(
    () => w.directoryGrants.create({ root: ext, scopes: ['read', 'write'] }),
    /already has an active grant/,
  );
  w.directoryGrants.revoke(first.id);
  const second = w.directoryGrants.create({ root: ext, scopes: ['read', 'write', 'exec'] });
  assert.notEqual(first.id, second.id);
  assert.equal(w.directoryGrants.list().length, 1);

  const edited = await w.propose(
    {
      title: 'external edit with verify',
      grantId: second.id,
      operations: [{ kind: 'create', path: 'verified.txt', text: 'ok\n' }],
      verifyCommand: 'node -e "process.exit(0)"',
    },
    'console',
  );
  assert.equal(edited.status, 'done');
  const verified = await w.withVerification(edited, 5);
  assert.equal(verified.result.verificationResult.status, 'passed');

  for (let i = 0; i < 9; i++) {
    const dir = makeExternalDir(folder, `ext-cap-${i}`);
    w.directoryGrants.create({ root: dir, scopes: ['read'] });
  }
  assert.equal(w.directoryGrants.list().length, 10);
  const eleventh = makeExternalDir(folder, 'ext-cap-10');
  assert.throws(() => w.directoryGrants.create({ root: eleventh, scopes: ['read'] }), /At most 10/);
});
