import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { fixture } from './fixture.mjs';
import { inspectCode } from '../src/workspace/intelligence.mjs';
import { Workbench } from '../src/workbench.mjs';
import { configure } from '../src/startup/config.mjs';

test('workspace boundaries, excluded files, ignored subtrees and hard links', async (t) => {
  const { ws, write, root, storage, raw } = await fixture(t, { ignore: ['privacy/'] });
  write('.gitignore', 'generated/\n');
  write('src/.gitignore', 'local.ts\n');
  for (const key of ['.env.production', 'api.key', '.ssh/id_rsa']) {
    write(key, 'hidden');
    assert.throws(() => ws.bytes(key));
  }
  for (const key of ['generated/file', 'src/local.ts', 'privacy/stuff']) {
    write(key, 'hidden');
    assert.equal(ws.read(key).text, 'hidden');
  }
  write('code.ts', 'export const age = 33;');
  write('src/main.ts', '// Age 32');
  for (const name of [
    '../file',
    '/tmp/a',
    'C:/file',
    'x:y',
    'folder\\file',
    'a/../b',
    'nul.txt',
    'aux',
    'test.',
    'one//two',
    '.git/HEAD',
  ])
    assert.throws(() => ws.resolve(name));
  fs.linkSync(path.join(root, 'code.ts'), path.join(root, 'copy.ts'));
  assert.throws(() => ws.bytes('copy.ts'));
  fs.unlinkSync(path.join(root, 'copy.ts'));
  fs.symlinkSync(storage, path.join(root, 'other'), 'junction');
  assert.throws(() => ws.resolve('other/x'));
  fs.unlinkSync(path.join(root, 'other'));
  assert.equal(ws.search({ query: 'age\\s+\\d+', regex: true }).hits[0].path, 'src/main.ts');
  assert.equal(ws.search({ query: 'age' }).hits.length, 2);
  assert.equal(ws.search({ query: 'hidden' }).hits.length, 0);
  assert.throws(() =>
    configure({ ...raw, browserOrigins: [`http://127.0.0.1:${raw.adminPort}`] }, storage),
  );
  assert.throws(() => configure({ ...raw, browserOrigins: ['https://example.org'] }, storage));
});
test('review before editing, move, delete, create, replace, reversible checkpoints', async (t) => {
  const { w, ws, write } = await fixture(t);
  write('a.txt', 'Hello, 世界\r\n');
  write('b.txt', 'B');
  write('c.txt', 'C');
  const request = w.propose({
    title: 'Batch',
    operations: [
      {
        kind: 'replace',
        path: 'a.txt',
        sha256: ws.read('a.txt').sha256,
        edits: [{ find: 'Hello', replace: 'Hi' }],
      },
      { kind: 'move', path: 'b.txt', to: 'dir/b.txt' },
      { kind: 'delete', path: 'c.txt' },
      { kind: 'create', path: 'new.txt', text: 'new' },
    ],
  });
  assert.equal(request.status, 'pending');
  assert.ok(request.diff.includes('+Hi'));
  assert.equal(ws.read('b.txt').text, 'B');
  assert.equal((await w.decide(request.id, true)).status, 'done');
  assert.equal(ws.bytes('a.txt').toString(), 'Hi, 世界\r\n');
  assert.equal(ws.read('dir/b.txt').text, 'B');
  assert.equal(ws.bytes('c.txt', true), null);
  assert.equal(ws.list().length, 1);
  await assert.rejects(w.decide(request.id, true));
  const restore = w.propose({ title: 'Restore', checkpoint: ws.list()[0].id });
  assert.equal((await w.decide(restore.id, true)).status, 'done');
  assert.equal(ws.read('b.txt').text, 'B');
  assert.equal(ws.read('c.txt').text, 'C');
  assert.equal(ws.bytes('new.txt', true), null);
  assert.equal(ws.list().length, 2);
  write('b.txt', 'newer work');
  assert.throws(() => ws.undo(ws.list().find((x) => x.title === 'Restore').id));
});
test('denials, stale reads, exact matches and preflight prevent unintended writes', async (t) => {
  const { w, ws, write } = await fixture(t);
  write('d', 'two two');
  assert.throws(() => ws.changes([{ kind: 'replace', path: 'd', edits: [{ find: 'two', replace: 'x' }] }]));
  const batch = {
    title: 'update',
    operations: [
      { kind: 'create', path: 'first', text: 'a' },
      { kind: 'write', path: 'd', sha256: ws.read('d').sha256, text: 'updated' },
    ],
  };
  const denied = w.propose(batch);
  await w.decide(denied.id, false);
  assert.equal((await w.review(denied.id)).status, 'denied');
  const pending = w.propose(batch);
  write('d', 'human');
  assert.equal((await w.decide(pending.id, true)).status, 'failed');
  assert.equal(ws.bytes('first', true), null);
  assert.equal(ws.read('d').text, 'human');
  assert.throws(() => w.propose(batch));
});
test('failed multi-file edit compensates already committed files', async (t) => {
  const { ws } = await fixture(t);
  const plan = ws.changes(['first', 'second'].map((p) => ({ path: p, kind: 'create', text: 'hello' })));
  const update = ws.update.bind(ws);
  ws.update = (c, ...args) => {
    if (c.path === 'second') throw Error('simulated write error');
    return update(c, ...args);
  };
  assert.throws(() => ws.apply(plan, 'rollback'));
  assert.equal(ws.bytes('first', true), null);
  assert.equal(ws.list()[0].status, 'rolled-back');
});
test('notes survive process reload, migrate legacy notes.json and reject mismatched versions', async (t) => {
  const { w, cfg } = await fixture(t);
  const note = w.saveNote('workspace', { title: 'Milestone', body: 'one' });
  const other = new Workbench(cfg);
  assert.equal(other.readNote('workspace', note.id).body, 'one');
  other.saveNote('workspace', { ...note, body: 'two' });
  assert.throws(() => other.saveNote('workspace', { ...note, body: 'three' }));
  assert.throws(() => other.saveNote('workspace', { version: note.version, title: 'No ID', body: 'x' }));
  assert.throws(() => other.saveNote('workspace', { title: 'Ghost', body: 'x' }, 'unknown-session'));
  await other.close();

  // Legacy notes.json migration into notes/index.json + <id>.md
  const { cfg: legacyCfg } = await fixture(t);
  fs.rmSync(path.join(legacyCfg.state, 'notes'), { recursive: true, force: true });
  fs.writeFileSync(
    path.join(legacyCfg.state, 'notes.json'),
    JSON.stringify([
      {
        id: '11111111-1111-4111-8111-111111111111',
        kind: 'plan',
        title: 'Legacy note',
        body: 'migrated body',
        status: 'active',
        at: '2026-01-01T00:00:00.000Z',
        version: '0'.repeat(64),
      },
    ]),
  );
  const migrated = new Workbench(legacyCfg);
  const list = migrated.listNotes('workspace');
  assert.equal(list.length, 1);
  assert.equal(list[0].title, 'Legacy note');
  assert.equal(list[0].kind, undefined);
  assert.equal(migrated.readNote('workspace', list[0].id).body, 'migrated body');
  assert.equal(fs.existsSync(path.join(legacyCfg.state, 'notes', 'index.json')), true);
  assert.equal(fs.existsSync(path.join(legacyCfg.state, 'notes', `${list[0].id}.md`)), true);
  await migrated.close();
});
test('workspace memory enforces 4000-char limit, keeps 3 snapshots, redacts secrets and rolls back', async (t) => {
  const { w } = await fixture(t);
  const m0 = w.readMemory(true);
  assert.equal(m0.body, '');
  assert.throws(() => w.updateMemory({ body: 'x'.repeat(4001), version: m0.version }));
  const m1 = w.updateMemory({
    body: 'v1 token sk-abcdefghijklmnopqrstuvwxyz1234',
    version: m0.version,
  });
  assert.equal(m1.redacted, true);
  assert.ok(!m1.body.includes('sk-abcdefghijklmnopqrstuvwxyz1234'));
  const m2 = w.updateMemory({ body: 'v2', version: m1.version });
  const m3 = w.updateMemory({ body: 'v3', version: m2.version });
  const m4 = w.updateMemory({ body: 'v4', version: m3.version });
  const m5 = w.updateMemory({ body: 'v5', version: m4.version });
  assert.equal(m5.body, 'v5');
  const full = w.readMemory(true);
  assert.equal(full.snapshots.length, 3);
  assert.deepEqual(
    full.snapshots.map((s) => s.body),
    ['v4', 'v3', 'v2'],
  );
  const rolled = w.rollbackMemory(m3.version);
  assert.equal(rolled.body, 'v3');
});
test('notes redact high-confidence secrets without mangling git SHAs and support archive/delete quota', async (t) => {
  const { w } = await fixture(t);
  const gitSha = 'd0678e6a1b2c3d4e5f60718293a4b5c6d7e8f901';
  const saved = w.saveNote('workspace', {
    title: 'Secrets',
    body: `commit ${gitSha}\ntoken sk-abcdefghijklmnopqrstuvwxyz1234\nAuthorization: Bearer my-super-secret-token-123456`,
  });
  assert.equal(saved.redacted, true);
  const stored = w.readNote('workspace', saved.id);
  assert.ok(stored.body.includes(gitSha));
  assert.ok(!stored.body.includes('sk-abcdefghijklmnopqrstuvwxyz1234'));
  assert.ok(!stored.body.includes('my-super-secret-token-123456'));

  for (let i = 0; i < 99; i++) {
    w.saveNote('workspace', { title: `Item ${i}`, body: `body ${i}` });
  }
  assert.throws(() => w.saveNote('workspace', { title: 'Overflow', body: 'full' }));
  w.archiveNote('workspace', saved.id, true);
  assert.equal(w.listNotes('workspace').length, 99);
  assert.equal(w.listNotes('workspace', { includeArchived: true }).length, 100);
  const extra = w.saveNote('workspace', { title: 'After archive', body: 'fits' });
  assert.throws(() => w.archiveNote('workspace', saved.id, false));
  w.deleteNote('workspace', extra.id);
  assert.equal(w.archiveNote('workspace', saved.id, false).status, 'active');
});
test('corrupt state JSON files recover safely with backup without blocking startup or polling', async (t) => {
  const { cfg } = await fixture(t);
  for (const name of ['memory.json', 'events.json', 'conversations.json', 'refresh.json']) {
    fs.writeFileSync(path.join(cfg.state, name), '{not valid json');
  }
  fs.mkdirSync(path.join(cfg.state, 'notes'), { recursive: true });
  fs.writeFileSync(path.join(cfg.state, 'notes', 'index.json'), '{not valid json');
  const recovered = new Workbench(cfg);
  assert.deepEqual(recovered.listNotes('workspace'), []);
  assert.equal(recovered.readMemory().body, '');
  assert.doesNotThrow(() => recovered.state());
  const backups = fs.readdirSync(cfg.state).filter((f) => f.includes('.corrupt-'));
  const noteBackups = fs.readdirSync(path.join(cfg.state, 'notes')).filter((f) => f.includes('.corrupt-'));
  assert.equal(backups.length, 4);
  assert.equal(noteBackups.length, 1);
  await recovered.close();
});
test('language service resolves cross-file definitions and semantic diagnostics', async (t) => {
  const { ws, write } = await fixture(t);
  write('lib.ts', 'export const size = 10;');
  write('main.ts', "import {size} from './lib';\nconst item: string = size;");
  const definition = await inspectCode(ws, { action: 'definition', path: 'main.ts', line: 2, column: 23 });
  assert.equal(definition.result[0].path, 'lib.ts');
  const diagnostics = await inspectCode(ws, { action: 'diagnostics', path: 'main.ts' });
  assert.ok(diagnostics.result.some((d) => d.code === 2322));
});
test('multi-line replacement preserves CRLF from a normalized context', async (t) => {
  const { ws, w, write } = await fixture(t);
  write('src/test.ts', 'first\r\nsecond\r\nthird');
  const file = ws.read('src/test.ts');
  assert.equal(file.eol, 'CRLF');
  const r = w.propose({
    title: 'two lines',
    operations: [
      {
        kind: 'replace',
        path: file.path,
        sha256: file.sha256,
        edits: [{ find: 'first\nsecond', replace: 'one\ntwo' }],
      },
    ],
  });
  await w.decide(r.id, true);
  assert.equal(ws.bytes(file.path).toString(), 'one\r\ntwo\r\nthird');
});

