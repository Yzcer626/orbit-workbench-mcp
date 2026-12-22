import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import http from 'node:http';
import { fixture, port } from './fixture.mjs';
import { inspectGit } from '../src/jobs.mjs';

const node = (script, timeoutSec = 30) => ({
  executable: process.execPath,
  args: ['-e', script],
  timeoutSec,
});
test('approved named jobs support output, workflow failure, stop and timeout', async (t) => {
  const { w } = await fixture(t, {
    commands: {
      one: node('console.log("one")'),
      bad: node('process.exit(7)'),
      last: node('console.log("not run")'),
      wait: node('setInterval(()=>{},1000)', 1),
    },
    workflows: { verify: ['one', 'bad', 'last'] },
  });
  assert.throws(() => w.run('missing'));
  const r = w.run('verify');
  assert.equal(w.jobs.list().length, 0);
  await w.decide(r.id, true);
  const { result } = await w.review(r.id);
  for (let i = 0; i < 100 && w.jobs.get(result.jobId).status === 'running'; i++)
    await new Promise((r) => setTimeout(r, 30));
  const waiting = await w.jobs.logs(result.jobId);
  assert.equal(waiting.status, 'waiting');
  await w.decide(waiting.reviewId, true);
  const j = await w.jobs.logs(result.jobId, 8);
  assert.equal(j.status, 'failed');
  assert.equal(j.code, 7);
  assert.match(j.log, /one/);
  assert.doesNotMatch(j.log, /not run/);
  async function approved(name) {
    const r = w.run(name);
    await w.decide(r.id, true);
    return (await w.review(r.id)).result;
  }
  const timeout = await approved('wait');
  assert.equal((await w.jobs.logs(timeout.jobId, 5)).status, 'timeout');
  const stop = await approved('wait');
  assert.equal((await w.jobs.stop(stop.jobId)).status, 'stopped');
});
test('selected Git commit, branch, fast forward and default push policy', async (t) => {
  const { root, ws, w, write } = await fixture(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', windowsHide: true });
  git('init', '-b', 'main');
  git('config', 'user.name', 'Orbit Test');
  git('config', 'user.email', 'tests@example.org');
  git('config', 'commit.gpgsign', 'false');
  git('config', 'core.autocrlf', 'false');
  const apply = async (params) => {
    const r = await w.git(params);
    const result = await w.decide(r.id, true);
    assert.equal(result.status, 'done', result.error);
  };
  write('hello.txt', 'first\n');
  await apply({ action: 'commit', paths: ['hello.txt'], message: 'initial' });
  await apply({ action: 'create', branch: 'feature' });
  write('hello.txt', 'second\n');
  assert.match(await inspectGit(ws, { action: 'diff', paths: ['hello.txt'] }), /second/);
  assert.equal((await inspectGit(ws, { action: 'status' })).files.length, 1);
  await apply({ action: 'commit', paths: ['hello.txt'], message: 'update' });
  await apply({ action: 'switch', branch: 'main' });
  await apply({ action: 'merge_ff', branch: 'feature' });
  assert.equal(ws.read('hello.txt').text, 'second\n');
  await assert.rejects(w.git({ action: 'push' }), /disabled/);
});
test(
  'browser QA: real click, assertion, network, console, screenshot',
  { skip: process.env.ORBIT_BROWSER_TEST !== '1' },
  async (t) => {
    const address = await port();
    const origin = `http://127.0.0.1:${address}`;
    const { w } = await fixture(t, { browserOrigins: [origin] });
    const server = http.createServer((_req, res) =>
      res
        .setHeader('content-type', 'text/html')
        .end(
          `<title>Check</title><button onclick="this.textContent='Ready';console.log('done')">Start</button>`,
        ),
    );
    await new Promise((r) => server.listen(address, '127.0.0.1', r));
    t.after(() => server.close());
    assert.throws(() => w.browser({ url: 'https://example.org' }));
    const request = w.browser({
      url: origin,
      steps: [
        { action: 'click', selector: 'button' },
        { action: 'text', selector: 'button', value: 'Ready' },
      ],
    });
    const outcome = await w.decide(request.id, true);
    assert.equal(outcome.status, 'done', outcome.error);
    const { result } = await w.review(request.id);
    assert.equal(result.passed, true, result.failure);
    assert.match(result.snapshot, /Ready/);
    assert.ok(result.network.length);
    assert.ok(result.console.some((s) => s.includes('done')));
    assert.ok(result.image.data.length > 100);
  },
);
test('separate approvals link an edit, a checkpoint and a verification job', async (t) => {
  const { w, ws } = await fixture(t, {
    commands: { verify: node("console.log(require('node:fs').readFileSync('file.txt','utf8'))") },
  });
  const req = w.propose({
    title: 'create',
    operations: [{ kind: 'create', path: 'file.txt', text: 'workflow verified' }],
    verify: 'verify',
  });
  assert.equal(ws.bytes('file.txt', true), null);
  assert.equal(w.jobs.list().length, 0);
  assert.equal(w.state().reviews[0].verify, 'verify');
  await w.decide(req.id, true);
  const { result } = await w.review(req.id);
  assert.equal(result.jobId, undefined);
  assert.equal(result.verification, 'pending');
  await w.decide(result.verificationReviewId, true);
  const output = await w.jobs.logs((await w.review(req.id)).result.jobId, 6);
  assert.equal(output.status, 'passed');
  assert.match(output.log, /workflow verified/);
  assert.equal(ws.list()[0].id, result.checkpoint);
});
