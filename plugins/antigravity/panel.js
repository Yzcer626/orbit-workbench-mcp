// The host can request a refresh, but cannot supply an approval, bind a
// project or inject a console response through tool-result notifications.
const gate = document.getElementById('gate');
const shell = /** @type {HTMLElement} */ (document.querySelector('.console'));
let nextId = 0,
  hostLocale = t.locale,
  lastIssue;
let panelLink, transmit, refreshConsole, clearConsole, syncing, initialized;
let follow = true,
  queued = false,
  seenLaunch;
const pendingCalls = new Map();
const post = (method, params, id) => parent.postMessage({ jsonrpc: '2.0', method, params, id }, '*');
function call(name, args, timeout = 7000) {
  const id = ++nextId;
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      pendingCalls.delete(id);
      reject(Error(t('offline')));
    }, timeout);
    pendingCalls.set(id, (response) => {
      clearTimeout(timer);
      const data = response.result?.structuredContent;
      if (!data || data.unavailable) reject(Error(t('offline')));
      else resolve(data);
    });
    post('tools/call', { name, arguments: args }, id);
  });
}
async function connectView() {
  const local = await channel();
  const view = local.publicKey;
  const { peer } = await call('orbit_panel_channel', { view });
  const cipher = await local.connect(peer);
  let count = 0;
  return async (message) => {
    const seq = ++count;
    const box = await cipher.seal(`request:${seq}`, message);
    const reply = await call(
      'orbit_panel_channel',
      { view, seq, box },
      message.path === 'state' ? 7000 : 60000,
    );
    return cipher.open(`response:${seq}`, reply.box);
  };
}
function disconnect(issue = 'panelOffline') {
  if (panelLink) {
    panelLink = undefined;
    clearConsole();
  }
  shell.hidden = true;
  gate.hidden = false;
  if (lastIssue === issue) return;
  lastIssue = issue;
  const brand = el('div', 'gate-brand');
  brand.setAttribute('role', 'img');
  brand.setAttribute('aria-label', 'Orbit');
  const mark = shell.querySelector('.brand img')?.cloneNode(true);
  const word = shell.querySelector('.brand svg')?.cloneNode(true);
  if (mark instanceof HTMLImageElement) {
    mark.removeAttribute('width');
    mark.removeAttribute('height');
    brand.append(mark);
  }
  if (word) brand.append(word);
  if (!brand.childElementCount) brand.append(el('strong', '', 'Orbit'));
  const connecting = issue === 'connecting';
  gate.replaceChildren(
    el(
      'section',
      'gate-hero',
      brand,
      el('p', connecting ? 'gate-message hint' : 'gate-message', t(issue)),
      el(
        'div',
        'gate-actions',
        button(t('refresh'), reopen, connecting ? 'outline' : 'primary', 'refresh'),
      ),
    ),
  );
}
const platform = {
  embedded: true,
  disconnect,
  async pickFolder(active) {
    let pending;
    while (active()) {
      const choice = await this.api('workspaces', { pick: true, pending }, t.locale);
      if (choice.cancelled || !active()) return;
      if (!choice.pending) return choice;
      pending = choice.pending;
    }
  },
  async switchWorkspace(input) {
    await this.api('workspaces', input, t.locale);
    disconnect('connecting');
    await sync();
  },
  start(refresh, reset) {
    refreshConsole = refresh;
    clearConsole = reset;
    post(
      'ui/initialize',
      {
        protocolVersion: '2026-01-26',
        appInfo: { name: 'Orbit', version: '2.5.0' },
        appCapabilities: {},
      },
      ++nextId,
    );
  },
  async api(path, data, locale, _projectId) {
    const current = panelLink;
    if (!current) throw Error(t('panelOffline'));
    let reply;
    try {
      reply = await transmit({ ...current, path, data, locale });
    } catch {
      if (panelLink === current) {
        transmit = undefined;
        disconnect();
      }
      throw Error(t('offline'));
    }
    if (panelLink !== current) throw Error(t('panelOffline'));
    if (reply.locked) {
      disconnect('connecting');
      throw Error(t('error.rootChanged'));
    }
    if (reply.error) throw Error(reply.error);
    return reply.data;
  },
};
function reopen() {
  if (document.hidden || modal.open) return;
  follow = true;
  sync();
}
async function sync() {
  if (!initialized || document.hidden) return;
  if (syncing) {
    if (follow || !panelLink) queued = true;
    return;
  }
  syncing = true;
  try {
    if (!crypto.subtle) return disconnect('panelUnsupported');
    let opened;
    if (!panelLink || follow) {
      const check = follow;
      follow = false;
      transmit ??= await connectView();
      opened = await transmit({ app: orbitAppInstance, follow: check });
      const { link, locale, issue } = opened;
      if (!link?.binding) {
        setLocale(locale || hostLocale);
        follow = check && issue === 'panelOffline';
        return disconnect(issue);
      }
      if (link.binding !== panelLink?.binding) {
        if (panelLink) disconnect('connecting');
        panelLink = link;
        setLocale(locale || hostLocale);
      }
    }
    await refreshConsole();
    if (!panelLink || !ctx.data) return;
    const launch = ctx.data.panelLaunch;
    if (launch) {
      if (opened || !seenLaunch) seenLaunch = launch;
      else if (seenLaunch !== launch && !modal.open) {
        seenLaunch = launch;
        follow = true;
        queued = true;
      }
    }
    gate.hidden = true;
    lastIssue = undefined;
    shell.hidden = false;
    if (opened?.choice) {
      follow = false;
      await workspacePicker(ctx, opened.choice);
    } else if (opened?.error) toast(t('panelStay', { reason: t.message(opened.error) }));
    else if (opened?.issue) toast(t(opened.issue));
    else if (opened?.switched)
      toast(t('panelSwitched', { root: ctx.data.root, count: ctx.data.connection.authorized }));
  } catch {
    transmit = undefined;
    disconnect();
  } finally {
    syncing = false;
    if (queued) {
      queued = false;
      void sync();
    }
  }
}
function theme(context) {
  if (context?.theme) document.documentElement.dataset.theme = context.theme;
  if (context?.locale) {
    hostLocale = context.locale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
    if (!panelLink) {
      setLocale(hostLocale);
      lastIssue = undefined;
    }
  }
  for (const [key, value] of Object.entries(context?.styles?.variables || {}))
    if (key.startsWith('--') && typeof value === 'string')
      document.documentElement.style.setProperty(key, value);
}
window.addEventListener('message', (event) => {
  if (event.source !== window.parent || event.data?.jsonrpc !== '2.0') return;
  const { id, result, method, params } = event.data;
  if (!initialized && id === 1 && result) {
    initialized = true;
    theme(result.hostContext);
    post('ui/notifications/initialized', {});
    sync();
    let last = Date.now();
    setInterval(() => {
      if (Date.now() - last < (panelLink ? 1200 : 750)) return;
      last = Date.now();
      sync();
    }, 400);
    document.addEventListener('visibilitychange', reopen);
    window.addEventListener('focus', reopen);
  }
  if (!method && pendingCalls.has(id)) {
    pendingCalls.get(id)(event.data);
    pendingCalls.delete(id);
  }
  if (method === 'ui/notifications/host-context-changed') theme(params);
  if (method === 'ui/notifications/tool-result') sync();
});