test('explicit edits of ignored outputs and project settings follow only the global policy', async (t) => {
  const { w, ws, write } = await fixture(t, { readOnly: true, ignore: ['build/'] });
  write('.gitignore', 'generated/\n');
  const create = (path) => w.propose({ title: path, operations: [{ kind: 'create', path, text: 'test' }] });
  const first = create('generated/a.txt');
  assert.equal(first.status, 'pending');
  assert.equal((await w.decide(first.id, true)).status, 'done');
  for (const [mode, path] of [
    ['sandbox', 'build/index.js'],
    ['turbo', '.vscode/settings.json'],
  ]) {
    w.updatePolicy({ mode });
    assert.equal(create(path).status, 'done');
    assert.equal(ws.read(path).text, 'test');
  }
  assert.deepEqual([...ws.walk()], ['.gitignore']);
  assert.throws(() => create('../outside'));
});

test('walk propagates validated dirs and nested .gitignore while skipping links, hardlinks and nested repos', async (t) => {
  const { ws, write, root, storage } = await fixture(t, { ignore: ['top-ignore/'] });
  write('.gitignore', 'ignored-dir/\n*.log\n');
  write('src/.gitignore', 'secret-local.ts\n');
  write('src/a.ts', 'export const a = 1;');
  write('src/secret-local.ts', 'skip');
  write('src/nested/b.ts', 'export const b = 2;');
  write('src/nested/debug.log', 'skip');
  write('ignored-dir/x.ts', 'skip');
  write('top-ignore/y.ts', 'skip');
  write('nested-repo/code.ts', 'skip');
  fs.mkdirSync(path.join(root, 'nested-repo', '.git'), { recursive: true });
  write('src/hl-src.ts', 'export const hl = 1;');
  fs.linkSync(path.join(root, 'src', 'hl-src.ts'), path.join(root, 'src', 'hardlink.ts'));
  fs.symlinkSync(storage, path.join(root, 'src', 'junction'), 'junction');
  assert.deepEqual([...ws.walk('src')], ['src/.gitignore', 'src/a.ts', 'src/nested/b.ts']);
  assert.deepEqual(
    [...ws.walk('src', 40, true)],
    ['src/.gitignore', 'src/a.ts', 'src/nested/', 'src/nested/b.ts'],
  );
  assert.deepEqual([...ws.walk('.')], ['.gitignore', 'src/.gitignore', 'src/a.ts', 'src/nested/b.ts']);
});

