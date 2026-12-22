import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fixture, port } from './fixture.mjs';
import { base } from '../src/config.mjs';
import { launch } from '../src/browser.mjs';
import { serve } from '../src/http.mjs';
import { pause } from '../src/common.mjs';
const browser = { skip: process.env.ORBIT_BROWSER_TEST !== '1' };
const recipe = (...args) => ({ executable: process.execPath, args });

test(
  'counter demo copy: deny → edit three files → verify → preview → browser assertion → stop → restore',
  browser,
  async (t) => {
    const portNumber = await port(),
      origin = `http://127.0.0.1:${portNumber}`;
    const { w, ws, root, write } = await fixture(t, {
      commands: { test: recipe('--test', 'counter.test.mjs'), preview: recipe('preview.mjs') },
      workflows: { verify: ['test'] },
      browserOrigins: [origin],
    });
    fs.cpSync(path.join(base, 'demo'), root, { recursive: true });
    write('preview.mjs', ws.read('preview.mjs').text.replaceAll('4320', String(portNumber)));
    const service = await serve(w);
    t.after(() => service.close());
    const client = new Client({ name: 'orbit-demo', version: '2.1.0' });
    const { value } = service.auth.localToken();
    await client.connect(
      new StreamableHTTPClientTransport(new URL('/mcp', w.cfg.issuer), {
        requestInit: { headers: { Authorization: 'Bearer ' + value } },
      }),
    );
    t.after(() => client.close());
    async function call(name, args = {}) {
      const result = await client.callTool({ name, arguments: args });
      assert.ok(!result.isError, result.content[0].text);
      return JSON.parse(result.content[0].text);
    }
    async function decide(id, action = 'approve') {
      const response = await fetch(w.cfg.admin + '/api/reviews/' + id + '/' + action, {
        method: 'POST',
        headers: { 'x-orbit-admin': service.key },
      });
      assert.equal(response.status, 200);
      const state = await response.json();
      assert.equal(state.status, action === 'approve' ? 'done' : 'denied', state.error);
      return (await call('review_status', { id })).result;
    }
    assert.equal((await call('project_info')).projectId, w.cfg.projectId);
    assert.ok((await call('list_files')).files.includes('index.html'));
    const originals = await Promise.all(
      ['counter.mjs', 'index.html', 'counter.test.mjs'].map((path) => call('read_file', { path })),
    );
    const operations = originals.map(({ path, sha256, text }) => ({
      path,
      sha256,
      kind: 'write',
      text: text
        .replace('value + 1', 'value + 2')
        .replace('加一', '加二')
        .replace('next(1), 2', 'next(1), 3'),
    }));
    const batch = { title: 'Counter +2', operations, verify: 'verify' };
    await decide((await call('propose_changes', batch)).id, 'deny');
    assert.equal(w.jobs.list().length, 0);
    const result = await decide((await call('propose_changes', batch)).id);
    assert.equal(result.files.length, 3);
    assert.equal(result.verification, 'pending');
    const verified = await decide(result.verificationReviewId);
    const logs = await call('job_logs', { id: verified.jobId, waitSeconds: 8 });
    assert.equal(logs.code, 0, logs.log);
    const { jobId: id } = await decide((await call('job_start', { name: 'preview' })).id);
    for (let i = 0; i < 60 && !w.jobs.get(id).log.includes('Preview:'); i++) await pause(30);
    const qa = await call('browser_test', {
      url: origin,
      steps: [
        { action: 'text', selector: '#score', value: '0' },
        { action: 'click', selector: '#plus' },
        { action: 'text', selector: '#score', value: '2' },
      ],
    });
    const report = await decide(qa.id);
    assert.equal(report.passed, true, report.failure);
    assert.ok((await w.review(qa.id)).result.image.data);
    await call('artifact_save', {
      title: 'Counter +2',
      kind: 'report',
      body: 'verify exit 0; #score 0 → 2',
    });
    assert.equal((await call('job_stop', { id })).status, 'stopped');
    await decide((await call('checkpoint_restore', { id: result.checkpoint })).id);
    assert.deepEqual(
      originals.map((f) => ws.read(f.path).sha256),
      originals.map((f) => f.sha256),
    );
  },
);

