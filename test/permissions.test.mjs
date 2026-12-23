import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, port } from './fixture.mjs';
import { Workbench } from '../src/workbench.mjs';
import { configure } from '../src/config.mjs';
import { save } from '../src/common.mjs';
import { serve } from '../src/http.mjs';
const mode = (w, mode) => w.updatePolicy({ scope: 'global', mode });
const version = { command: 'node --version' };

test('one persistent global mode across projects and sessions; switching does not drain pending commands', async (t) => {
  const { w, cfg, raw, folder, storage } = await fixture(t);
  w.openSession('a', 'first');
  w.openSession('b', 'second');
  const root = path.join(folder, 'second');
  fs.mkdirSync(root);
  const other = new Workbench(configure({ ...raw, root }, storage));
  t.after(() => other.close());
  assert.equal(w.info().permissions.mode, 'review');
  const pending = w.run(version, 'a');
  assert.equal(pending.status, 'pending');
  mode(other, 'turbo');
  assert.equal((await w.review(pending.id)).status, 'pending');
  assert.equal(w.jobs.list().length, 0);
  assert.equal(w.state().permissions.mode, 'turbo');
  const again = new Workbench(cfg);
  t.after(() => again.close());
  assert.equal(again.info().permissions.mode, 'turbo');
  for (const [workbench, session] of [
    [w, 'a'],
    [w, 'b'],
    [other, 'console'],
  ]) {
    const result = workbench.run(version, session);
    assert.equal(result.status, 'done');
    assert.equal((await workbench.jobs.logs(result.result.jobId, 5)).status, 'passed');
  }
  assert.equal(w.reviews.size, 1);
  mode(w, 'review');
  assert.equal(other.run(version).status, 'pending');
  assert.equal(w.run(version, 'b').status, 'pending');
  await other.close();
  w.endSession('a');
  assert.equal((await w.review(pending.id)).status, 'cancelled');
});

test('legacy presets, project overrides, trust and automatic modes cannot authorize shell commands', async (t) => {
  const { cfg, storage } = await fixture(t, {
    commands: { test: { executable: process.execPath, args: ['--version'] } },
    workflows: { verify: ['test'] },
  });
  save(path.join(cfg.state, 'permissions.json'), { mode: 'turbo', trust: { test: 'old' } });
  save(path.join(storage, 'permissions.json'), 'turbo');
  const w = new Workbench(cfg);
  t.after(() => w.close());
  assert.equal(cfg.commands, undefined);
  assert.equal(cfg.workflows, undefined);
  assert.equal(w.info().recipes, undefined);
  assert.equal(w.state().recipes, undefined);
  assert.equal(w.run(version).status, 'pending');
  save(path.join(storage, 'permissions.json'), 'auto');
  assert.equal(w.run(version).status, 'pending');
  for (const scope of ['project', 'session', 'trust', 'rules']) {
    assert.throws(() => w.updatePolicy({ scope, mode: 'turbo', session: 'console' }));
  }
  assert.throws(() => mode(w, 'auto'));
  assert.throws(() => w.run({ name: 'test' }));
  assert.equal(w.jobs.list().length, 0);
  await w.close();
});

test('each approval applies only to the exact submitted command and timeout', async (t) => {
  const { w, root, ws } = await fixture(t);
  const input = { command: `node -e "require('fs').writeFileSync('marker','approved')"`, timeoutSec: 15 };
  const r = w.run(input);
  const detail = JSON.parse(w.state().reviews[0].detail);
  assert.equal(detail.command, input.command);
  assert.equal(detail.timeoutSec, 15);
  assert.equal(detail.project, root);
  assert.equal(detail.shell, w.info().shell);
  input.command = 'node --version';
  assert.equal(ws.bytes('marker', true), null);
  const { jobId } = await w.decide(r.id, true);
  assert.equal((await w.jobs.logs(jobId, 5)).status, 'passed');
  assert.equal(ws.read('marker').text, 'approved');
  await assert.rejects(w.decide(r.id, true), /no longer pending/);
  const repeat = w.run({ command: detail.command });
  assert.equal(repeat.status, 'pending');
  await w.decide(repeat.id, false);
  assert.equal(w.jobs.list().length, 1);
  assert.ok(!JSON.stringify([w.activity, w.info(), w.recent()]).includes('writeFileSync'));
});