test('redactSecrets masks key=value credentials and URL #key fragments; conversations externalize diffs and split global files', async (t) => {
  const { w, cfg } = await fixture(t);
  const note = w.saveNote('workspace', {
    title: 'Config note',
    body: 'api_key=supersecret12345\npassword: mypassvalue99\nhttps://example.com/#token=abcdef123456',
  });
  const readNote = w.readNote('workspace', note.id);
  assert.ok(!readNote.body.includes('supersecret12345'));
  assert.ok(!readNote.body.includes('mypassvalue99'));
  assert.ok(!readNote.body.includes('abcdef123456'));

  // Externalized evidence diff
  const branch = w.history.importCopy({ title: 'Diff branch', text: 'hello' });
  w.history.record(branch.id, { kind: 'edit', diff: '--- a/x\n+++ b/x\n+hello\n' });
  const rawConv = JSON.parse(fs.readFileSync(path.join(cfg.state, 'conversations.json'), 'utf8'));
  const storedEvidence = rawConv.branches.find((b) => b.id === branch.id).evidence[0];
  assert.equal(storedEvidence.diff, undefined);
  assert.ok(storedEvidence.diffFile.endsWith('.diff'));
  assert.equal(w.history.get(branch.id).evidence[0].diff, '--- a/x\n+++ b/x\n+hello\n');

  // Split global conversations + legacy migration
  const saved = w.history.saveAi({
    scope: 'global',
    title: 'Split global',
    turns: [{ user: 'hi', assistant: 'hello' }],
  });
  assert.ok(fs.existsSync(path.join(cfg.storage, 'global-conversations', 'index.json')));
  assert.ok(fs.existsSync(path.join(cfg.storage, 'global-conversations', `${saved.id}.json`)));
  assert.equal(w.history.list('en', 'global').items.length, 1);
});
