import { test } from 'node:test';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import assert from 'node:assert/strict';
import path from 'node:path';
import fs from 'node:fs';
import { fixture, port } from './fixture.mjs';
import { base } from '../src/startup/config.mjs';
import { launch } from '../src/execution/browser.mjs';
import { serve } from '../src/transport/http.mjs';
import { pause } from '../src/common.mjs';
const browser = { skip: process.env.ORBIT_BROWSER_TEST !== '1' };

test(
  'counter demo copy: deny → edit three files → verify → preview → browser assertion → stop → restore',
  browser,
  async (t) => {
    const portNumber = await port(),
      origin = `http://127.0.0.1:${portNumber}`;
    const { w, ws, root, write } = await fixture(t, {
      browserOrigins: [origin],
    });
    fs.cpSync(path.join(base, 'demo'), root, { recursive: true });
    write('preview.mjs', ws.read('preview.mjs').text.replaceAll('4320', String(portNumber)));
    const service = await serve(w);
    t.after(() => service.close());
    const client = new Client({ name: 'orbit-demo', version: '2.1.0' });
    const { value } = service.auth.localToken();
    await client.connect(
      new StreamableHTTPClientTransport(service.auth.resource, {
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
    assert.ok((await decide((await call('list_files')).id)).files.includes('index.html'));
    const originals = await Promise.all(
      ['counter.mjs', 'index.html', 'counter.test.mjs'].map(async (path) =>
        decide((await call('read_file', { path })).id),
      ),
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
    const batch = { title: 'Counter +2', operations, verifyCommand: 'node --test counter.test.mjs' };
    await decide((await call('propose_changes', batch)).id, 'deny');
    assert.equal(w.jobs.list().length, 0);
    const result = await decide((await call('propose_changes', batch)).id);
    assert.equal(result.files.length, 3);
    assert.equal(result.verification, 'pending');
    const verified = await decide(result.verificationReviewId);
    const logs = await call('job_logs', { id: verified.jobId, waitSeconds: 8 });
    assert.equal(logs.code, 0, logs.log);
    const { jobId: id } = await decide(
      (await call('job_start', { command: 'node preview.mjs', timeoutSec: 3600 })).id,
    );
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
    await call('workspace_note_save', {
      title: 'Counter +2',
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

test('touch and keyboard help on a narrow dashboard without a mouse', browser, async (t) => {
  const { w, cfg } = await fixture(t);
  const service = await serve(w);
  t.after(() => service.close());
  const b = await launch('auto');
  t.after(() => b.close());
  const page = await b.newPage({ hasTouch: true, viewport: { width: 360, height: 640 } });
  page.setDefaultTimeout(5000);
  await page.goto(cfg.admin + '/#' + service.key);
  const help = page.locator('.overview .help').first();
  const tip = page.getByRole('tooltip');
  await help.tap();
  await tip.waitFor();
  await help.tap();
  await tip.waitFor({ state: 'hidden' });
  await help.press('Shift+Tab');
  await page.keyboard.press('Tab');
  await tip.waitFor();
  await page.keyboard.press('Escape');
  await tip.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('dialog[open]').count(), 0);
});

test('real console: keyboard, global modes, fork and responsive navigation', browser, async (t) => {
  const { w, cfg, folder } = await fixture(t, { browserOrigins: ['http://127.0.0.1:4320'] });
  const file = path.join(folder, 'transcript.jsonl');
  fs.writeFileSync(
    file,
    '{"role":"user","content":"hello"}\n{"role":"assistant","content":"public reply"}\n',
  );
  w.history.connect({ path: file, host: 'app', projectId: cfg.projectId });
  w.updatePolicy({ scope: 'global', mode: 'turbo' });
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
    assert.equal(await page.getByRole('menuitemradio').count(), 4);
    assert.match(await menu.textContent(), /全局权限预设/);
    assert.match(await page.locator('[aria-checked=true]').textContent(), /极速模式/);
    if (process.env.ORBIT_VISUAL_TEST === '1') {
      await page.evaluate(() => {
        document.getElementById('folder').textContent = 'D:\\Projects\\Counter';
        document.getElementById('project').textContent = 'Counter';
      });
      await page.screenshot({ path: '.playwright/permissions-menu.png' });
    }
    await page.keyboard.press('ArrowUp');
    await page.keyboard.press('Enter');
    await page.waitForFunction(
      () => document.querySelector('#permissions>button')?.textContent === '审批模式',
    );
    await trigger.click();
    assert.match(await menu.textContent(), /全局权限预设/);
    assert.match(await page.locator('[aria-checked=true]').textContent(), /审批模式/);
    await page.keyboard.press('Escape');
    assert.ok(await trigger.evaluate((n) => document.activeElement === n));
    await trigger.click();
    await menu.getByRole('menuitemradio', { name: /极速/ }).click();
    await page.locator('dialog').waitFor();
    await page.locator('dialog small').filter({ hasText: '所有工作区' }).waitFor();
    await page.keyboard.press('Escape');
    assert.equal(w.permissions.resolve().mode, 'review');
    await page.locator('[data-tab=memory]').click();
    await page.locator('.subnav').getByRole('button', { name: '会话', exact: true }).click();
    await page.getByText('public reply').first().waitFor();
    await page.getByRole('button', { name: '创建会话分支', exact: true }).last().click();
    await page.getByText('在当前目录创建分支').click();
    await page.getByText(/分支来源/).waitFor();
    await page.getByText('在 Gemini 网页版中继续', { exact: false }).click();
    await page.getByText(/仅供参考的非可信历史记录/).waitFor();
    assert.match(await page.locator('dialog pre').innerText(), /\*\*助手\*\*/);
    await page.keyboard.press('Escape');
    w.saveNote('workspace', { title: 'Orbit '.repeat(20), body: 'A'.repeat(8400) });
    w.propose({
      title: 'Review a file with long lines',
      operations: [{ kind: 'create', path: 'long.txt', text: 'X'.repeat(8000) }],
    });
    w.browser({ url: 'http://127.0.0.1:4320' });
    await page.getByRole('button', { name: '刷新', exact: true }).click();
    const mainTabs = ['home', 'memory', 'reviews', 'jobs', 'history', 'settings'];
    assert.deepEqual(
      await page.locator('#nav button').evaluateAll((bs) => bs.map((b) => b.dataset.tab)),
      mainTabs,
    );
    const sub = (name) => page.locator('.subnav').getByRole('button', { name, exact: true });
    await page.locator('[data-tab=reviews]').click();
    await sub('文件变更').click();
    await page.locator('.diff').filter({ hasText: 'long.txt' }).waitFor();
    assert.equal(await page.locator('.list .item').count(), 1);
    await sub('待审批').click();
    assert.equal(await page.locator('.list .item').count(), 2);
    await sub('命令').click();
    await page.locator('.empty').waitFor();
    await sub('浏览器测试').click();
    await page.reload();
    await page.locator('[data-tab=reviews][aria-current=page]').waitFor();
    await page.locator('.subnav [aria-pressed=true]').filter({ hasText: '浏览器测试' }).waitFor();
    assert.equal(await page.locator('.list .item').count(), 1);
    await page.locator('article pre').filter({ hasText: '127.0.0.1:4320' }).waitFor();
    await page.locator('[data-tab=home]').click();
    await page.getByRole('button', { name: '连接客户端', exact: true }).click();
    await page.getByRole('button', { name: '返回概览' }).click();
    await page.locator('.overview').waitFor();
    async function checkLayout(lang) {
      const en = lang === 'en';
      for (const size of [
        { width: 360, height: 640 },
        { width: 1200, height: 720 },
      ]) {
        await page.setViewportSize(size);
        for (const [tab, child] of [
          ['home'],
          ['home', en ? 'Connections' : '连接客户端'],
          ['memory'],
          ['memory', en ? 'Notes' : '笔记'],
          ['memory', en ? 'Conversations' : '会话'],
          ['reviews'],
          ['reviews', en ? 'Browser QA' : '浏览器测试'],
          ['jobs'],
          ['history'],
          ['history', en ? 'Activity' : '操作记录'],
          ['settings'],
        ]) {
          const target = !child
            ? page.locator(`[data-tab=${tab}]`)
            : tab === 'home'
              ? page.getByRole('button', { name: child, exact: true })
              : sub(child);
          await target.click();
          await target.and(page.locator('[aria-busy=true]')).waitFor({ state: 'hidden' });
          assert.equal(await page.locator('#nav [aria-current=page]').getAttribute('data-tab'), tab);
          if (child && tab !== 'home') assert.equal(await sub(child).getAttribute('aria-pressed'), 'true');
          const text = await page.locator('body').innerText();
          if (lang === 'en') {
            const content = tab === 'settings' ? text.replace('Language\n中文\nEnglish', '') : text;
            assert.doesNotMatch(content, /\p{Script=Han}/u, tab);
          } else
            assert.doesNotMatch(
              text,
              /Global permission preset|Approval mode|Fork Conversation|Forked from|Continue in Gemini Web|Browser QA|Local Console|Loopback|Language|This Conversation|Turbo|\b(?:user|assistant|pending|applied|global|project trust)\b/,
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
    const themes = page.getByRole('radiogroup', { name: '主题' });
    const system = themes.getByRole('radio', { name: '跟随系统' });
    assert.ok(await system.isChecked());
    await system.press('ArrowRight');
    assert.ok(await themes.getByRole('radio', { name: '浅色' }).isChecked());
    await themes.getByRole('radio', { name: '深色' }).check();
    assert.equal(await page.locator('html').getAttribute('data-theme'), 'dark');
    await themes.getByRole('radio', { name: '浅色' }).check();
    await page.getByLabel('语言').selectOption('en');
    await page.getByLabel('Language').waitFor();
    await page.reload();
    await page.locator('html[lang="en"][data-theme="light"] #permissions>button').waitFor();
    await page.getByLabel('Language').waitFor();
    assert.equal(await page.getByLabel('Language').inputValue(), 'en');
    assert.ok(await page.getByRole('radio', { name: 'Light' }).isChecked());
    await page.getByRole('button', { name: 'About MCP auto-reconnect' }).hover();
    assert.match(await page.getByRole('tooltip').innerText(), /after a restart/);
    await page.locator('[data-tab=memory]').click();
    await page.locator('.subnav').getByRole('button', { name: 'Conversations', exact: true }).click();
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
    assert.match(await menu.innerText(), /Global permission preset/);
    assert.match(await menu.innerText(), /Approval mode/);
    assert.doesNotMatch(await menu.innerText(), /\p{Script=Han}/u);
    assert.ok(await menu.evaluate((n) => n.scrollWidth <= n.clientWidth + 2));
    await page.keyboard.press('Escape');
    await page.locator('[data-tab=settings]').click();
    await page.getByLabel('Language').selectOption('zh-CN');
    await page.getByLabel('语言').waitFor();
    assert.equal(await trigger.innerText(), '审批模式');
    assert.equal(await page.locator('#offline').isVisible(), false);
    assert.deepEqual(errors, []);
  } finally {
    await b.close();
  }
});

test(
  'task monitor: review, filter, follow live output and stop a client task at 360px',
  browser,
  async (t) => {
    const { w, cfg } = await fixture(t);
    const service = await serve(w);
    t.after(() => service.close());
    const b = await launch('auto');
    t.after(() => b.close());
    const page = await b.newPage({ viewport: { width: 1100, height: 750 } });
    page.setDefaultTimeout(5000);
    const button = (name) => page.getByRole('button', { name, exact: true });
    const nav = page.locator('[data-tab=jobs]');
    await page.goto(cfg.admin + '/#' + service.key);
    await nav.click();
    await page.getByText('暂无执行任务').waitFor();
    assert.equal(await button('运行命令').count(), 0);
    assert.equal(await page.locator('#content input').count(), 0);
    w.openSession('test-client', 'Gemini OAuth');
    const first = `node -e "console.log('first')"`;
    await w.run({ command: first }, 'test-client');
    await button('刷新').click();
    await page.locator('[data-tab=reviews]').click();
    await page.locator('article pre').filter({ hasText: first }).waitFor();
    assert.equal(w.jobs.list().length, 0);
    await button('批准此次操作').click();
    await button('查看任务日志').click();
    await page
      .locator('article pre')
      .filter({ hasText: /本机审批.*first/s })
      .waitFor();
    await page.locator('[data-tab=settings]').click();
    const preset = page.getByLabel('全局权限预设', { exact: true });
    assert.deepEqual(await preset.locator('option').allTextContents(), [
      '极速模式',
      '工作区模式',
      '沙盒模式',
      '审批模式',
    ]);
    await preset.selectOption('turbo');
    assert.equal(await preset.inputValue(), 'review');
    await button('开启极速模式').click();
    await button('极速模式').waitFor();
    const failed = await w.run({ command: 'node -e "process.exit(7)"' }, 'test-client');
    await w.jobs.logs(failed.result.jobId, 5);
    const running = await w.run(
      { command: `node -e "setInterval(()=>console.log(12345), 300)"`, timeoutSec: 45 },
      'test-client',
    );
    await button('刷新').click();
    await nav.click();
    await nav.locator('.pill').filter({ hasText: '1' }).waitFor();
    await button('已完成').click();
    await page.getByRole('button', { name: '已完成', pressed: true }).waitFor();
    await page.locator('.list').getByText(first).waitFor();
    assert.equal(await page.locator('.list .item').count(), 1);
    await button('失败').click();
    await page.locator('article').getByText('退出码 7').waitFor();
    await page.locator('.subnav button').filter({ hasText: '运行中' }).click();
    await page
      .locator('article pre[data-job]')
      .filter({ hasText: /无需审批.*12345/s })
      .waitFor();
    await page.getByText('执行详情').click();
    await page.locator('article').getByText('Gemini OAuth').waitFor();
    await page.setViewportSize({ width: 360, height: 640 });
    await page.locator('.list').getByRole('button', { name: '停止' }).click();
    await page.locator('dialog pre').filter({ hasText: 'setInterval' }).waitFor();
    await button('取消').click();
    assert.equal(w.jobs.get(running.result.jobId).status, 'running');
    await page.locator('.list .item').click();
    await page.locator('article').getByRole('button', { name: '停止' }).click();
    await page.locator('dialog').getByRole('button', { name: '停止' }).click();
    await nav.locator('.pill').waitFor({ state: 'detached' });
    await button('全部').click();
    await page.locator('.list').getByText('已停止').waitFor();
    assert.ok(await page.locator('#content').evaluate((n) => n.scrollWidth <= n.clientWidth));
    assert.equal(w.jobs.get(running.result.jobId).status, 'stopped');
    assert.equal(w.jobs.list().length, 3);
    assert.equal(w.reviews.size, 1);
  },
);
