import {
  t,
  modal,
  setLocale,
  el,
  button,
  tool,
  flex,
  hint,
  help,
  dismissHelp,
  pill,
  empty,
  select,
  permissionMenu,
  diff,
} from './shared.js';
import { settings, choose } from './pages/settings.js';
import { dashboard } from './pages/dashboard.js';
import { reviewList } from './pages/reviews.js';
import { jobs, jobDuration } from './pages/jobs.js';
import { connect } from './pages/connections.js';
import { workspacePicker } from './pages/workspaces.js';
import { historyViews } from './pages/history.js';
import { conversations, resetConversations } from './pages/conversations.js';
import { platform } from './browser.js';
const $ = (id) => document.getElementById(id);
setLocale(platform.preferences?.getItem('lang'));
document.documentElement.dataset.theme = platform.preferences?.getItem('theme') || 'system';
// Preserve page keys so existing sessions can reopen nested views directly.
const tabs = {
  home: ['home', 'connect'],
  chat: ['chat', 'notes'],
  reviews: ['reviews', 'pending', 'edits', 'commands', 'qa'],
  jobs: ['jobs', 'running', 'completed', 'failed'],
  history: ['history', 'activity'],
  settings: ['settings'],
};
const tabLabels = {
  chat: 'conversationList',
  reviews: 'all',
  jobs: 'all',
  running: 'status.running',
  completed: 'jobCompleted',
  failed: 'status.failed',
  pending: 'status.pending',
  edits: 'reviewEdits',
  commands: 'reviewCommands',
  history: 'checkpoints',
};
const parentTab = (key) => Object.keys(tabs).find((name) => tabs[name].includes(key));
const savedTab = platform.tabs?.getItem('tab');
let tab = parentTab(savedTab) ? savedTab : 'home',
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
  master,
  error,
  runningJobs,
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
  if (modal.open) {
    $('problem')?.remove();
    const msg = el('p', 'danger', t.message(e.message));
    msg.id = 'problem';
    msg.role = 'alert';
    $('detail').prepend(msg);
    modal.scrollTop = 0;
  } else toast(t.message(e.message));
}
window.addEventListener('orbit-error', (e) => {
  if (e instanceof CustomEvent) error(e.detail);
});
window.addEventListener('unhandledrejection', (e) => error(e.reason));
window.addEventListener('resize', dismissHelp);
document.addEventListener('scroll', dismissHelp, true);
document.addEventListener('keydown', (e) => {
  if (e.key === 'Escape') dismissHelp();
});
document.addEventListener('pointerdown', (e) => {
  if (!(e.target instanceof Element) || !e.target.closest('.help')) dismissHelp();
});
function api(path, data) {
  return platform.api(path, data, t.locale, state?.projectId);
}
function dialog(title, ...nodes) {
  dismissHelp();
  $('dialogTitle').replaceChildren(title);
  $('detail').replaceChildren(...nodes.filter((n) => n !== false && n != null));
  if (!modal.open) modal.showModal();
  modal.scrollTop = 0;
}
function close() {
  modal.close();
}
function confirmAction(
  title,
  message,
  run,
  { subject = undefined, danger = false, action = t('confirm') } = {},
) {
  dialog(
    title,
    subject && el('strong', '', subject),
    typeof message === 'string' ? hint(message) : message,
    flex(button(action, run, danger ? 'outline danger' : 'primary'), button(t('cancel'), close)),
  );
}
function stopOrbit() {
  confirmAction(
    t('startup.stop'),
    el('p', '', t('startup.stopHint')),
    async () => {
      await api('stop', {});
      clearInterval(poll);
      clearTimeout(toastTimer);
      serial++;
      platform.tabs?.removeItem('orbit');
      modal.onclose = null;
      close();
      if (platform.embedded) return platform.disconnect();
      document.body.replaceChildren(empty(t('cli.stopRequested')));
    },
    { danger: true },
  );
}
$('close').onclick = close;
modal.onclose = () => $('detail').replaceChildren();
function copySelection(value) {
  // The Antigravity iframe may not have clipboard-write permission. Keep
  // this synchronous with the click and inside the active modal, if any.
  const previous = document.activeElement;
  const field = el('textarea', 'copy-buffer');
  field.readOnly = true;
  field.value = value;
  (modal.open ? modal : document.body).append(field);
  try {
    field.focus({ preventScroll: true });
    field.select();
    return document.execCommand('copy');
  } catch {
    return false;
  } finally {
    field.remove();
    if (previous instanceof HTMLElement) previous.focus({ preventScroll: true });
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
  if (parentTab(tab) === 'jobs') {
    // Opening a filter should show its list, not a previously viewed task on narrow screens.
    delete selected[tab];
    scroll[tab] = 0;
  }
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
async function master(items, describe, detail, itemAction) {
  if (!items.length) return empty(t('empty'));
  const current = items.find((x) => x.id === selected[tab]) || items[0];
  if (selected[tab] !== current.id) delete selected[tab];
  if (parentTab(tab) === 'reviews' && !matchMedia('(max-width:720px)').matches) selected[tab] = current.id;
  const list = items.map((item) => {
    const entry = button(
      describe(item),
      () => go(tab, item.id),
      'item ' + (current === item ? 'selected' : ''),
    );
    const action = itemAction?.(item);
    return action ? el('div', 'flex item-actions', entry, action) : entry;
  });
  return split(list, await detail(current));
}
function runningJobs() {
  return state.jobs.filter((j) => j.status === 'running');
}
const views = {
  home: () => dashboard(ctx),
  chat: () => conversations(ctx),
  reviews: () => reviewList(ctx, state.reviews),
  pending: () =>
    reviewList(
      ctx,
      state.reviews.filter((r) => r.status === 'pending'),
    ),
  edits: () =>
    reviewList(
      ctx,
      state.reviews.filter((r) => ['edit', 'restore'].includes(r.kind)),
    ),
  commands: () =>
    reviewList(
      ctx,
      state.reviews.filter((r) => r.kind === 'job'),
    ),
  qa: () =>
    reviewList(
      ctx,
      state.reviews.filter((r) => r.kind === 'browser'),
    ),
  jobs: () => jobs(ctx, state.jobs),
  running: () => jobs(ctx, runningJobs()),
  completed: () =>
    jobs(
      ctx,
      state.jobs.filter((j) => j.status === 'passed'),
    ),
  failed: () =>
    jobs(
      ctx,
      state.jobs.filter((j) => ['failed', 'timeout'].includes(j.status)),
    ),
  settings: () => settings(ctx),
  connect: () => connect(ctx),
  ...historyViews(ctx),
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
function subnav(parent) {
  const group = el('div', 'subnav');
  group.role = 'group';
  group.setAttribute('aria-label', t(parent));
  for (const key of tabs[parent]) {
    const b = button(t(tabLabels[key] || key), () => go(key));
    if (key === 'running') {
      const count = runningJobs().length;
      if (count) b.append(pill(count, 'running'));
    }
    b.setAttribute('aria-pressed', String(key === tab));
    group.append(b);
  }
  return group;
}
async function render(reset = false) {
  const n = ++generation;
  if (!state) return;
  dismissHelp();
  const parent = parentTab(tab);
  const title = t(tab === 'connect' ? tab : parent);
  const tip = pageHelp[tab] || pageHelp[parent];
  $('heading').replaceChildren(
    flex(
      tab === 'connect' && tool('back', t('backHome'), () => go('home')),
      el('h1', '', title),
      tip && help(title, t(tip)),
    ),
    tool('refresh', t('refresh'), () => refresh(true)),
  );
  for (const node of $('nav').children) {
    if (node.getAttribute('data-tab') === parent) node.setAttribute('aria-current', 'page');
    else node.removeAttribute('aria-current');
  }
  const top = reset ? scroll[tab] || 0 : $('content').scrollTop;
  const view = await views[tab]();
  if (n !== generation) return;
  const nested =
    parent !== 'home' && tabs[parent].length > 1 && (parent !== 'jobs' || state.jobs.length > 0);
  const focused = document.activeElement.closest('.subnav');
  $('content').replaceChildren(...(nested ? [subnav(parent), view] : [view]));
  if (focused) {
    const target = $('content').querySelector('.subnav [aria-pressed=true]');
    if (target instanceof HTMLElement) target.focus({ preventScroll: true });
  }
  $('content').scrollTop = top;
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
    ['jobs', runningJobs().length],
  ]) {
    const b = $('nav').querySelector(`[data-tab=${key}]`);
    b.querySelector('.pill')?.remove();
    if (n) b.append(pill(n, key === 'jobs' ? 'running' : 'pending'));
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
    if ((!state || (next.locale && next.locale !== t.locale)) && !modal.open) {
      setLocale(next.locale || t.locale);
      if (next.locale) platform.preferences?.setItem('lang', t.locale);
      buildNavigation();
      force = true;
    }
    if (next.permissions.mode !== state?.permissions.mode) force = true;
    const historyChanged = next.historyRevision !== state?.historyRevision;
    // Defer a new selection while a handoff or source dialog is being reviewed.
    if (historyChanged && tab === 'chat' && modal.open) next.historyRevision = state?.historyRevision;
    const changed = !state || JSON.stringify(next) !== JSON.stringify(state);
    if (!next.sessions.some((s) => s.id === session)) session = 'console';
    state = next;
    $('offline').hidden = true;
    $('live').textContent = t('connected');
    $('live').className = '';
    chrome();
    if (
      force ||
      (tab === 'chat' && historyChanged && !modal.open) ||
      (changed && !['chat', 'settings'].includes(tab))
    )
      await render();
    for (const timer of document.querySelectorAll('[data-started]'))
      timer.textContent = jobDuration(Number(timer.getAttribute('data-started')));
    const live = document.querySelector('pre[data-job]');
    if (live?.getClientRects().length && !changed && !document.getSelection()?.toString()) {
      const { log } = await api('jobs/' + live.getAttribute('data-job'));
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
  $('switch-workspace').onclick = () => workspacePicker(ctx);
  $('close').setAttribute('aria-label', t('close'));
  $('nav').replaceChildren();
  $('toast').hidden = true;
  for (const key of Object.keys(tabs)) {
    const title = t(key);
    if (['history', 'settings'].includes(key)) $('nav').append(el('hr'));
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