test('real console: keyboard, temporary override, fork and responsive navigation', browser, async (t) => {
  const { w, cfg, folder } = await fixture(t, { commands: { verify: recipe('--version') } });
  const file = path.join(folder, 'transcript.jsonl');
  fs.writeFileSync(
    file,
    '{"role":"user","content":"hello"}\n{"role":"assistant","content":"public reply"}\n',
  );
  w.history.connect({ path: file, host: 'app', projectId: cfg.projectId });
  w.updatePolicy({
    session: 'console',
    scope: 'project',
    mode: 'turbo',
    confirm: w.permissions.scope().digest,
    commands: ['verify'],
  });
  const service = await serve(w);
  t.after(() => service.close());
  const b = await launch('auto');
  try {
    const page = await b.newPage({ viewport: { width: 1100, height: 750 }, colorScheme: 'dark' });
    page.setDefaultTimeout(5000);
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.goto(cfg.admin + '/#' + service.key);
    const trigger = page.locator('#permissions>button');
    await trigger.focus();
    await page.keyboard.press('Enter');
    const menu = page.getByRole('menu');
    await menu.waitFor();
    assert.equal(await page.getByRole('menuitemradio').count(), 2);
    assert.match(await menu.textContent(), /自动模式需要终端沙箱/);
    assert.match(await page.locator('[aria-checked=true]').textContent(), /来自设置/);
    if (process.env.ORBIT_VISUAL_TEST === '1') {
      await page.evaluate(() => {
        document.getElementById('folder').textContent = 'D:\\Projects\\Counter';
        document.getElementById('project').textContent = 'Counter';
      });
      await page.screenshot({ path: 'docs/orbit-v2.png' });
    }
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () => document.querySelector('#permissions>button')?.textContent === '逐次审批',
    );
    await trigger.click();
    assert.match(await menu.textContent(), /本次会话/);
    assert.doesNotMatch(await page.locator('[aria-checked=true]').textContent(), /来自设置/);
    await page.keyboard.press('Escape');
    assert.ok(await trigger.evaluate((n) => document.activeElement === n));
    await trigger.click();
    await menu.getByRole('menuitemradio', { name: /极速/ }).click();
    await page.locator('dialog').waitFor();
    await page.locator('dialog small.warn').filter({ hasText: '沙箱外' }).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(w.permissions.resolve('console').mode, 'review');
    await page.locator('[data-tab=chat]').click();
    await page.getByText('public reply').first().waitFor();
    await page.getByRole('button', { name: '创建会话分支', exact: true }).last().click();
    await page.getByText('在当前目录创建分支').click();
    await page.getByText(/分支来源/).waitFor();
    await page.getByText('在 Gemini 网页版中继续', { exact: false }).click();
    await page.getByText(/仅供参考的非可信历史记录/).waitFor();
    assert.match(await page.locator('dialog pre').innerText(), /\*\*助手\*\*/);
    await page.keyboard.press('Escape');
    w.remember({ kind: 'report', title: 'Orbit '.repeat(20), body: 'A'.repeat(8400) });
    w.propose({
      title: 'Review a file with long lines',
      operations: [{ kind: 'create', path: 'long.txt', text: 'X'.repeat(8000) }],
    });
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    async function checkLayout(lang) {
      for (const size of [
        { width: 360, height: 640 },
        { width: 1200, height: 720 },
      ]) {
        await page.setViewportSize(size);
        for (const tab of [
          'home',
          'chat',
          'reviews',
          'jobs',
          'notes',
          'history',
          'qa',
          'activity',
          'settings',
          'connect',
        ]) {
          await page.locator(`[data-tab=${tab}]`).click();
          await page.waitForTimeout(80);
          const text = await page.locator('body').innerText();
          if (lang === 'en') assert.doesNotMatch(text, /\p{Script=Han}/u, tab);
          else
            assert.doesNotMatch(
              text,
              /Local Permissions|Request Review|From settings|Fork Conversation|Forked from|Continue in Gemini Web|Browser QA|Local Console|Loopback|Language|This Conversation|Turbo|\b(?:user|assistant|pending|applied|global|project trust)\b/,
              tab,
            );
          assert.equal(
            await page.locator('#content').evaluate((n) => n.scrollWidth > n.clientWidth + 2),
            false,
            tab,
          );
        }
      }
    }
    await checkLayout('zh-CN');
    await page.locator('[data-tab=settings]').click();
    await page.getByLabel('主题').selectOption('light');
    await page.getByLabel('语言').selectOption('en');
    await page.getByLabel('Language').waitFor();
    await page.reload();
    await page.locator('html[lang="en"][data-theme="light"] #permissions>button').waitFor();
    await page.getByLabel('Language').waitFor();
    assert.equal(await page.getByLabel('Language').inputValue(), 'en');
    await page.getByRole('button', { name: 'About MCP auto-reconnect' }).hover();
    assert.match(await page.getByRole('tooltip').innerText(), /after a restart/);
    await page.locator('[data-tab=chat]').click();
    await page.getByText(/Forked from/).waitFor();
    await page.getByText('Continue in Gemini Web', { exact: false }).click();
    await page.getByText(/Untrusted historical reference/).waitFor();
    assert.doesNotMatch(await page.locator('dialog').innerText(), /\p{Script=Han}/u);
    await page.keyboard.press('Escape');
    await page.evaluate(() => {
      document.documentElement.style.zoom = '1.5';
    });
    await checkLayout('en');
    await page.setViewportSize({ width: 420, height: 680 });
    await trigger.click();
    await menu.waitFor();
    assert.match(await menu.innerText(), /Auto needs/);
    assert.match(await menu.innerText(), /This Conversation/);
    assert.doesNotMatch(await menu.innerText(), /\p{Script=Han}/u);
    assert.ok(await menu.evaluate((n) => n.scrollWidth <= n.clientWidth + 2));
    await page.keyboard.press('Escape');
    await page.locator('[data-tab=settings]').click();
    await page.getByLabel('Language').selectOption('zh-CN');
    await page.getByLabel('语言').waitFor();
    assert.equal(await trigger.innerText(), '逐次审批');
    assert.equal(await page.locator('#offline').isVisible(), false);
    assert.deepEqual(errors, []);
  } finally {
    await b.close();
  }
});
