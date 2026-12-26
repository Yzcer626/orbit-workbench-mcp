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
import { base, configure } from '../src/startup/config.mjs';
import { pause, uid, load } from '../src/common.mjs';
import { serve } from '../src/transport/http.mjs';
import { launch } from '../src/execution/browser.mjs';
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
test('worktree requires review; new branch uses HEAD, a new profile using global permissions and independent ports', async (t) => {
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
  assert.equal(copy.cfg.readOnly, undefined);
  assert.notEqual(copy.cfg.projectId, w.cfg.projectId);
  assert.equal(copy.history.get(result.branch).last, 3);
  assert.equal(copy.permissions.resolve().mode, 'review');
  await copy.close();
});
test('Antigravity public tools only expose summaries and never use the admin key', async (t) => {
  const { w, storage, cfg } = await example(t);
  const service = await serve(w);
  t.after(() => service.close());
  const headers = { 'x-orbit-admin': service.key, 'Content-Type': 'application/json' };
  const enable = async (session) =>
    fetch(cfg.admin + '/api/panel', { method: 'POST', headers, body: JSON.stringify({ session }) });
  assert.equal((await enable('console')).status, 200);
  const { key } = load(path.join(cfg.state, 'panel.json'));
  assert.ok(key);
  assert.deepEqual(load(path.join(storage, 'panel.json')), { projectId: cfg.projectId });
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
    assert.deepEqual(
      tools.map((t) => t.name),
      ['orbit_workbench', 'orbit_panel_status', 'orbit_panel_channel'],
    );
    assert.deepEqual(tools[2]._meta.ui.visibility, ['app']);
    assert.equal(tools[0]._meta['com.google.antigravity/ui'].entrypoints.length, 2);
    const view = await client.readResource({ uri: tools[0]._meta.ui.resourceUri });
    assert.match(view.contents[0].text, /Global permission preset/);
    // Check the inlined module even when browser tests are disabled.
    const script = view.contents[0].text.match(/<script type="module">([\s\S]+)<\/script>/)[1];
    execFileSync(process.execPath, ['--input-type=module', '--check'], {
      input: script,
      windowsHide: true,
    });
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
    assert.doesNotMatch(view.contents[0].text, /x-orbit-admin|x-orbit-view|sessionStorage|localStorage/);
    assert.ok(!view.contents[0].text.includes(service.key));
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
  const { signalHistory } = await import('../src/conversations/hooks.mjs');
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

test('App activity selects only authorized workspace logs, once, independently of task bindings', async (t) => {
  const { file, h, thread, cfg, w, connect, root } = await example(t);
  const { signalHistory } = await import('../src/conversations/hooks.mjs');
  h.remove(thread.source);
  assert.deepEqual(h.connect({ ...connect, activityOnly: true }).items, []);
  const copy = h.importCopy({ title: 'Manual', text: 'local' });
  w.bind('console', copy.id);
  const review = await w.run({ command: 'node -v' });
  const id = uid();
  const other = path.join(connect.path, id, '.system_generated', 'logs', 'transcript.jsonl');
  const event = {
    hookEventName: 'SessionStart',
    conversationId: id,
    workspacePaths: [root],
    transcriptPath: other,
  };
  const signal = (extra) => signalHistory(cfg, 'app', { ...event, ...extra });
  assert.throws(() => signal({ workspacePaths: [root, root] }));
  assert.throws(() => signal({ workspacePaths: [path.dirname(root)] }));
  signal({ rootConversationId: uid() });
  assert.equal(w.state().historyRevision, undefined);
  signal(); // SessionStart can come before log creation.
  assert.equal(h.refresh().selected, copy.id);
  fs.mkdirSync(path.dirname(other), { recursive: true });
  fs.writeFileSync(other, turn(1, 'other'));
  signal({ hookEventName: 'PreInvocation', invocationNum: 0 });
  signal({ hookEventName: 'Stop' });
  assert.ok(w.state().historyRevision);
  const active = h.get(h.list().selected);
  assert.equal(active.nativeId, id);
  assert.equal(h.list().items.length, 2);
  assert.equal(w.sessions.get('console').branch, copy.id);
  assert.equal(w.reviews.get(review.id).status, 'pending');
  h.update({ id: copy.id, select: true });
  signal({ hookEventName: 'PreInvocation', invocationNum: 1 });
  fs.appendFileSync(other, turn(2, 'more'));
  signal({ hookEventName: 'Stop' });
  assert.equal(h.refresh().selected, copy.id);
  assert.equal(h.get(active.id).last, 2);
  signal({
    hookEventName: 'PreInvocation',
    invocationNum: 0,
    conversationId: thread.nativeId,
    transcriptPath: file,
  });
  signal({ hookEventName: 'Stop' }); // Older completion can't displace a newer start.
  assert.equal(h.refresh().selected, thread.id);
  assert.equal(h.list().items.length, 3);
  assert.doesNotMatch(fs.readFileSync(h.file, 'utf8'), /白塔|蓝桥/);
  h.clear();
  assert.equal(h.refresh().items.length, 1);
  fs.writeFileSync(other, json({ workspacePaths: [path.dirname(root)] }) + turn(1, 'foreign'));
  signal();
  assert.equal(h.refresh().selected, null);
  assert.equal(h.list().items.length, 1);
  assert.match(h.errors[0].error, /mismatch/);
});

test('generated plugin shares only opted-in project summaries, without leaking prompts or reusing another key', async (t) => {
  const { w, storage, cfg, file, thread, folder } = await example(t);
  const root = path.join(folder, 'second');
  fs.mkdirSync(root);
  const second = new Workbench(
    configure({ root, adminPort: await port(), mcpPort: await port() }, storage),
  );
  const pair = async (workbench) => {
    const service = await serve(workbench);
    t.after(() => service.close());
    const response = await fetch(workbench.cfg.admin + '/api/panel', {
      method: 'POST',
      headers: { 'x-orbit-admin': service.key, 'Content-Type': 'application/json' },
      body: JSON.stringify({ session: 'console' }),
    });
    assert.ok(response.ok);
    return service;
  };
  await pair(w);
  const other = await pair(second);
  execFileSync(process.execPath, ['scripts/panel.mjs'], {
    cwd: base,
    env: { ...process.env, ORBIT_HOME: storage },
  });
  const cwd = path.join(storage, 'plugins', 'orbit-workbench');
  const handlers = load(path.join(cwd, 'hooks.json'))['orbit-activity'];
  const hook = (workspace, name = 'PreInvocation', extra = {}) => {
    const event = {
      hookEventName: name,
      workspacePaths: [workspace],
      conversationId: thread.nativeId,
      transcriptPath: file,
      lastUserInput: 'PRIVATE INPUT',
      invocationNum: 0,
      ...extra,
    };
    assert.equal(handlers[name][0].command, 'node ./hook.mjs');
    const result = execFileSync(process.execPath, ['./hook.mjs'], {
      cwd,
      env: { ...process.env, HOME: folder, USERPROFILE: folder },
      input: json(event),
      encoding: 'utf8',
      windowsHide: true,
    });
    assert.deepEqual(JSON.parse(result), name === 'Stop' ? { decision: 'stop' } : {});
  };
  const client = new Client({ name: 'switch-test', version: '1' });
  await client.connect(new StdioClientTransport(load(path.join(cwd, 'mcp_config.json')).mcpServers.panel));
  t.after(() => client.close());
  const status = async () =>
    (await client.callTool({ name: 'orbit_panel_status', arguments: {} })).structuredContent;
  assert.equal((await status()).projectId, second.cfg.projectId);
  hook(cfg.root, 'SessionStart', {
    transcriptPath: '~/' + path.relative(folder, file).split(path.sep).join('/'),
  });
  const current = await status();
  assert.equal(current.projectId, cfg.projectId);
  assert.equal(current.native, thread.nativeId.slice(0, 8));
  assert.equal(w.history.list().selected, thread.id);
  assert.doesNotMatch(JSON.stringify(current), /PRIVATE INPUT|白塔|transcript|workspacePaths/);
  for (const name of [
    w.history.hintFile,
    path.join(storage, 'panel.json'),
    path.join(storage, 'panel-activity.json'),
  ])
    assert.doesNotMatch(fs.readFileSync(name, 'utf8'), /PRIVATE INPUT|transcript|workspacePaths/);
  hook(root, 'Stop');
  hook(root, 'PreInvocation', { rootConversationId: uid() });
  assert.equal((await status()).projectId, cfg.projectId);
  hook(root);
  assert.equal((await status()).projectId, second.cfg.projectId);
  assert.equal(second.history.list().items.length, 0);
  await other.close();
  assert.equal((await status()).offline, true);
  hook(cfg.root);
  assert.equal((await status()).projectId, cfg.projectId);
  hook(cfg.root, 'PreInvocation', { workspacePaths: [cfg.root, root] });
  assert.equal((await status()).offline, true);
  hook(cfg.root);
  assert.equal((await status()).projectId, cfg.projectId);
  hook(folder);
  assert.equal((await status()).offline, true);
});

test(
  'console follows App activity after the sources dialog closes',
  { skip: process.env.ORBIT_BROWSER_TEST !== '1' },
  async (t) => {
    const { w, h, thread, connect, file, cfg } = await example(t);
    const { signalHistory } = await import('../src/conversations/hooks.mjs');
    h.remove(thread.source);
    const service = await serve(w);
    t.after(() => service.close());
    const browser = await launch('auto');
    t.after(() => browser.close());
    const page = await browser.newPage({ viewport: { width: 1100, height: 800 } });
    page.setDefaultTimeout(8000);
    await page.goto(cfg.admin + '/#' + service.key);
    await page.locator('[data-tab=memory]').click();
    await page.locator('.subnav').getByRole('button', { name: '会话', exact: true }).click();
    const sources = page.getByRole('button', { name: '会话来源', exact: true }).first();
    await sources.click();
    await page.locator('dialog input').first().fill(connect.path);
    assert.ok(await page.getByLabel(/仅同步本工作区/).isChecked());
    await page.getByLabel(/允许本机只读索引/).check();
    await page.getByRole('button', { name: '连接来源', exact: true }).click();
    await page.getByText(/等待 Antigravity 活动/).waitFor();
    await sources.click();
    await page.locator('dialog').waitFor();
    signalHistory(cfg, 'app', {
      hookEventName: 'PreInvocation',
      invocationNum: 0,
      workspacePaths: [cfg.root],
      conversationId: thread.nativeId,
      transcriptPath: file,
    });
    await page.waitForResponse((res) => res.url() === cfg.admin + '/api/state');
    await page.keyboard.press('Escape');
    await page.getByText('白塔', { exact: true }).waitFor();
    assert.equal(h.list().selected, thread.id);
  },
);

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

test('hydrates truncated content from sibling transcript_full.jsonl, keeps generic tags and intermediate tool-call replies', async (t) => {
  const { folder, root, w, cfg } = await fixture(t);
  const brain = path.join(folder, 'brain'),
    id = uid();
  const logsDir = path.join(brain, id, '.system_generated', 'logs');
  const file = path.join(logsDir, 'transcript.jsonl');
  const fullFile = path.join(logsDir, 'transcript_full.jsonl');
  fs.mkdirSync(logsDir, { recursive: true });
  const longReply = 'Full answer ' + '详细'.repeat(2000) + ' END_MARKER';
  const shortReply = 'Full answer ' + '详细'.repeat(20);
  const rows =
    json({ conversationId: id, workspacePaths: [root] }) +
    json({
      step_index: 1,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      content: '<SYSTEM_MESSAGE>internal note</SYSTEM_MESSAGE>',
    }) +
    json({
      step_index: 2,
      source: 'USER_EXPLICIT',
      type: 'USER_INPUT',
      status: 'DONE',
      content: 'Explain Array<T> and <TODO> markers',
    }) +
    json({
      step_index: 3,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: 'Checking files first...',
      tool_calls: [{ name: 'read_file', args: { path: 'a.js' } }],
    }) +
    json({
      step_index: 4,
      source: 'MODEL',
      type: 'GENERIC',
      status: 'DONE',
      content: 'tool output private',
    }) +
    json({
      step_index: 5,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: shortReply,
      truncated_fields: ['content'],
    });
  fs.writeFileSync(file, rows);
  const h = w.history;
  const thread = h.connect({ host: 'app', path: brain, projectId: cfg.projectId }).items[0];
  assert.equal(thread.last, 1);
  let detail = h.get(thread.id);
  assert.equal(detail.turns.length, 1);
  assert.equal(detail.turns[0].messages[0].text, 'Explain Array<T> and <TODO> markers');
  assert.equal(detail.turns[0].messages[1].text, 'Checking files first...');
  assert.equal(detail.turns[0].messages[1].final, false);
  assert.equal(detail.turns[0].messages[3].text, shortReply);
  // Once sibling transcript_full.jsonl is present, even unchanged transcript.jsonl hydrates the full body.
  fs.writeFileSync(
    fullFile,
    json({ conversationId: id, workspacePaths: [root] }) +
      json({
        step_index: 5,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        content: longReply,
      }),
  );
  h.refresh();
  detail = h.get(thread.id);
  assert.equal(detail.turns[0].messages[3].text, longReply);
  assert.match(detail.turns[0].messages[3].text, /END_MARKER$/);
});

test('stripInlineImports allows plain relative named imports and rejects unsupported forms', async () => {
  const { stripInlineImports } = await import('../plugins/antigravity/server.mjs');
  const ok =
    'import { foo, bar } from \'./shared.js\';\nimport {\n  baz,\n} from "../util.js";\nexport const x = 1;\n';
  assert.equal(stripInlineImports(ok, 'ok.js').trim(), 'export const x = 1;');
  for (const bad of [
    "import { foo as bar } from './shared.js';",
    "import foo from './shared.js';",
    "import * as foo from './shared.js';",
    "import { foo } from 'node:fs';",
    "import './side.js';",
  ]) {
    assert.throws(() => stripInlineImports(bad, 'bad.js'), /Unsupported inline import/);
  }
});

test('discover ignores empty UUID dirs before enforcing the 500 transcript limit', async (t) => {
  const { folder, root, cfg } = await fixture(t);
  const { discover } = await import('../src/conversations/transcripts.mjs');
  const brain = path.join(folder, 'brain');
  fs.mkdirSync(brain, { recursive: true });
  for (let i = 0; i < 505; i++) {
    fs.mkdirSync(path.join(brain, uid()));
  }
  const files = [];
  for (let i = 0; i < 2; i++) {
    const file = path.join(brain, uid(), '.system_generated', 'logs', 'transcript.jsonl');
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, json({ workspacePaths: [root] }) + turn(1, `ok-${i}`));
    files.push(file);
  }
  const found = discover(cfg, { id: 's', host: 'app', path: brain });
  assert.deepEqual(found.sort(), files.sort());
});

test('readTranscript streams across 256 KiB chunks for incremental append, partial lines, replacement and hydration', async (t) => {
  const { folder, root, cfg } = await fixture(t);
  const { readTranscript } = await import('../src/conversations/transcripts.mjs');
  const id = uid();
  const logsDir = path.join(folder, 'brain', id, '.system_generated', 'logs');
  const file = path.join(logsDir, 'transcript.jsonl');
  const fullFile = path.join(logsDir, 'transcript_full.jsonl');
  fs.mkdirSync(logsDir, { recursive: true });
  const big = 'msg '.repeat(75 * 1024).trim();
  const first =
    json({ conversationId: id, workspacePaths: [root] }) +
    json({ step_index: 1, source: 'USER_EXPLICIT', type: 'USER_INPUT', status: 'DONE', content: 'Q1' }) +
    json({
      step_index: 2,
      source: 'MODEL',
      type: 'PLANNER_RESPONSE',
      status: 'DONE',
      content: big,
      truncated_fields: ['content'],
    });
  fs.writeFileSync(file, first);
  let state = readTranscript(cfg, file);
  assert.equal(state.turns.length, 1);
  assert.equal(state.turns[0].messages[1].text, big);
  assert.equal(state.partial, false);
  assert.equal(state.replaced, false);

  // Append a partial line across chunk boundary, then complete it.
  const second = turn(2, 'row '.repeat(70 * 1024).trim());
  fs.appendFileSync(file, second.slice(0, -1));
  const partial = readTranscript(cfg, file, state);
  assert.equal(partial.turns.length, 2);
  assert.equal(partial.turns[1].complete, false);
  assert.equal(partial.turns[1].messages.length, 2);
  assert.equal(partial.partial, true);
  assert.equal(partial.replaced, false);
  fs.appendFileSync(file, '\n');
  state = readTranscript(cfg, file, partial);
  assert.equal(state.turns.length, 2);
  assert.equal(state.turns[1].complete, true);
  assert.equal(state.turns[1].messages.length, 3);
  assert.equal(state.partial, false);
  assert.equal(state.replaced, false);

  // Hydrate truncated step from large sibling transcript_full.jsonl.
  const fullText = big + '_FULL_TAIL';
  fs.writeFileSync(
    fullFile,
    json({ conversationId: id, workspacePaths: [root] }) +
      json({
        step_index: 2,
        source: 'MODEL',
        type: 'PLANNER_RESPONSE',
        status: 'DONE',
        content: fullText,
      }),
  );
  state = readTranscript(cfg, file, state);
  assert.equal(state.turns[0].messages[1].text, fullText);

  // Rewrite a single byte inside the committed prefix -> triggers full re-parse (replaced = true).
  const mutated = first.replace('Q1', 'Q9') + second;
  fs.writeFileSync(file, mutated);
  const replaced = readTranscript(cfg, file, state);
  assert.equal(replaced.replaced, true);
  assert.equal(replaced.turns[0].messages[0].text, 'Q9');
});

test('redact truncates secret values by boundary while preserving git SHAs and readable identifiers', async () => {
  const { redact } = await import('../src/conversations/transcripts.mjs');
  assert.equal(
    redact('{"token": "TOPSECRET", "user": "alice"}'),
    '{"token": "[redacted]", "user": "alice"}',
  );
  assert.equal(redact('Authorization: Basic dXNlcjpwYXNz'), 'Authorization: [redacted]');
  assert.equal(redact('Cookie: sid=1; k=2'), 'Cookie: [redacted]');
  assert.equal(
    redact('https://example.com/?token=TOPSECRET&page=2'),
    'https://example.com/?token=[redacted]&page=2',
  );
  const sha1 = '0123456789abcdef0123456789abcdef01234567';
  const sha256 = '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
  const snake = 'default_workspace_permission_policy_setting_name';
  const camel = 'defaultWorkspacePermissionPolicySettingName';
  assert.equal(redact(`commit ${sha1} ${sha256}`), `commit ${sha1} ${sha256}`);
  assert.equal(redact(`${snake} ${camel}`), `${snake} ${camel}`);
  assert.equal(redact(`api_key=${sha1}`), 'api_key=[redacted]');
  assert.equal(
    redact(
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTY3ODkwIn0.dozjgNryP4J3jVmNHl0w5N_XgL0n3I9PlFUP0THsR8U',
    ),
    '[redacted]',
  );
  assert.equal(redact('x9K2mP7qR4tV8wZ1aB3cD5eF6gH0jL9nQ2sU4vW7yX'), '[redacted]');
});