test('file decision never approves verify; denial, expiry and rejection of the edit have independent effects', async (t) => {
  const { w, ws } = await fixture(t);
  const propose = (name) =>
    w.propose({
      title: name,
      operations: [{ path: name, kind: 'create', text: 'ok' }],
      verifyCommand: version.command,
    });
  const no = propose('no');
  await w.decide(no.id, false);
  assert.equal(ws.bytes('no', true), null);
  assert.equal(w.reviews.size, 1);
  for (const name of ['deny', 'expire']) {
    const r = propose(name);
    await w.decide(r.id, true);
    const { result } = await w.review(r.id);
    assert.ok(result.checkpoint);
    assert.equal(ws.read(name).text, 'ok');
    if (name === 'deny') await w.decide(result.verificationReviewId, false);
    else w.reviews.get(result.verificationReviewId).until = 0;
    const done = await w.review(r.id);
    assert.equal(done.status, 'done');
    assert.equal(done.result.verification, 'unverified');
    assert.match(done.result.verificationError, /denied|expired/);
  }
  assert.equal(w.jobs.list().length, 0);
});
test('edit always needs review; verification follows the global mode at application time', async (t) => {
  const { w } = await fixture(t);
  const propose = (path) =>
    w.propose({
      title: path,
      operations: [{ kind: 'create', path, text: 'text' }],
      verifyCommand: version.command,
    });
  const first = propose('before');
  mode(w, 'turbo');
  const applied = await w.decide(first.id, true);
  assert.equal(applied.verificationReviewId, undefined);
  assert.equal((await w.jobs.logs(applied.jobId, 5)).status, 'passed');
  assert.equal((await w.review(first.id)).result.verification, 'passed');
  const second = propose('after');
  assert.equal(second.status, 'pending');
  mode(w, 'review');
  const next = await w.decide(second.id, true);
  assert.equal(next.verification, 'pending');
  assert.equal((await w.review(next.verificationReviewId)).status, 'pending');
});

test('isolation never bypasses approval and cannot silently fall back to host execution', async (t) => {
  const { cfg } = await fixture(t, { sandbox: 'bubblewrap' });
  let available = true;
  const w = new Workbench(cfg, {
    probe: () => available,
    wrap: () => {
      throw Error('No fake process');
    },
  });
  t.after(() => w.close());
  const pending = w.run(version);
  assert.equal(pending.status, 'pending');
  available = false;
  assert.equal((await w.decide(pending.id, true)).status, 'failed');
  mode(w, 'turbo');
  assert.throws(() => w.run(version), /sandbox is unavailable/);
  assert.equal(w.jobs.list().length, 0);
});

test('a switch back to review during launch prevents an automatic spawn', async (t) => {
  const { w, cfg } = await fixture(t, { sandbox: 'bubblewrap' });
  mode(w, 'turbo');
  const other = new Workbench(cfg, {
    probe: () => {
      mode(w, 'review');
      return true;
    },
    wrap: (invocation) => invocation,
  });
  t.after(() => other.close());
  assert.throws(() => other.run(version), /Permissions changed/);
  assert.equal(other.jobs.list().length, 0);
});

test('read only never executes, even in turbo; duplicate services rejected even with different ports', async (t) => {
  const { w, cfg } = await fixture(t, { readOnly: true });
  assert.throws(() => w.run(version), /Read only/);
  mode(w, 'turbo');
  assert.throws(() => w.run(version), /Read only/);
  const svc = await serve(w);
  t.after(() => svc.close());
  const other = new Workbench({ ...cfg, adminPort: await port(), mcpPort: await port() });
  t.after(() => other.close());
  await assert.rejects(serve(other), /workspace/);
});

test('branch switches preserve global mode, cancel pending requests and handoffs, and isolate active tasks', async (t) => {
  const { w } = await fixture(t);
  const wait = { command: 'node -e "setInterval(()=>{},1000)"' };
  const first = w.history.importCopy({ title: 'first', text: 'visible' });
  const fork = await w.conversation('fork', { id: first.id, turn: 1, version: first.version });
  const session = 'bound';
  w.openSession(session, 'demo');
  w.bind(session, first.id);
  mode(w, 'turbo');
  assert.equal(w.permissions.resolve().mode, 'turbo');
  const review = w.propose(
    { title: 'write', operations: [{ kind: 'create', path: 'out', text: 'data' }] },
    session,
  );
  w.history.preview({ ...first, turn: 1, session });
  const pending = w.history.read(session);
  w.bind(session, fork.id);
  await assert.rejects(pending);
  assert.equal(w.history.previews.size, 0);
  assert.equal(w.permissions.resolve().mode, 'turbo');
  assert.equal((await w.review(review.id)).status, 'cancelled');
  const job = w.run(wait, session).result.jobId;
  assert.throws(() => w.run(wait, 'console'), /Shared workspace/);
  assert.throws(() => w.bind(session, first.id), /Stop active/);
  await w.jobs.stop(job);
  assert.equal(w.history.get(fork.id).evidence.at(-1).status, 'stopped');
  assert.deepEqual(w.history.get(first.id).evidence, []);
});
