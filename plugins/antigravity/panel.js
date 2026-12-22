// Bundled after ui/shared.js by the local resource server. Only a read tool is exposed.
const main = document.querySelector('main'),
  root = document.getElementById('permissions');
let nextId = 0,
  hostLocale = t.locale,
  lastData,
  previous,
  closeMenu;
const post = (method, params, id) => parent.postMessage({ jsonrpc: '2.0', method, params, id }, '*');
const sync = () => post('tools/call', { name: 'orbit_panel_status', arguments: {} }, ++nextId);
function paint(data) {
  if (!data) return;
  lastData = data;
  const locale = data.locale || hostLocale;
  const signature = JSON.stringify([locale, data]);
  if (signature === previous) return;
  previous = signature;
  setLocale(locale);
  closeMenu?.(false);
  root.replaceChildren();
  if (data.offline) {
    main.replaceChildren(hint('Orbit · ' + t('panelOffline')));
    return;
  }
  const prompt = hint(t('panelHint'));
  const pending = data.reviews.filter((r) => r.status === 'pending').length;
  const show = (key) =>
    (prompt.textContent = `${modes[key || data.permissions.defaultMode] || t('settings')} · ${t('panelConfirm')}`);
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
      hint(
        `${data.projectId} · ${data.remote ? 'OAuth' : t('local')} · ${data.readOnly ? t('readOnly') : modes[data.permissions.mode]}`,
      ),
      prompt,
      group(t('chat'), [hint(data.selected?.id || '—'), hint(t('panelHistory'))], true),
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
  closeMenu = permissionMenu(root, data.permissions, show, () => show('settings'));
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
  if (id === 1 && result) {
    theme(result.hostContext);
    post('ui/notifications/initialized', {});
    sync();
    setInterval(sync, 4000);
  }
  if (method === 'ui/notifications/host-context-changed') theme(params);
  if (method === 'ui/notifications/tool-result') paint(params.structuredContent);
  if (result?.structuredContent) paint(result.structuredContent);
});
post(
  'ui/initialize',
  { protocolVersion: '2026-01-26', appInfo: { name: 'Orbit', version: '2.1.0' }, appCapabilities: {} },
  ++nextId,
);
