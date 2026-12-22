const $ = (id) => document.getElementById(id);
const secret = location.hash.slice(1) || sessionStorage.getItem('orbit');
if (location.hash) {
  history.replaceState(null, '', '/');
  sessionStorage.setItem('orbit', secret);
}
const labels = {
  edit: '修改文件',
  restore: '恢复检查点',
  job: '执行命令',
  git: 'Git 变更',
  browser: '浏览器验证',
  report: '验证报告',
  tasks: '任务清单',
  memory: '项目记忆',
  plan: '实施计划',
  pending: '待审批',
  requested: '已提交',
  approved: '已批准',
  running: '执行中',
  denied: '已拒绝',
  expired: '已过期',
  failed: '失败',
  done: '已执行',
  passed: '通过',
  stopped: '已停止',
  timeout: '已超时',
  saved: '已保存',
  applied: '已应用',
};
const tabs = {
  reviews: '审批收件箱',
  jobs: '运行任务',
  notes: '项目笔记',
  history: '检查点',
  activity: '操作记录',
};
let tab = 'reviews',
  state,
  last = '',
  timer,
  revision = 0;
function text(el, s) {
  el.textContent = String(s);
  return el;
}
function node(tag, s = '', cls = '') {
  const el = document.createElement(tag);
  el.className = cls;
  return text(el, s);
}
function toast(message) {
  text($('toast'), message);
  $('toast').hidden = false;
  clearTimeout(timer);
  timer = setTimeout(() => ($('toast').hidden = true), 3500);
}
function button(label, fn, cls = '') {
  const el = node('button', label, cls);
  el.onclick = async () => {
    el.disabled = true;
    try {
      await fn();
    } catch (e) {
      if ($('dialog').open) $('detail').append(node('p', e.message, 'warn'));
      else toast(e.message);
    } finally {
      el.disabled = false;
    }
  };
  return el;
}
function actions(...buttons) {
  const div = node('div', '', 'actions');
  div.append(...buttons);
  return div;
}
async function api(endpoint, post = false) {
  const res = await fetch('/api/' + endpoint, {
    method: post ? 'POST' : 'GET',
    headers: { 'x-orbit-admin': secret || '' },
  });
  if (res.status === 401)
    throw new Error('请在本机运行 node src/cli.mjs console，使用完整的私密地址打开工作台。');
  if (!res.ok) throw new Error((await res.json().catch(() => ({}))).error || '请求失败');
  return res.json();
}
function modal(title, ...children) {
  text($('dialogTitle'), title);
  $('detail').replaceChildren(...children);
  $('dialog').showModal();
}
function stamp(time) {
  return new Date(time).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    second: '2-digit',
    hour12: false,
  });
}
function card(title, meta, status) {
  const box = node('article', '', 'card'),
    row = node('div', '', 'row'),
    desc = node('div');
  desc.append(node('h3', title), node('div', meta, 'meta'));
  row.append(desc);
  if (status) row.append(node('span', labels[status] || status, 'tag ' + status));
  box.append(row);
  return box;
}
function empty(title, subtitle, btn) {
  const box = node('div', '', 'empty');
  box.append(node('h3', title), node('div', subtitle));
  if (btn) box.append(btn);
  return box;
}
function connect() {
  if (!state) return;
  const parts = [
    node(
      'h3',
      state.stdio
        ? 'STDIO · 本地客户端'
        : state.remote
          ? 'Gemini · 远程 OAuth'
          : 'Streamable HTTP · 仅本机',
    ),
  ];
  if (!state.stdio) {
    const pair = state.remote;
    parts.push(
      node('pre', state.endpoint),
      node(
        'p',
        pair
          ? '把地址添加到 Gemini 自定义应用。只在你发起的授权页面输入一次性配对码，5 分钟内有效。'
          : '在客户端填写此地址，并使用 Authorization: Bearer <令牌> 请求头。本地令牌 8 小时内有效。',
      ),
      node(
        'p',
        '凭据允许读取项目、笔记和任务日志，不要发到聊天或提交到仓库。重启将使所有令牌失效。',
        'warn',
      ),
    );
    const output = node('div');
    parts.push(
      actions(
        button(
          '撤销全部授权',
          async () => {
            if (confirm('断开所有 HTTP 客户端？')) {
              await api('auth/reset', true);
              text(output, '已撤销所有授权。');
            }
          },
          'danger',
        ),
        button(
          pair ? '生成配对码' : '生成本地令牌',
          async () => {
            const { value, expiresAt } = await api(pair ? 'auth/pair' : 'auth/local', true);
            output.replaceChildren(
              node('pre', value),
              node('p', '有效期至 ' + stamp(expiresAt * 1000)),
              button('复制到剪贴板', async (e) => {
                await navigator.clipboard.writeText(value);
                text(output, '已复制，请妥善保管。');
              }),
            );
          },
          'primary',
        ),
      ),
      output,
    );
  } else parts.push(node('p', '当前客户端使用标准输入输出直接通信，无需 HTTP 令牌。'));
  parts.push(
    node('h3', '本机配置'),
    node('pre', state.filename),
    node('p', '在本机编辑配置后重启服务。连接 Gemini 的步骤见仓库 docs/GEMINI.md。请勿公开控制台地址。'),
  );
  modal('连接客户端', ...parts);
}
function review(r) {
  const box = card(r.title, `${labels[r.kind]} · ${stamp(r.at)} · ${r.id.slice(0, 8)}`, r.status);
  if (r.detail) {
    const pre = node('pre', '', 'diff');
    for (const line of r.detail.split('\n'))
      pre.append(node('span', line, line.startsWith('+') ? 'ins' : line.startsWith('-') ? 'del' : ''));
    box.append(pre);
  }
  if (r.error) box.append(node('p', r.error, 'warn'));
  if (r.status === 'pending') {
    const warnings = {
      job: '命令会以你的系统权限运行当前项目代码。请确认项目与依赖可信，检查本地更改。',
      git: 'Git 会使用本机配置与钩子。推送会将提交公开给远端，切换分支会更新工作区。',
      browser: '浏览器可能点击或提交数据，截图、日志和页面内容会返回给客户端。',
    };
    if (r.kind === 'edit' && r.detail.includes('--- Verify after edit'))
      warnings.edit = '本次授权也会在修改后运行上面列出的本机命令，请核对命令、项目代码和依赖。';
    if (warnings[r.kind]) box.append(node('p', warnings[r.kind], 'warn'));
    const decide = async (action) => {
      const out = await api(`reviews/${r.id}/${action}`, true);
      toast(out.error || labels[out.status]);
      await refresh(true);
    };
    box.append(
      actions(
        button('拒绝', () => decide('deny'), 'danger'),
        button('批准并执行', () => decide('approve'), 'primary'),
      ),
    );
  }
  if (r.output) {
    const details = node('details');
    details.append(node('summary', '执行结果'), node('pre', r.output));
    box.append(details);
  }
  if (r.screenshot)
    box.append(
      actions(
        button('查看截图', async () => {
          const img = node('img');
          img.alt = '验证截图';
          img.src = 'data:image/jpeg;base64,' + (await api('images/' + r.id)).data;
          modal(r.title, img);
        }),
      ),
    );
  return box;
}
function jobs() {
  const cards = state.jobs.map((j) => {
    const box = card(
      j.name,
      `${stamp(j.at)} · ${j.step}/${j.steps} 步` + (j.code != null ? ` · 退出码 ${j.code}` : ''),
      j.status,
    );
    const buttons = [
      button('查看日志', async () => {
        const out = await api('jobs/' + j.id);
        modal(j.name, node('pre', out.log || '暂无输出', 'log'));
      }),
    ];
    if (j.status === 'running')
      buttons.push(
        button(
          '停止任务',
          async () => {
            await api(`jobs/${j.id}/stop`, true);
            await refresh(true);
          },
          'danger',
        ),
      );
    box.append(actions(...buttons));
    return box;
  });
  if (!state.readOnly && state.recipes.length) {
    cards.push(node('h3', '可用命令与工作流'));
    for (const r of state.recipes) {
      const box = card(r.name, r.steps ? r.steps.join(' → ') : `${r.description} · 超时 ${r.timeoutSec} s`);
      box.firstChild.append(
        button('提交审批', async () => {
          await api('recipes/' + r.name, true);
          switchTab('reviews');
        }),
      );
      cards.push(box);
    }
  }
  return cards.length ? cards : [empty('暂无运行任务', '在本地配置中添加命令，重启后即可运行。')];
}
function render(checkpoints) {
  const pending = state.reviews.filter((r) => r.status === 'pending');
  const count = pending.length;
  text($('count'), count);
  text($('running'), state.jobs.filter((j) => j.status === 'running').length);
  text($('nnotes'), state.artifacts.length);
  text($('mode'), state.readOnly ? 'READ ONLY' : state.stdio ? 'STDIO' : state.remote ? 'OAUTH' : 'LOCAL');
  text($('folder'), state.root);
  text($('project'), state.root.split(/[\\/]/).at(-1));
  $('overview').hidden = tab !== 'reviews';
  text(
    $('headline'),
    state.readOnly ? '当前工作区为只读' : count ? `${count} 项操作等待你的确认` : '所有待办已处理',
  );
  text(
    $('caption'),
    count
      ? '逐项核对执行内容。未处理的请求会在 10 分钟后过期。'
      : '文件改动、运行命令和浏览器测试都会先提交到这里。',
  );
  let cards = [];
  if (tab === 'reviews') {
    cards = [...pending, ...state.reviews.filter((r) => r.status !== 'pending')].map(review);
    if (!cards.length)
      cards = [
        empty(
          '还没有审批请求',
          '连接 MCP 客户端，或先试着提交一个本机任务。',
          button('查看可用任务', () => switchTab('jobs')),
        ),
      ];
  }
  if (tab === 'jobs') cards = jobs();
  if (tab === 'activity')
    cards = state.activity.map((a) =>
      card(labels[a.kind] || a.kind, stamp(a.at) + ' · ' + a.id.slice(0, 8), a.event),
    );
  if (tab === 'notes')
    cards = state.artifacts.map((n) => {
      const box = card(n.title, stamp(n.at), n.kind);
      box.firstChild.append(
        button('阅读', async () => modal(n.title, node('pre', (await api('notes/' + n.id)).body))),
      );
      return box;
    });
  if (tab === 'history')
    cards = checkpoints.map((cp) => {
      const box = card(cp.title, stamp(cp.at) + ' · ' + cp.files.length + ' 个文件', cp.status);
      box.append(node('pre', cp.files.join('\n')));
      if (!state.readOnly && cp.status === 'applied')
        box.append(
          actions(
            button('预览回滚', async () => {
              await api('checkpoints/' + cp.id, true);
              switchTab('reviews');
            }),
          ),
        );
      return box;
    });
  if (!cards.length)
    cards = [
      empty(
        '暂无' + tabs[tab],
        tab === 'history' ? '通过审批的文件改动会自动生成检查点。' : '项目活动会显示在这里。',
      ),
    ];
  $('content').replaceChildren(...cards);
}
async function refresh(force = false) {
  const rev = ++revision;
  try {
    const data = await api('state'),
      cp = tab === 'history' ? await api('checkpoints') : [];
    if (rev !== revision) return;
    text($('live'), '本机服务在线');
    $('live').className = 'ready';
    $('offline').hidden = true;
    const key = JSON.stringify([data, cp, tab]);
    if (key === last && !force) return;
    state = data;
    last = key;
    render(cp);
  } catch (e) {
    text($('live'), '未连接');
    $('live').className = '';
    $('offline').hidden = false;
    text($('offline'), e.message);
  }
}
function switchTab(name) {
  tab = name;
  text($('heading'), tabs[tab]);
  document
    .querySelectorAll('nav button')
    .forEach((b) => b.classList.toggle('selected', b.dataset.tab === tab));
  refresh(true);
}
document.querySelectorAll('[data-tab]').forEach((b) => (b.onclick = () => switchTab(b.dataset.tab)));
$('reload').onclick = () => refresh(true);
$('connect').onclick = connect;
$('close').onclick = () => $('dialog').close();
$('dialog').onclose = () => $('detail').replaceChildren();
refresh();
setInterval(() => {
  if (!document.hidden) refresh();
}, 2500);
