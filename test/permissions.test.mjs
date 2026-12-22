import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture, port } from './fixture.mjs';
import { Workbench } from '../src/workbench.mjs';
import { configure } from '../src/config.mjs';
import { pause } from '../src/common.mjs';
import { serve } from '../src/http.mjs';
const node = (...args) => ({ executable: process.execPath, args });
const trusted = (w, scope = 'project', session = 'console') =>
  w.updatePolicy({
    scope,
    mode: 'turbo',
    session,
    commands: Object.keys(w.cfg.commands),
    confirm: w.permissions.scope().digest,
  });
const tick = async (test) => {
  for (let i = 0; i < 100 && !test(); i++) await pause(30);
  assert.ok(test());
};

test('Turbo is opt-in per project, scoped by paired session, persistent defaults never carry temporary choices', async (t) => {
  const { w, cfg, raw, folder, storage } = await fixture(t, { commands: { test: node('--version') } });
  assert.equal(w.permissions.resolve('console').mode, 'review');
  trusted(w, 'global');
  w.openSession('a', 'test');
  w.openSession('b', 'test');
  w.updatePolicy({ scope: 'session', mode: 'review', session: 'a' });
  assert.equal(w.permissions.resolve('a').defaultMode, 'turbo');
  assert.equal(w.permissions.resolve('a').mode, 'review');
  const a = w.run('test', 'a');
  assert.equal(a.status, 'pending');
  w.updatePolicy({ scope: 'session', mode: null, session: 'a' });
  assert.equal((await w.review(a.id)).status, 'pending');
  assert.equal(w.jobs.list().length, 0);
  const b = w.run('test', 'b');
  assert.equal(b.status, 'done');
  assert.equal((await w.jobs.logs(b.result.jobId, 5)).status, 'passed');
  w.updatePolicy({ scope: 'project', mode: 'review', session: 'console' });
  assert.equal(w.permissions.resolve('b').source, 'project');
  w.updatePolicy({ scope: 'project', mode: null, session: 'console' });
  w.updatePolicy({ scope: 'session', mode: 'review', session: 'b' });
  const again = new Workbench(cfg);
  t.after(() => again.close());
  assert.equal(again.permissions.resolve('b').mode, 'turbo');
  const root = path.join(folder, 'second');
  fs.mkdirSync(root);
  const other = new Workbench(configure({ ...raw, root }, storage));
  t.after(() => other.close());
  assert.equal(other.permissions.resolve('console').defaultMode, 'turbo');
  assert.equal(other.run('test').status, 'pending');
  await other.close();
  w.endSession('a');
  assert.equal((await w.review(a.id)).status, 'cancelled');
});
test('exact recipes and script changes invalidate approvals and trust, Deny > Ask > Allow', async (t) => {
  const { w, write } = await fixture(t, {
    commands: { test: node('test.js') },
    workflows: { verify: ['test'] },
  });
  write('test.js', 'console.log(1)');
  trusted(w);
  const rules = [
    { effect: 'allow', name: 'verify' },
    { effect: 'ask', name: 'test', args: ['test.js'] },
  ];
  const set = (rules) => w.updatePolicy({ scope: 'rules', session: 'console', rules });
  assert.throws(() => set([{ effect: 'allow', name: 'test', args: ['bad'] }]), /exact/);
  set(rules);
  const pending = w.run('verify');
  assert.equal(pending.status, 'pending');
  set([...rules, { effect: 'deny', name: 'test' }]);
  assert.throws(() => w.run('verify'), /DENY/);
  assert.equal((await w.decide(pending.id, true)).status, 'failed');
  assert.match(JSON.stringify(w.activity), /DENY/);
  set([]);
  write('test.js', 'console.log(2)');
  const changed = w.run('verify');
  assert.equal(changed.status, 'pending');
  const old = w.permissions.scope().digest;
  write('test.js', 'console.log(3)');
  assert.throws(() =>
    w.updatePolicy({ scope: 'trust', session: 'console', confirm: old, commands: ['test'] }),
  );
  assert.equal((await w.decide(changed.id, true)).status, 'failed');
  assert.equal(w.jobs.list().length, 0);
  trusted(w);
  w.cfg.commands.test.args = ['--version'];
  assert.equal(w.run('test').status, 'pending');
});
test('file decision never approves verify; denial, expiry and rejection of the edit have independent effects', async (t) => {
  const { w, ws } = await fixture(t, { commands: { verify: node('--version') } });
  const propose = (name) =>
    w.propose({ title: name, operations: [{ path: name, kind: 'create', text: 'ok' }], verify: 'verify' });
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
test('workflow rechecks a stricter policy, a waiting step can be stopped and cannot be retroactively approved', async (t) => {
  const { w } = await fixture(t, {
    commands: { one: node('-e', 'setTimeout(()=>{},200)'), two: node('--version') },
    workflows: { verify: ['one', 'two'] },
  });
  trusted(w);
  const r = w.run('verify');
  const job = w.jobs.get(r.result.jobId);
  w.updatePolicy({ scope: 'session', session: 'console', mode: 'review' });
  await tick(() => job.status === 'waiting');
  const id = job.reviewId;
  w.updatePolicy({ scope: 'session', session: 'console', mode: null });
  assert.equal((await w.review(id)).status, 'pending');
  await w.jobs.stop(job.id);
  assert.equal(job.status, 'stopped');
  assert.equal((await w.review(id)).status, 'cancelled');
  assert.equal(job.decisions.length, 1);
});
test('sandbox loss latches Auto to review, never to underlying Turbo; outside commands stay gated', async (t) => {
  const { cfg } = await fixture(t, {
    commands: { test: node('--version'), outside: { ...node('-e', 'process.exit(0)'), outside: true } },
  });
  let available = true;
  const w = new Workbench(cfg, {
    probe: () => available,
    wrap: () => {
      throw Error('No fake sandbox process');
    },
  });
  t.after(() => w.close());
  trusted(w);
  const set = () => w.updatePolicy({ scope: 'session', session: 'console', mode: 'auto' });
  set();
  assert.equal(w.checkStep('console', 'test', 0).sandboxed, true);
  assert.equal(w.checkStep('console', 'outside', 0).action, 'ask');
  available = false;
  assert.equal(w.run('test').status, 'pending');
  assert.equal(w.permissions.resolve('console').mode, 'review');
  assert.throws(set);
  available = true;
  assert.equal(w.checkStep('console', 'test', 0).action, 'ask');
  set();
  assert.equal(w.checkStep('console', 'test', 0).mode, 'auto');
  await w.close();
});
test('read only cannot execute or trust; duplicate services rejected even with different ports', async (t) => {
  const { w, cfg } = await fixture(t, { readOnly: true, commands: { test: node('--version') } });
  assert.throws(() => w.run('test'));
  assert.throws(() => trusted(w));
  const svc = await serve(w);
  t.after(() => svc.close());
  const other = new Workbench({ ...cfg, adminPort: await port(), mcpPort: await port() });
  t.after(() => other.close());
  await assert.rejects(serve(other), /workspace/);
});

test('changing the execution branch clears temporary Turbo, pending writes and handoffs, and isolates active tasks', async (t) => {
  const { w } = await fixture(t, { commands: { wait: node('-e', 'setInterval(()=>{},1000)') } });
  const first = w.history.importCopy({ title: 'first', text: 'visible' });
  const fork = await w.conversation('fork', { id: first.id, turn: 1, version: first.version });
  const session = 'bound';
  w.openSession(session, 'demo');
  w.bind(session, first.id);
  trusted(w, 'session', session);
  assert.equal(w.permissions.resolve(session).mode, 'turbo');
  const review = w.propose(
    { title: 'write', operations: [{ kind: 'create', path: 'out', text: 'data' }] },
    session,
  );
  w.history.preview({ ...first, turn: 1, session });
  const pending = w.history.read(session);
  w.bind(session, fork.id);
  await assert.rejects(pending);
  assert.equal(w.history.previews.size, 0);
  assert.equal(w.permissions.resolve(session).mode, 'review');
  assert.equal((await w.review(review.id)).status, 'cancelled');
  const cmd = w.run('wait', session);
  await w.decide(cmd.id, true);
  const job = (await w.review(cmd.id)).result.jobId;
  assert.throws(() => w.run('wait', 'console'), /Shared workspace/);
  assert.throws(() => w.bind(session, first.id), /Stop active/);
  await w.jobs.stop(job);
  assert.equal(w.history.get(fork.id).evidence.at(-1).status, 'stopped');
  assert.deepEqual(w.history.get(first.id).evidence, []);
});
