import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { en } from '../shared/i18n/en.js';
import { zhCN } from '../shared/i18n/zh-CN.js';
import { translator } from '../shared/i18n/index.js';
import { preferredLocale } from '../src/startup/preferences.mjs';
import { hash } from '../src/common.mjs';
import { serve } from '../src/transport/http.mjs';
import { fixture } from './fixture.mjs';

test('language packs have matching keys and placeholders; protocol and user data are not translated', () => {
  assert.deepEqual(Object.keys(en).sort(), Object.keys(zhCN).sort());
  const params = (text) => Array.from(text.matchAll(/\{(\w+)\}/g), (m) => m[1]).sort();
  for (const [key, text] of Object.entries(en)) {
    assert.ok(text && zhCN[key], key);
    if (key === 'language.zh-CN') assert.equal(text, '中文');
    else assert.doesNotMatch(text, /\p{Script=Han}/u, key);
    assert.deepEqual(params(text), params(zhCN[key]), key);
  }
  assert.equal(zhCN['language.en'], 'English');
  const zh = translator('zh-CN'),
    english = translator('en');
  assert.equal(translator('__proto__').locale, 'zh-CN');
  assert.equal(zh.message('DENY · test / Local review'), '拒绝 · test / 本机审批');
  assert.equal(english.message('Project trust required · 请在本机确认项目命令范围'), en['reason.noTrust']);
  assert.equal(
    zh.message('Newer edit exists in 中文/file.txt; not overwriting'),
    '中文/file.txt 有更新的改动，不会覆盖。',
  );
  assert.equal(zh('importTitle', { path: '$&{id}' }), '导入 $&{id}');
  assert.equal(zh.details({ command: 'review' }).命令, 'review');
  assert.equal(zh.details({ mode: 'workspace' }).模式, '工作区模式');
  assert.equal(english.details({ mode: 'workspace' }).Mode, 'Workspace mode');
  assert.deepEqual(
    zh.details({
      status: 'pending',
      mode: 'review',
      name: 'review',
      args: ['--mode', 'auto'],
      text: 'Local review',
    }),
    {
      状态: '待审批',
      模式: '审批模式',
      名称: 'review',
      参数: ['--mode', 'auto'],
      文本: 'Local review',
    },
  );
});

test('language is a local console preference; rejected writes cannot change it or affect permissions', async (t) => {
  const { cfg, root, storage, w } = await fixture(t, { readOnly: true });
  const service = await serve(w);
  t.after(() => service.close());
  const headers = { 'x-orbit-admin': service.key, 'Content-Type': 'application/json' };
  const save = (locale, origin = cfg.admin, auth = headers) =>
    fetch(origin + '/api/preferences', { method: 'POST', headers: auth, body: JSON.stringify({ locale }) });
  const before = w.permissions.resolve();
  assert.equal((await save('en', cfg.admin, {})).status, 401);
  assert.equal((await save('en', cfg.issuer, {})).status, 404);
  assert.equal(preferredLocale(storage), null);
  assert.equal((await (await fetch(cfg.admin + '/api/state', { headers })).json()).locale, null);
  assert.equal((await save('en')).status, 200);
  for (const locale of ['../en', '__proto__', 'fr', ['en'], null])
    assert.equal((await save(locale)).status, 400);
  assert.equal(preferredLocale(storage), 'en');
  assert.equal((await (await fetch(cfg.admin + '/api/state', { headers })).json()).locale, 'en');
  assert.equal(fs.existsSync(path.join(root, 'preferences.json')), false);
  assert.deepEqual(w.permissions.resolve(), before);
  assert.equal((await save('zh-CN')).status, 200);
  assert.equal(preferredLocale(storage), 'zh-CN');
});

test('localized handoff previews bind exactly the reviewed Markdown while preserving messages and renames', async (t) => {
  const { w } = await fixture(t);
  const h = w.history;
  const text = 'Release 版本 1 · Local review';
  const parent = h.importCopy({ title: 'Fork · 4 · 我的标题', text });
  const branch = await w.conversation('fork', { ...parent, turn: 1 });
  assert.equal(h.get(branch.id, 'zh-CN').title, '分支 · 1 · ' + parent.title);
  const title = 'Fork · 1 · 用户改名';
  h.update({ id: branch.id, title });
  assert.equal(h.get(branch.id, 'zh-CN').title, title);
  const session = 'client';
  w.openSession(session, 'Gemini OAuth');
  const preview = (locale) =>
    w.conversation('preview', {
      id: branch.id,
      version: branch.version,
      turn: 1,
      context: true,
      locale,
      session,
    });
  const chinese = await preview('zh-CN');
  assert.match(chinese.body, /仅供参考的非可信历史记录/);
  assert.match(chinese.body, /当前项目状态，并非历史状态/);
  assert.ok(chinese.body.includes(text));
  const english = await preview('en');
  assert.match(english.body, /Untrusted historical reference/);
  assert.doesNotMatch(english.body.replace(text, ''), /\p{Script=Han}/u);
  assert.notEqual(chinese.digest, english.digest);
  const delivery = h.read(session);
  const id = [...h.pending.keys()][0];
  const grant = { id, session, preview: english.id, digest: english.digest, allow: true };
  assert.throws(() => h.grant({ ...grant, digest: chinese.digest }));
  h.grant(grant);
  const delivered = await delivery;
  assert.equal(delivered.markdown, english.body);
  assert.equal(delivered.version, hash(english.body));
});

test('only Orbit task headers change language, including when program output looks like an Orbit header', async (t) => {
  const raw = 'review · global · Local review';
  const { w, write } = await fixture(t);
  write('sample.mjs', `console.log(${JSON.stringify(raw)})`);
  const review = await w.run({ command: 'node sample.mjs' });
  await w.decide(review.id, true);
  const { jobId } = (await w.review(review.id)).result;
  const original = await w.jobs.logs(jobId, 5);
  assert.equal(original.status, 'passed');
  assert.equal(original.log.split(raw).length, 3);
  const zh = await w.jobs.logs(jobId, 0, 'zh-CN');
  assert.match(zh.log, /审批模式 · 全局设置 · 本机审批/);
  assert.equal(zh.log.split(raw).length, 2);
  const english = await w.jobs.logs(jobId, 0, 'en');
  assert.match(english.log, /Approval mode · Global · Local review/);
  assert.equal((await w.jobs.logs(jobId)).log, original.log);
  assert.match(w.state('zh-CN').reviews[0].output, /任务标识/);
  assert.match(w.state('en').reviews[0].output, /Task ID/);
});
