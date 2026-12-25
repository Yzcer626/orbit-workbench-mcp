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
test('notes survive process reload and reject mismatched versions', async (t) => {
  const { w, cfg } = await fixture(t);
  const note = w.remember({ title: 'Milestone', kind: 'plan', body: 'one' });
  const other = new Workbench(cfg);
  assert.equal(other.note(note.id).body, 'one');
  other.remember({ ...note, body: 'two' });
  assert.throws(() => other.remember({ ...note, body: 'three' }));
  await other.close();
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
