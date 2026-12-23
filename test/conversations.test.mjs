import { test } from 'node:test';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { fixture, port } from './fixture.mjs';
import { Workbench } from '../src/workbench.mjs';
import { base, configure } from '../src/config.mjs';
import { pause, uid, load } from '../src/common.mjs';
import { serve } from '../src/http.mjs';
import { launch } from '../src/browser.mjs';
const json = (row) => JSON.stringify(row) + '\n';
const turn = (i, content) =>
  json({
    type: 'USER_INPUT',
    content: `<USER_REQUEST>Question ${i}</USER_REQUEST><ADDITIONAL_METADATA>hidden</ADDITIONAL_METADATA>`,
  }) +
  json({ type: 'RUN_COMMAND', status: 'DONE', content: 'terminal private' }) +
  json({ type: 'PLANNER_RESPONSE', status: 'DONE', content, thinking: 'private reasoning' });
async function example(t) {
  const f = await fixture(t),
    { folder, root, w, cfg } = f;
  const brain = path.join(folder, 'brain'),
    id = uid();
  const file = path.join(brain, id, '.system_generated', 'logs', 'transcript.jsonl');
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const original =
    json({ conversationId: id, rootConversationId: uid(), workspacePaths: [root] }) +
    json({ role: 'system', content: 'secret instructions' }) +
    turn(1, 'goal') +
    turn(2, 'token=TOPSECRET') +
    turn(3, '蓝桥') +
    turn(4, '白塔');
  fs.writeFileSync(file, original);
  const h = w.history;
  const connect = { host: 'app', path: brain, projectId: cfg.projectId };
  const thread = h.connect(connect).items[0];
  assert.ok(thread);
  return { ...f, h, thread, file, original, connect };
}
test('incremental source import respects complete lines, replacement, project binding and revocation', async (t) => {
  const { file, thread, original, h, connect, cfg, w } = await example(t);
  assert.equal(thread.last, 4);
  assert.equal(thread.verified, true);
  assert.equal(h.refresh().items.length, 1);
  assert.throws(() => h.connect({ ...connect, host: 'ide', projectId: 'other' }));
  assert.throws(() => h.connect({ ...connect, path: cfg.root }));
  const next = turn(5, 'ok');
  fs.appendFileSync(file, next.slice(0, -1));
  assert.equal(h.refresh().items[0].last, 4);
  assert.equal(h.get(thread.id).partial, true);
  fs.appendFileSync(file, '\n');
  assert.equal(h.refresh().items[0].last, 5);
  assert.equal(h.refresh().items[0].count, 5);
  assert.throws(() => h.slice({ ...thread, turn: 3 }), /changed/);
  fs.writeFileSync(file, turn(1, 'replaced') + '{not valid}\n');
  assert.equal(h.refresh().items[0].last, 1);
  assert.equal(h.get(thread.id).replaced, true);
  fs.writeFileSync(file, json({ workspacePaths: [path.dirname(cfg.root)] }) + original);
  assert.equal(h.refresh().items.length, 0);
  assert.match(h.errors[0].error, /mismatch/);
  fs.writeFileSync(file, json({ type: 'UNKNOWN', content: 'private' }));
  assert.equal(h.refresh().items[0].last, 0);
  h.remove(thread.source);
  assert.equal(h.refresh().items.length, 0);
  assert.throws(() => h.get(thread.id));
  assert.throws(() => w.ws.resolve('transcript.jsonl'));
});
test('four-turn history forks an immutable prefix, reloads independently, never persists native message cache', async (t) => {
  const { w, h, thread, cfg, file, original } = await example(t);
  const b = await w.conversation('fork', { ...thread, turn: 3 });
  assert.equal(b.forkTurn, 3);
  assert.equal(b.parent, thread.id);
  h.append({ id: b.id, user: 'New question', assistant: 'New answer' });
  assert.equal(h.get(thread.id).last, 4);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  const saved = fs.readFileSync(h.file, 'utf8');
  assert.doesNotMatch(
    saved,
    /白塔|TOPSECRET|terminal private|private reasoning|secret instructions|hidden/,
  );
  const again = new Workbench(cfg);
  const branch = again.history.get(b.id);
  assert.equal(branch.last, 4);
  const prefix = again.history.preview({ ...branch, turn: 3, session: 'console' });
  assert.match(prefix.body, /蓝桥/);
  assert.doesNotMatch(prefix.body, /白塔|New answer/);
  assert.equal(again.history.get(thread.id).turns.at(-1).messages.at(-1).text, '白塔');
  again.history.remove(thread.source);
  assert.equal(again.history.get(b.id).last, 4);
  again.history.remove(b.id);
  assert.equal(fs.readFileSync(file, 'utf8'), original);
  await again.close();
});
test('handoff_read needs a live call with local approval, cannot list sessions, cross grants, replay or consume an expired preview', async (t) => {
  const { w, h, thread, cfg } = await example(t);
  const service = await serve(w);
  t.after(() => service.close());
  async function connect() {
    const { value } = service.auth.localToken();
    const client = new Client({ name: 'handoff-test', version: '2' });
    await client.connect(
      new StreamableHTTPClientTransport(service.auth.resource, {
        requestInit: { headers: { Authorization: `Bearer ${value}` } },
      }),
    );
    t.after(() => client.close());
    return { client, session: (await service.auth.verifyAccessToken(value)).extra.sessionId };
  }
  const a = await connect(),
    b = await connect();
  const call = (client, args = {}) => client.callTool({ name: 'handoff_read', arguments: args });
  assert.ok((await call(a.client, { path: 'transcript.jsonl' })).isError);
  assert.ok(
    (await a.client.callTool({ name: 'job_start', arguments: { name: 'test', args: ['custom'] } })).isError,
  );
  const snap = h.preview({ ...thread, turn: 3, session: a.session });
  async function pending(client) {
    const result = call(client);
    for (let i = 0; i < 100 && !h.pending.size; i++) await pause(15);
    const request = [...h.pending.values()][0];
    assert.ok(request);
    return {
      result,
      id: request.id,
      session: request.session,
      preview: snap.id,
      digest: snap.digest,
      allow: true,
    };
  }
  const cross = await pending(b.client);
  assert.throws(() => h.grant(cross));
  h.grant({ ...cross, allow: false });
  assert.ok((await cross.result).isError);
  const ok = await pending(a.client);
  await w.conversation('grant', ok);
  const text = (await ok.result).content[0].text;
  assert.match(text, /蓝桥/);
  assert.doesNotMatch(text, /白塔|TOPSECRET|private/);
  assert.throws(() => h.grant(ok));
  const replay = await pending(a.client);
  assert.throws(() => h.grant(replay));
  h.cancel(a.session);
  assert.ok((await replay.result).isError);
  const expired = h.preview({ ...thread, turn: 3, session: a.session });
  expired.until = 0;
  const r = await pending(a.client);
  assert.throws(() => h.grant({ ...r, preview: expired.id }));
  service.auth.reset();
  assert.ok((await r.result).isError);
  assert.ok(!w.sessions.has(a.session));
  assert.equal(h.pending.size, 0);
});
test('worktree requires review; new branch uses HEAD, a new read-only profile and independent ports', async (t) => {
  const { w, thread, root, folder, storage, write } = await example(t);
  const git = (...args) => execFileSync('git', args, { cwd: root, windowsHide: true, stdio: 'pipe' });
  git('init', '-b', 'main');
  write('note', 'base');
  git('add', 'note');
  git(
    '-c',
    'user.email=test@example.com',
    '-c',
    'user.name=Test',
    '-c',
    'commit.gpgsign=false',
    'commit',
    '-m',
    'base',
  );
  write('note', 'changed');
  const target = path.join(folder, 'sibling');
  const params = { ...thread, turn: 3, target, adminPort: await port(), mcpPort: await port() };
  const review = await w.conversation('worktree', params);
  assert.equal(fs.existsSync(target), false);
  const decided = await w.decide(review.id, true);
  assert.equal(decided.status, 'done', decided.error);
  const result = JSON.parse(decided.output);
  assert.equal(fs.readFileSync(path.join(target, 'note'), 'utf8'), 'base');
  assert.equal(w.ws.read('note').text, 'changed');
  const copy = new Workbench(configure(load(result.filename), storage));
  assert.equal(copy.cfg.readOnly, true);
  assert.notEqual(copy.cfg.projectId, w.cfg.projectId);
  assert.equal(copy.history.get(result.branch).last, 3);
  assert.equal(copy.permissions.resolve().mode, 'review');
  await copy.close();
});
test('Antigravity panel stdio bridge only exposes summaries and never uses the admin key', async (t) => {
  const { w, storage, cfg } = await example(t);
  const service = await serve(w);
  t.after(() => service.close());
  const headers = { 'x-orbit-admin': service.key, 'Content-Type': 'application/json' };
  const enable = async (session) =>
    fetch(cfg.admin + '/api/panel', { method: 'POST', headers, body: JSON.stringify({ session }) });
  assert.equal((await enable('console')).status, 200);
  const { key } = load(path.join(storage, 'panel.json'));
  assert.notEqual(key, service.key);
  assert.equal((await fetch(cfg.admin + '/api/state', { headers: { 'x-orbit-admin': key } })).status, 401);
  assert.equal((await fetch(cfg.issuer + '/panel/status')).status, 404);
  const client = new Client({ name: 'host-test', version: '2' });
  try {
    await client.connect(
      new StdioClientTransport({
        command: process.execPath,
        args: [path.join(base, 'plugins', 'antigravity', 'server.mjs')],
        env: { ORBIT_HOME: storage },
      }),
    );
    const { tools } = await client.listTools();
    assert.equal(tools.length, 2);
    assert.equal(tools[0]._meta['com.google.antigravity/ui'].entrypoints.length, 2);
    const view = await client.readResource({ uri: tools[0]._meta.ui.resourceUri });
    assert.match(view.contents[0].text, /Global permission preset/);
    const status = (await client.callTool({ name: 'orbit_panel_status', arguments: {} })).structuredContent;
    assert.equal(status.projectId, cfg.projectId);
    assert.equal(status.permissions.mode, 'review');
    assert.equal(status.locale, null);
    assert.doesNotMatch(view.contents[0].text, /^import .* from/m);
    const update = await fetch(cfg.admin + '/api/preferences', {
      method: 'POST',
      headers,
      body: JSON.stringify({ locale: 'en' }),
    });
    assert.ok(update.ok);
    const english = (await client.callTool({ name: 'orbit_panel_status', arguments: {} }))
      .structuredContent;
    assert.equal(english.locale, 'en');
    if (process.env.ORBIT_BROWSER_TEST === '1') {
      const browser = await launch('auto');
      try {
        const page = await browser.newPage({ viewport: { width: 360, height: 640 } });
        page.setDefaultTimeout(5000);
        const errors = [];
        page.on('pageerror', (e) => errors.push(e.message));
        await page.setContent(view.contents[0].text);
        const publish = (method, params) =>
          page.evaluate(
            ({ method, params }) => window.postMessage({ jsonrpc: '2.0', method, params }, '*'),
            { method, params },
          );
        const locale = (locale) => publish('ui/notifications/host-context-changed', { locale });
        const paint = (structuredContent) => publish('ui/notifications/tool-result', { structuredContent });
        await locale('zh-CN');
        await paint(status);
        await page.getByText('浏览器测试').waitFor();
        await locale('en-US');
        await page.getByText('Browser QA').waitFor();
        await paint(english);
        await locale('zh-CN');
        await page.locator('#permissions>button').click();
        await page.getByRole('menu').waitFor();
        assert.doesNotMatch(await page.locator('body').innerText(), /\p{Script=Han}/u);
        await paint({ ...english, locale: 'zh-CN' });
        await page.getByText('浏览器测试').waitFor();
        assert.doesNotMatch(
          await page.locator('body').innerText(),
          /Global permission preset|Approval mode|Browser QA/,
        );
        assert.deepEqual(errors, []);
      } finally {
        await browser.close();
      }
    }
    assert.doesNotMatch(JSON.stringify(status), /蓝桥|白塔|transcript|root|filename/);
    await enable(null);
    assert.equal(
      (await client.callTool({ name: 'orbit_panel_status', arguments: {} })).structuredContent.offline,
      true,
    );
  } finally {
    await client.close();
  }
});

