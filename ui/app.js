import {
  t,
  setLocale,
  el,
  button,
  tool,
  stack,
  flex,
  field,
  hint,
  help,
  explain,
  dismissHelp,
  label,
  row,
  pill,
  empty,
  pre,
  select,
  group,
  controlGroup,
  section,
  permissionMenu,
  modes,
} from './shared.js';
import { settings, choose } from './settings.js';
import { connection, launcher, connectionStatus } from './startup.js';
import { conversations, resetConversations } from './conversations.js';
import { platform } from './browser.js';
const $ = (id) => document.getElementById(id);
setLocale(platform.preferences?.getItem('lang'));
document.documentElement.dataset.theme = platform.preferences?.getItem('theme') || 'system';
const tabs = [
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
];
const badge = (s) => pill(t.value('status', s), s);
const dateTime = (value) => new Date(value).toLocaleString(t.locale);
const time = (value) => new Date(value).toLocaleTimeString(t.locale);
function reviewTitle(r) {
  if (r.kind === 'read') return t.value('reader', r.title);
  if (r.kind === 'git') return 'Git · ' + t.value('action', r.title.split(' · ')[1]);
  if (r.kind === 'browser') return t('qa') + ' · ' + r.title.split(' · ')[1];
  if (r.kind === 'worktree') return t('worktreeTitle');
  if (r.restoreId) return t('restoreTitle', { id: r.restoreId });
  if (r.importPath) return t('importTitle', { path: r.importPath });
  return r.title;
}
let tab = platform.tabs?.getItem('tab') || 'home',
  state,
  session = 'console',
  lastMenu,
  closeMenu,
  generation = 0,
  serial = 0,
  toastTimer;
const selected = {},
  scroll = {};
