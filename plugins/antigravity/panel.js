// The host can request a refresh, but cannot supply an approval, bind a
// project or inject a console response through tool-result notifications.
const gate = document.getElementById('gate');
const shell = document.querySelector('.console');
const main = el('div'),
  root = el('div');
gate.replaceChildren(main, root);
let nextId = 0,
  hostLocale = t.locale,
  lastData,
  previous,
  closeSummaryMenu;
let grant, transmit, refreshConsole, clearConsole, syncing, initialized;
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
      message.path && message.path !== 'state' ? 60000 : 7000,
    );
    return cipher.open(`response:${seq}`, reply.box);
  };
}
function disconnect() {
  if (grant) {
    grant = undefined;
    clearConsole();
  }
  shell.hidden = true;
  gate.hidden = false;
  previous = undefined;
  paint({ offline: true });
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
    disconnect();
    await sync();
  },
  start(refresh, reset) {
    refreshConsole = refresh;
    clearConsole = reset;
    post(
      'ui/initialize',
      {
        protocolVersion: '2026-01-26',
        appInfo: { name: 'Orbit', version: '2.4.0' },
        appCapabilities: {},
      },
      ++nextId,
    );
  },
  async api(path, data, locale) {
    const current = grant;
    if (!current) throw Error(t('panelOffline'));
    let reply;
    try {
      reply = await transmit({ ...current, path, data, locale });
    } catch {
      if (grant === current) disconnect();
      throw Error(t('offline'));
    }
    if (grant !== current) throw Error(t('panelOffline'));
    if (reply.locked) {
      disconnect();
      throw Error(t('panelOffline'));
    }
    if (reply.error) throw Error(reply.error);
    return reply.data;
  },
};
async function sync() {
  if (!initialized || syncing || document.hidden) return;
  syncing = true;
  try {
    if (!crypto.subtle) {
      const status = await call('orbit_panel_status', {});
      paint({ ...status, unsupported: true });
      return;
    }
    if (!grant) {
      transmit ??= await connectView();
      const { link, summary, locale } = await transmit({});
      if (!link?.binding) {
        paint({ offline: !summary, ...summary, locale, code: link?.code });
        return;
      }
      grant = { projectId: link.projectId, binding: link.binding };
      closeSummaryMenu?.(false);
      main.replaceChildren();
      root.replaceChildren();
      setLocale(locale || hostLocale);
      lastData = undefined;
    }
    await refreshConsole();
    if (grant) {
      gate.hidden = true;
      shell.hidden = false;
    }
  } catch {
    transmit = undefined;
    disconnect();
  } finally {
    syncing = false;
  }
}
function paint(data) {
  if (!data || grant) return;
  lastData = data;
  const locale = data.locale || hostLocale;
  const signature = JSON.stringify([locale, data]);
  if (signature === previous) return;
  previous = signature;
  setLocale(locale);
  closeSummaryMenu?.(false);
  root.replaceChildren();
  const pairing =
    data.code &&
    stack(el('strong', '', t('panelDisplay')), el('h1', 'pair-code', data.code), hint(t('panelRisk')));
  if (data.offline) {
    main.replaceChildren(
      stack(
        flex(el('h2', '', 'Orbit · Antigravity'), tool('refresh', t('refresh'), sync)),
        pairing || hint(t(data.unsupported ? 'panelUnsupported' : 'panelOffline')),
      ),
    );
    return;
  }
  const prompt = hint(t(data.unsupported ? 'panelUnsupported' : 'panelHint'));
  const pending = data.reviews.filter((r) => r.status === 'pending').length;
  const show = (key) => (prompt.textContent = `${modes[key]} · ${t('panelConfirm')}`);
  const rows = (title, items) =>
    group(
      title,
      items.length
        ? items.map((item) =>
            row(
              item.name || t.value('kind', item.kind) || item.id?.slice(0, 8),
              [
                item.id?.slice(0, 8),
                item.at && new Date(item.at).toLocaleString(t.locale),
                t.value('status', item.verification),
                item.code,
              ]
                .filter((x) => x != null)
                .join(' · '),
              item.status && pill(t.value('status', item.status), item.status),
            ),
          )
        : empty('—'),
      true,
    );
  main.replaceChildren(
    stack(
      flex(el('h2', '', `Orbit / ${data.project}`), tool('refresh', t('refresh'), sync)),
      hint(`${data.projectId} · ${data.remote ? 'OAuth' : t('local')} · ${modes[data.permissions.mode]}`),
      pairing || prompt,
      group(
        t('chat'),
        [
          hint(`${t('panelActivity')} · ${data.native || '—'}`),
          hint(`${t('panelBinding')} · ${data.selected?.id || '—'}`),
          hint(t('panelHistory')),
        ],
        true,
      ),
      rows(`${t('reviews')} · ${pending}`, data.reviews),
      rows(t('jobs'), data.jobs),
      rows(
        t('qa'),
        data.reviews.filter((r) => r.kind === 'browser'),
      ),
      rows(t('notes'), data.artifacts),
      rows(t('history'), data.checkpoints),
    ),
  );
  closeSummaryMenu = permissionMenu(root, data.permissions, show);
}
function theme(context) {
  if (context?.theme) document.documentElement.dataset.theme = context.theme;
  if (context?.locale) {
    hostLocale = context.locale.toLowerCase().startsWith('zh') ? 'zh-CN' : 'en';
    if (lastData) paint(lastData);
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
      if (Date.now() - last < (grant ? 2300 : 950)) return;
      last = Date.now();
      sync();
    }, 500);
    document.addEventListener('visibilitychange', sync);
  }
  if (!method && pendingCalls.has(id)) {
    pendingCalls.get(id)(event.data);
    pendingCalls.delete(id);
  }
  if (method === 'ui/notifications/host-context-changed') theme(params);
  if (method === 'ui/notifications/tool-result') sync();
});