test('authorized hook signals refresh only, does not grant a new source or store events; manual fork labels need two IDs', async (t) => {
  const { file, h, thread, cfg, w, connect, root } = await example(t);
  const { signalHistory } = await import('../src/hooks.mjs');
  const id = uid();
  const other = path.join(connect.path, id, '.system_generated', 'logs', 'transcript.jsonl');
  fs.mkdirSync(path.dirname(other), { recursive: true });
  fs.writeFileSync(other, turn(1, 'other'));
  const event = {
    hookEventName: 'Stop',
    conversationId: id,
    workspacePaths: [root],
    transcriptPath: other,
    prompt: 'should not be stored',
  };
  assert.throws(() => signalHistory(cfg, 'ide', event));
  assert.throws(() => signalHistory(cfg, 'app', { ...event, transcriptPath: file }));
  signalHistory(cfg, 'app', event);
  assert.ok(w.state().historyRevision);
  assert.doesNotMatch(fs.readFileSync(h.hintFile, 'utf8'), /should not be stored/);
  const child = h.list().items.find((x) => x.nativeId === id);
  assert.equal(child.verified, true);
  h.linkNative({ id: child.id, parent: thread.id, turn: 3 });
  assert.equal(h.get(child.id).manualLink, true);
  assert.throws(() => h.linkNative({ parent: child.id, id: thread.id, turn: 1 }));
});

test('compact preview reports every omitted and clipped turn and shares no later history', async (t) => {
  const { h } = await example(t);
  const copy = h.importCopy({ title: 'copy', text: 'public message '.repeat(3500) });
  for (let i = 0; i < 8; i++) h.append({ id: copy.id, user: 'question', assistant: `answer-${i}` });
  const snapshot = h.preview({ ...h.get(copy.id), turn: 8, session: 'console' });
  assert.deepEqual(snapshot.range.omitted, [2, 3, 4]);
  assert.deepEqual(snapshot.range.clipped, [1]);
  assert.doesNotMatch(snapshot.body, /answer-7/);
  assert.match(snapshot.body, /answer-6/);
});