const ctx = {
  platform,
  api,
  dialog,
  confirm: confirmAction,
  close,
  toast,
  go,
  refresh,
  split,
  copy,
  stopOrbit,
  diff,
  get data() {
    return state;
  },
  get session() {
    return session;
  },
  get permissions() {
    return state.permissions;
  },
  get handoffs() {
    return state.handoffs;
  },
};
function toast(text) {
  clearTimeout(toastTimer);
  $('toast').hidden = false;
  $('toast').textContent = text;
  toastTimer = setTimeout(() => ($('toast').hidden = true), 5000);
}
function error(e) {
  if ($('dialog').open) {
    $('problem')?.remove();
    const msg = el('p', 'danger', t.message(e.message));
    msg.id = 'problem';
    msg.role = 'alert';
    $('detail').prepend(msg);
    $('dialog').scrollTop = 0;
  } else toast(t.message(e.message));
}
window.addEventListener('orbit-error', (e) => error(e.detail));
window.addEventListener('unhandledrejection', (e) => error(e.reason));
window.addEventListener('resize', dismissHelp);
document.addEventListener('scroll', dismissHelp, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') dismissHelp();
});
document.addEventListener('pointerdown', (e) => {
  if (!e.target.closest('.help')) dismissHelp();
});
function api(path, data) {
  return platform.api(path, data, t.locale, state?.projectId);
}
function dialog(title, ...nodes) {
  dismissHelp();
  $('dialogTitle').textContent = title;
  $('detail').replaceChildren(...nodes.filter((n) => n !== false && n != null));
  if (!$('dialog').open) $('dialog').showModal();
  $('dialog').scrollTop = 0;
}
function close() {
  $('dialog').close();
}
function confirmAction(title, message, run, { subject, danger, action = t('confirm') } = {}) {
  dialog(
    title,
    subject && el('strong', '', subject),
    hint(message),
    flex(button(action, run, danger ? 'outline danger' : 'primary'), button(t('cancel'), close)),
  );
}
function stopOrbit() {
  confirmAction(
    t('startup.stop'),
    t('startup.stopHint'),
    async () => {
      await api('stop', {});
      clearInterval(poll);
      clearTimeout(toastTimer);
      serial++;
      platform.tabs?.removeItem('orbit');
      $('dialog').onclose = null;
      close();
      if (platform.embedded) return platform.disconnect();
      document.body.replaceChildren(empty(t('cli.stopRequested')));
    },
    { subject: state.root, danger: true },
  );
}
$('close').onclick = close;
$('dialog').onclose = () => $('detail').replaceChildren();
function copySelection(value) {
  // The Antigravity iframe may not have clipboard-write permission. Keep
  // this synchronous with the click and inside the active modal, if any.
  const previous = document.activeElement;
  const field = el('textarea', 'copy-buffer');
  field.readOnly = true;
  field.value = value;
  ($('dialog').open ? $('dialog') : document.body).append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    previous?.focus({ preventScroll: true });
  }
}
function copy(text, title = t('copy')) {
  return button(
    title,
    async () => {
      const value = typeof text === 'function' ? text() : text;
      if (platform.embedded && copySelection(value)) return toast(t('copied'));
      try {
        await navigator.clipboard.writeText(value);
        toast(t('copied'));
      } catch {
        if (!platform.embedded && copySelection(value)) return toast(t('copied'));
        const field = el('textarea');
        field.readOnly = true;
        field.value = value;
        dialog(t('copy'), hint(t('manualCopy')), field);
        field.select();
      }
    },
    'outline',
    'copy',
  );
}
function go(next, id) {
  close();
  if (next !== tab) $('toast').hidden = true;
  scroll[tab] = $('content').scrollTop;
  tab = next;
  platform.tabs?.setItem('tab', tab);
  if (id) selected[tab] = id;
  return render(true);
}
function split(list, body, show = !!selected[tab]) {
  const back = button(
    t('back'),
    () => {
      delete selected[tab];
      return render(true);
    },
    'back',
    'back',
  );
  return el(
    'div',
    'split' + (show ? ' show' : ''),
    el('div', 'list', list),
    el('article', 'document', back, body),
  );
}
async function master(items, describe, detail) {
  if (!items.length) return empty(t('empty'));
  const current = items.find((x) => x.id === selected[tab]) || items[0];
  if (['reviews', 'qa'].includes(tab) && !matchMedia('(max-width:720px)').matches)
    selected[tab] = current.id;
  const list = items.map((item) =>
    button(describe(item), () => go(tab, item.id), 'item ' + (current === item ? 'selected' : '')),
  );
  return split(list, await detail(current));
}
function diff(text) {
  const parts = text.split(/(?=^Index: |^diff --git |^={20,}$)/m);
  const result = stack();
  for (const part of parts) {
    const block = el('div', 'diff');
    let left = 0,
      right = 0;
    for (const line of part.split('\n')) {
      const h = line.match(/^@@ -(\d+)(?:,\d+)? \+(\d+)/);
      if (h) {
        left = +h[1];
        right = +h[2];
      }
      const added = line.startsWith('+') && !line.startsWith('+++ '),
        removed = line.startsWith('-') && !line.startsWith('--- '),
        both = line.startsWith(' ');
      block.append(
        el(
          'div',
          added ? 'plus' : removed ? 'minus' : '',
          el('span', '', left && (removed || both) ? left++ : ''),
          el('span', '', right && (added || both) ? right++ : ''),
          el('span', '', line || ' '),
        ),
      );
    }
    result.append(group(part.match(/^(?:Index: |\+\+\+ )(.+)$/m)?.[1] || t('diff'), block, true));
  }
  return result;
}
function dashboard() {
  const p = ctx.permissions,
    open = state.reviews.filter((r) => r.status === 'pending'),
    jobs = state.jobs.filter((j) => j.status === 'running');
  const summary = (tab, title, count, id) =>
    button(
      [el('strong', 'grow', title), pill(count, count ? 'pending' : '')],
      () => go(tab, id),
      'summary',
      tab,
    );
  const mcpHint = state.stdio
    ? t('stdioHint')
    : [t('mcpHint'), !state.remote && t('startup.loopback')].filter(Boolean).join(' ');
  return stack(
    el(
      'div',
      'overview',
      state.startup && launcher(ctx),
      row(
        explain('Orbit MCP', mcpHint),
        '',
        state.stdio ? pill('stdio') : connectionStatus(state),
        button(t('connectAction'), () => go('connect'), 'outline', 'connect'),
      ),
    ),
    p.reason && el('small', 'warn', t.message(p.reason)),
    state.native &&
      row(
        explain(t('panelActivity'), t('panelHistory')),
        state.native,
        button(t('chat'), () => go('chat'), 'outline', 'chat'),
      ),
    el(
      'div',
      'summaries',
      summary('reviews', t('status.pending'), open.length, open[0]?.id),
      summary('jobs', t('activeJobs'), jobs.length, jobs[0]?.id),
      state.handoffs.length > 0 && summary('chat', t('handoffHistory'), state.handoffs.length),
    ),
    ...open.slice(0, 4).map((r) =>
      row(
        reviewTitle(r),
        t.value('kind', r.kind),
        button(t('reviewAction'), () => go('reviews', r.id), 'primary'),
      ),
    ),
    ...jobs.map((j) =>
      row(
        j.name,
        '',
        badge(j.status),
        button(t('jobLogs'), () => go('jobs', j.id), 'outline'),
      ),
    ),
  );
}
function reviewList(qa = false) {
  return master(
    state.reviews.filter((r) => !qa || r.kind === 'browser'),
    (r) => stack(label(reviewTitle(r), t.value('kind', r.kind) + ' · ' + time(r.at)), badge(r.status)),
    async (r) => {
      const box = stack(
        flex(el('h2', '', reviewTitle(r)), badge(r.status)),
        hint(`${dateTime(r.at)} · ${r.id} · ${t.session(r.session)}`),
        r.status === 'pending' && hint(state.root),
      );
      if (r.error) box.append(el('p', 'danger', t.message(r.error)));
      if (r.detail && r.kind === 'job') {
        const { command, ...details } = JSON.parse(r.detail);
        box.append(el('pre', 'command-line', command), pre(t.details(details)));
      } else if (r.detail)
        box.append(
          ['edit', 'restore'].includes(r.kind)
            ? diff(r.detail)
            : pre(t.details(parseOutput(r.detail) ?? r.detail)),
        );
      if (r.verifyCommand)
        box.append(
          hint(t('verifyAfterEdit', { mode: modes[state.permissions.mode] })),
          el('pre', 'command-line', r.verifyCommand),
        );
      if (r.verification) box.append(flex(t('verificationWritten'), badge(r.verification)));
      if (r.verificationError)
        box.append(el('p', 'warn', t('verificationFailure'), ': ', t.message(r.verificationError)));
      if (r.verificationReviewId)
        box.append(button(t('linkedCommand'), () => go('reviews', r.verificationReviewId), 'outline'));
      if (r.jobId) box.append(button(t('jobLogs'), () => go('jobs', r.jobId), 'outline'));
      if (r.passed !== undefined) box.append(flex(t('qa'), badge(r.passed ? 'passed' : 'failed')));
      if (r.failure) box.append(el('p', 'danger', t.message(r.failure)));
      if (r.output) box.append(pre(r.output));
      if (r.screenshot) {
        const img = el('img');
        img.alt = t('qa');
        const image = await api(`images/${r.id}`);
        img.src = `data:${image.mimeType};base64,${image.data}`;
        box.append(img);
      }
      if (r.status === 'pending') {
        const decide = async (action) => {
          await api(`reviews/${r.id}/${action}`, {});
          await refresh(true);
        };
        const allow = button(t('approveOnce'), () => decide('approve'), 'primary', 'check');
        allow.disabled = state.busy || r.mode !== state.permissions.mode;
        if (r.mode !== state.permissions.mode) box.append(el('small', 'warn', t('pendingMode')));
        box.append(
          hint(
            t(r.kind === 'job' ? 'commandWarning' : r.kind === 'read' ? 'readWarning' : 'approvalScope'),
          ),
          el(
            'div',
            'sticky flex',
            allow,
            button(t('deny'), () => decide('deny'), 'outline danger'),
            hint(t('expires') + time(r.until)),
          ),
        );
      }
      return box;
    },
  );
}
function parseOutput(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
function newCommand() {
  const command = el('input');
  command.maxLength = 8000;
  command.autocomplete = 'off';
  command.spellcheck = false;
  const timeout = el('input');
  Object.assign(timeout, { type: 'number', min: 1, max: 14400, value: 180, required: true });
  const mode = state.permissions.mode;
  const run = button(
    t(mode === 'review' ? 'submitForReview' : 'run'),
    async () => {
      if (!timeout.reportValidity()) return;
      const result = await api('jobs', {
        command: command.value,
        timeoutSec: timeout.valueAsNumber,
        expectedMode: mode,
      });
      close();
      await refresh();
      const jobId = result.result?.jobId;
      await go(jobId ? 'jobs' : 'reviews', jobId || result.id);
    },
    'primary',
  );
  run.disabled = true;
  command.oninput = () => {
    run.disabled = !command.value.trim();
  };
  dialog(
    t('runCommand'),
    hint(`${state.shell} · ${state.root}`),
    field(t('field.command'), command),
    field(t('field.timeoutSec'), timeout),
    hint(t(mode === 'review' ? 'reviewRequired' : mode === 'sandbox' ? 'sandboxHint' : 'turboHint')),
    flex(run, button(t('cancel'), close)),
  );
  command.focus();
}
async function jobs() {
  const results = await master(
    state.jobs,
    (j) =>
      label(
        j.command.length > 100 ? j.command.slice(0, 100) + '…' : j.command,
        `${t.value('status', j.status)} · ${j.code ?? '–'}`,
      ),
    async (j) => {
      const data = await api('jobs/' + j.id);
      const logs = pre(data.log || '…');
      if (data.status === 'running') logs.dataset.job = data.id;
      const actions = flex(badge(data.status), copy(data.log));
      if (data.status === 'running')
        actions.append(
          button(
            t('stop'),
            async () => {
              await api(`jobs/${j.id}/stop`, {});
              await refresh(true);
            },
            'outline danger',
          ),
        );
      const end = data.ended ? Date.parse(data.ended) : Date.now();
      const duration = t('seconds', { count: ((end - Date.parse(data.at)) / 1000).toFixed(1) });
      return stack(
        pre(j.command),
        actions,
        hint(`${duration} · ${t('exitCode')} ${data.code ?? '–'} · ${data.id}`),
        logs,
      );
    },
  );
  return stack(
    row(
      t('localTaskPolicy') + modes[state.permissions.mode],
      [state.shell, state.permissions.mode === 'sandbox' && state.sandbox, state.root]
        .filter(Boolean)
        .join(' · '),
      button(t('runCommand'), newCommand, 'primary', 'jobs'),
    ),
    state.jobs.length > 0 && results,
  );
}
function oauthSwitch() {
  const enabled = state.oauthEnabled;
  const toggle = button(
    t(enabled ? 'oauthOn' : 'oauthOff'),
    async () => {
      await api('auth/oauth', { oauthEnabled: !enabled });
      const focused = document.activeElement === toggle;
      await refresh(true);
      if (focused) $('oauth-switch')?.focus({ preventScroll: true });
    },
    'oauth-switch',
  );
  toggle.id = 'oauth-switch';
  toggle.role = 'switch';
  toggle.setAttribute('aria-label', t('oauthLogin'));
  toggle.setAttribute('aria-checked', String(enabled));
  return row(explain(t('oauthLogin'), t('oauthLoginHint')), '', toggle);
}
function connect() {
  const auth = async (mode) => {
    const data = await api('auth/' + mode, {});
    dialog(
      t(mode === 'pair' ? 'pairingCode' : 'localToken'),
      el('strong', '', state.root + ' · ' + modes[state.permissions.mode]),
      hint(t('pair.service')),
      hint(t('pair.write')),
      hint(t(mode === 'pair' ? 'pairHint' : 'tokenHint')),
      el('small', 'warn', t('keepPrivate') + dateTime(data.expiresAt * 1000)),
      pre(data.value),
      copy(data.value),
    );
    await refresh();
  };
  const panelEnabled = state.panel || state.panelRemembered || state.panelControl || state.panelPairing;
  const panel = async () => {
    const change = async () => {
      await api('panel', { session: panelEnabled ? null : session });
      close();
      await refresh(true);
    };
    if (!panelEnabled) return change();
    confirmAction(t('panelDisable'), t('panelDisconnectWarning'), change, {
      subject: state.root,
      action: t('panelDisable'),
      danger: true,
    });
  };
  const authorizePanel = async () => {
    const { until } = await api('panel', { offer: true });
    const code = el('input');
    code.inputMode = 'numeric';
    code.autocomplete = 'off';
    code.maxLength = 8;
    const abort = () => api('panel', { cancel: true }).then(() => refresh(true));
    const cleanup = () => void abort().catch(error);
    const accept = button(
      t('panelAuthorize'),
      async () => {
        const result = await api('panel', { code: code.value.trim() });
        if (!result.linked) throw Error(t('panelWrongCode'));
        $('dialog').removeEventListener('close', cleanup);
        close();
        await refresh(true);
      },
      'primary',
    );
    dialog(
      t('panelAuthorize'),
      el('strong', '', state.root),
      hint(t('panelRisk')),
      field(t('panelEnter'), code),
      hint(t('expires') + time(until)),
      flex(accept, button(t('cancel'), close)),
    );
    $('dialog').addEventListener('close', cleanup, { once: true });
    code.focus();
  };
  const revoke = () =>
    confirmAction(
      t('confirmRevoke'),
      t('revokeHint'),
      async () => {
        await api('auth/reset', {});
        close();
        await refresh(true);
      },
      { subject: state.root, danger: true },
    );
  const oauthTitle = t('geminiWeb') + ' · OAuth';
  const pair = button(t('pair'), () => auth('pair'), 'outline');
  return el(
    'div',
    'stack control-page',
    connection(ctx),
    controlGroup(
      'clients',
      t('connectionMethods'),
      null,
      !state.stdio &&
        !state.remote &&
        row(
          explain(t('localMcp'), t('loopbackToken')),
          '',
          button(t('createToken'), () => auth('local'), 'outline'),
        ),
      !state.stdio && oauthSwitch(),
      !state.stdio &&
        (state.remote && state.funnel?.active === false
          ? row(oauthTitle, '', pill(t('startup.funnelOffline'), 'waiting'))
          : state.remote
            ? row(explain(oauthTitle, t('pairHint')), el('span', 'warn', t('proxyWarning')), pair)
            : section(
                'oauth-details',
                oauthTitle,
                [el('small', 'warn', t('startup.loopback')), flex(pair)],
                pill(t('needsHttps')),
              )),
      row(
        explain('Orbit · Antigravity', t('panelPrivacy')),
        stack(
          state.panelControl && hint(t('panelLinked')),
          state.panel
            ? hint(t('readOnlyPanel') + ' · ' + t.session(state.panel))
            : state.panelRemembered && hint(t('panelRemembered')),
        ),
        !platform.embedded && button(t('panelAuthorize'), authorizePanel, 'outline'),
        !platform.embedded && !panelEnabled && button(t('panelEnable'), panel, 'outline'),
        panelEnabled && button(t('panelDisable'), panel, 'outline danger'),
      ),
    ),
    controlGroup(
      'settings',
      t('connectionManagement'),
      !state.stdio && button(t('revokeAll'), revoke, 'danger outline'),
      section('connection-details', t('connectionDetails'), [
        row(t('workspace'), state.root),
        row(t('field.projectId'), state.projectId),
        state.filename && row(t('configFile'), state.filename),
        el('h3', '', t('sessionList')),
        ...state.sessions.map((s) =>
          row(
            t.sessionLabel(s),
            ['console', 'stdio'].includes(s.id) ? '' : s.id,
            pill(modes[state.permissions.mode]),
          ),
        ),
      ]),
    ),
  );
}
function activityTitle(a) {
  const action = t.value('status', t.value('event', a.event));
  let subject = t.value('kind', a.kind);
  if (a.event === 'settings') subject = t.value('scope', a.kind);
  // Job starts and exits use a command label, not a review kind.
  if (a.event === 'launch' || a.code !== undefined) subject = a.kind;
  return subject + ' · ' + action;
}
const views = {
  home: dashboard,
  chat: () => conversations(ctx),
  reviews: () => reviewList(),
  jobs,
  qa: () => reviewList(true),
  settings: () => settings(ctx),
  connect,
  notes: () =>
    master(
      state.artifacts,
      (a) => label(a.title, t.value('kind', a.kind)),
      async (a) => {
        const { body } = await api('notes/' + a.id);
        return stack(el('h2', '', a.title), hint(dateTime(a.at)), pre(body), copy(body));
      },
    ),
  history: async () =>
    master(
      await api('checkpoints'),
      (c) => label(reviewTitle(c), t.value('status', c.status)),
      (c) => {
        const expectedMode = state.permissions.mode;
        const restore = async () => {
          const result = await api('checkpoints/' + c.id, { expectedMode });
          close();
          await refresh();
          go('reviews', result.id);
        };
        const automatic = expectedMode !== 'review';
        const request = button(
          t(automatic ? 'restoreNow' : 'requestRestore'),
          automatic
            ? () =>
                confirmAction(t('restoreNow'), t('restoreWarning'), restore, {
                  subject: [state.root, ...c.files].join(' · '),
                  action: t('restoreNow'),
                  danger: true,
                })
            : restore,
          'outline',
          'history',
        );
        request.disabled = c.status !== 'applied';
        return stack(
          el('h2', '', reviewTitle(c)),
          hint(dateTime(c.at) + ' · ' + c.id),
          pre(c.files.join('\n')),
          hint(t('restoreWarning')),
          request,
        );
      },
    ),
  activity: () =>
    stack(
      ...(state.activity.length
        ? state.activity.map((a) =>
            row(
              activityTitle(a),
              [
                dateTime(a.at),
                a.command,
                modes[a.mode],
                t.value('scope', a.source),
                t.message(a.reason),
                t.session(a.session),
                a.session === a.id ? null : a.id,
              ]
                .filter(Boolean)
                .join(' · '),
              a.code === undefined ? null : pill(t('exitCode') + ' ' + a.code),
            ),
          )
        : [empty('—')]),
    ),
};
const pageHelp = {
  chat: 'importPrivacy',
  reviews: 'separateReviews',
  jobs: 'jobsHint',
  notes: 'notesHint',
  history: 'historyHint',
  qa: 'qaHint',
  activity: 'activityHint',
};
async function render(reset = false) {
  const n = ++generation;
  if (!state) return;
  dismissHelp();
  $('heading').replaceChildren(
    flex(el('h1', '', t(tab)), pageHelp[tab] && help(t(tab), t(pageHelp[tab]))),
    tool('refresh', t('refresh'), () => refresh(true)),
  );
  for (const node of $('nav').children) node.classList.toggle('selected', node.dataset.tab === tab);
  const top = reset ? scroll[tab] || 0 : $('content').scrollTop;
  const view = await views[tab]();
  if (n !== generation) return;
  $('content').replaceChildren(view);
  $('content').scrollTop = top;
}
async function workspacePicker() {
  if (!state) return;
  const {
    projectId,
    root,
    permissions: { mode: expectedMode },
  } = state;
  const items = stack(hint(t('checking')));
  const active = () => items.isConnected && $('dialog').open && state?.projectId === projectId;
  const folder = el('input');
  folder.autocomplete = 'off';
  folder.required = true;
  const confirmFolder = (choice) => {
    const { root: path, selection, projectId: target } = choice;
    const mode = choice.expectedMode || expectedMode;
    const tips = { review: 'reviewRequired', sandbox: 'sandboxHint', turbo: 'turboHint' };
    confirmAction(
      t('openWorkspace'),
      t(platform.embedded ? 'openPanelWorkspaceWarning' : 'openWorkspaceWarning', {
        mode: modes[mode],
        effect: t(tips[mode]),
        count: state.connection.authorized,
      }),
      async () => {
        await platform.switchWorkspace({
          projectId: target,
          expectedMode: mode,
          source: projectId,
          ...(platform.embedded ? { selection } : { root: path }),
        });
        if (!platform.embedded) await refresh(true);
      },
      { subject: path, action: t(platform.embedded ? 'grantWorkspace' : 'openWorkspace') },
    );
  };
  const open = button(
    t(platform.embedded ? 'pickFolder' : 'openWorkspace'),
    async () => {
      $('problem')?.remove();
      if (platform.embedded) {
        const choice = await platform.pickFolder(active);
        if (choice && active()) confirmFolder(choice);
        return;
      }
      if (!folder.reportValidity()) return;
      const path = folder.value.trim().replace(/^"|"$/g, '');
      const choice = await api('workspaces/pick', { root: path });
      if (active()) confirmFolder(choice);
    },
    'primary',
  );
  dialog(
    t('switchWorkspace'),
    flex(
      pill(t('workspace')),
      help(t('switchWorkspace'), t(platform.embedded ? 'switchPanelHint' : 'switchHint')),
      el('strong', '', root),
    ),
    !platform.embedded && items,
    !platform.embedded && field(t('workspacePath'), folder),
    flex(open, button(t('cancel'), close)),
    platform.embedded && items,
  );
  try {
    const choices = await api('workspaces');
    if (!active()) return;
    items.replaceChildren(
      ...choices.map((item) =>
        button(
          label(item.root.split(/[\\/]/).at(-1), item.root),
          () => confirmFolder(item),
          'outline workspace-choice',
          'app',
        ),
      ),
    );
    items.hidden = !choices.length;
  } catch (e) {
    if (items.isConnected) error(e);
  }
}
function chrome() {
  const p = ctx.permissions;
  $('project').textContent = state.root.split(/[\\/]/).at(-1);
  $('project').title = state.root;
  $('folder').textContent = state.root;
  $('folder').title = state.root;
  $('mode').textContent = state.stdio ? 'stdio' : state.remote ? 'OAuth' : t('loopback');
  const count = state.reviews.filter((r) => r.status === 'pending').length;
  for (const [key, n] of [
    ['reviews', count],
    ['chat', state.handoffs.length],
  ]) {
    const b = $('nav').querySelector(`[data-tab=${key}]`);
    b.querySelector('.pill')?.remove();
    if (n) b.append(pill(n, 'pending'));
  }
  const current = JSON.stringify([p, state.sessions.map((s) => s.id)]);
  if (lastMenu === current) return;
  const restore = $('permissions').contains(document.activeElement);
  closeMenu?.(false);
  lastMenu = current;
  const selector = select(
    state.sessions.map((s) => [
      s.id,
      t.sessionLabel(s) + (['console', 'stdio'].includes(s.id) ? '' : ' · ' + s.id.slice(0, 7)),
    ]),
    session,
    (id) => {
      session = id;
      chrome();
      render();
    },
  );
  selector.title = t('sessionTarget');
  selector.setAttribute('aria-label', selector.title);
  $('target').replaceChildren(selector, help(t('sessionTarget'), t('sessionHint')));
  closeMenu = permissionMenu($('permissions'), p, (key) => choose(ctx, key));
  if (restore) $('permissions').querySelector('button').focus();
}
async function refresh(force = false) {
  const n = ++serial;
  try {
    const next = await api('state');
    if (n !== serial || !next) return;
    if (state && next.projectId !== state.projectId) {
      resetConsole();
      force = true;
    }
    if ((!state || (next.locale && next.locale !== t.locale)) && !$('dialog').open) {
      setLocale(next.locale || t.locale);
      if (next.locale) platform.preferences?.setItem('lang', t.locale);
      buildNavigation();
      force = true;
    }
    if (next.permissions.mode !== state?.permissions.mode) force = true;
    const historyChanged = next.historyRevision !== state?.historyRevision;
    // Defer a new selection while a handoff or source dialog is being reviewed.
    if (historyChanged && tab === 'chat' && $('dialog').open) next.historyRevision = state?.historyRevision;
    const changed = !state || JSON.stringify(next) !== JSON.stringify(state);
    if (!next.sessions.some((s) => s.id === session)) session = 'console';
    state = next;
    $('offline').hidden = true;
    $('live').textContent = t('connected');
    $('live').className = '';
    chrome();
    if (
      force ||
      (tab === 'chat' && historyChanged && !$('dialog').open) ||
      (changed && !['chat', 'settings'].includes(tab))
    )
      await render();
    const live = document.querySelector('pre[data-job]');
    if (live && !changed && !document.getSelection()?.toString()) {
      const { log } = await api('jobs/' + live.dataset.job);
      if (log && log !== live.textContent) {
        const follow = live.scrollHeight - live.scrollTop <= live.clientHeight + 8;
        live.textContent = log;
        if (follow) live.scrollTop = live.scrollHeight;
      }
    }
    if ($('handoff-actions')) $('handoff-actions').dispatchEvent(new Event('sync'));
  } catch (e) {
    if (n !== serial || (platform.embedded && !state)) return;
    $('offline').textContent = t.message(e.message);
    $('offline').hidden = false;
    $('live').className = 'lost';
    $('live').textContent = t('offline');
  }
}
function buildNavigation() {
  lastMenu = null;
  document.title = 'Orbit · ' + t('workbench');
  $('switch-workspace').setAttribute('aria-label', t('switchWorkspace'));
  $('switch-workspace').onclick = workspacePicker;
  $('close').setAttribute('aria-label', t('close'));
  $('nav').replaceChildren();
  $('toast').hidden = true;
  for (const key of tabs) {
    const title = t(key);
    if (['notes', 'settings'].includes(key)) $('nav').append(el('hr'));
    const b = button(el('span', '', title), () => go(key), '', key);
    b.dataset.tab = key;
    b.title = title;
    b.setAttribute('aria-label', title);
    $('nav').append(b);
  }
}
// A new browser may not yet know the preference stored by another console.
$('live').textContent = platform.preferences?.getItem('lang') ? t('connecting') : '…';
function resetConsole() {
  ++serial;
  ++generation;
  close();
  dismissHelp();
  closeMenu?.(false);
  lastMenu = state = undefined;
  tab = 'home';
  session = 'console';
  for (const values of [selected, scroll]) for (const name in values) delete values[name];
  resetConversations();
  for (const id of [
    'content',
    'heading',
    'nav',
    'target',
    'permissions',
    'detail',
    'dialogTitle',
    'toast',
    'project',
    'folder',
    'offline',
  ]) {
    $(id).replaceChildren();
    $(id).removeAttribute('title');
  }
}
let poll;
if (platform.embedded) platform.start(refresh, resetConsole);
else {
  await refresh(true);
  poll = setInterval(() => refresh(), 2400);
}
