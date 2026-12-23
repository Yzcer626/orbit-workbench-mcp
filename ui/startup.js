import { t, el, button, row, pill, stack, flex, section, explain, controlGroup, help } from './shared.js';

export function launcher(ctx) {
  const { status, options } = ctx.data.startup;
  const start = button(
    t(options.openGemini ? 'startup.open' : 'startup.app'),
    async () => {
      start.disabled = true;
      start.textContent = t('launch.opening');
      try {
        const result = await ctx.api('launch', {});
        ctx.toast(t.value('launch', result.status));
      } finally {
        start.disabled = false;
        await ctx.refresh(true);
      }
    },
    'outline',
    'app',
  );
  start.disabled = status === 'opening';
  const failed = !['idle', 'opening', 'app', 'opened', 'reused', 'busy', 'browser', 'consoleOnly'].includes(
    status,
  );
  return row(
    explain(t('geminiWeb'), `${t('startup.login')} ${t('productWarning')}`),
    status === 'idle'
      ? ''
      : failed
        ? el('span', 'warn', t.value('launch', status))
        : t.value('launch', status),
    failed && options.openGemini && ctx.copy('https://gemini.google.com/app', t('startup.copy')),
    button(
      t('startup.browser'),
      () => window.open('https://gemini.google.com/app', '_blank', 'noopener,noreferrer'),
      'outline',
      'browser',
    ),
    start,
  );
}
export function connectionStatus({ state, authorized }) {
  return pill(
    t.value('connection', state),
    state === 'received' ? 'done' : authorized ? 'running' : 'waiting',
  );
}
export function connection(ctx) {
  if (ctx.data.stdio)
    return controlGroup('connect', 'Orbit MCP', flex(pill('stdio'), help('stdio', t('stdioHint'))));
  const { authorized, lastRequest, expiresAt, reconnect } = ctx.data.connection;
  const { funnel } = ctx.data;
  const date = (ms) => new Date(ms).toLocaleString(t.locale);
  const metric = (title, value) => el('div', '', el('dt', '', title), el('dd', '', value));
  return controlGroup(
    'connect',
    'Orbit MCP',
    flex(
      funnel &&
        pill(
          t(funnel.active ? 'startup.funnelOnline' : 'startup.funnelOffline'),
          funnel.active ? 'done' : 'waiting',
        ),
      connectionStatus(ctx.data.connection),
    ),
    funnel?.error && el('small', 'warn', t.message(funnel.error)),
    el(
      'div',
      'endpoint',
      explain(t('endpoint'), t('endpointHint')),
      el('code', '', ctx.data.endpoint),
      ctx.copy(ctx.data.endpoint),
    ),
    el(
      'dl',
      'connection-facts',
      metric(
        explain(t('startup.policy'), t('startup.reconnectHint')),
        t(reconnect ? 'startup.remembered' : 'startup.temporary'),
      ),
      metric(t('startup.valid'), authorized),
      authorized > 0 && metric(t('startup.expiry'), date(expiresAt * 1000)),
      authorized > 0 && metric(t('startup.last'), lastRequest ? date(lastRequest) : t('startup.wait')),
    ),
  );
}
export function startupSettings(ctx) {
  const { options, pinned, installed } = ctx.data.startup;
  const inputs = {};
  const toggle = (key) => {
    const input = el('input');
    input.type = 'checkbox';
    input.checked = options[key];
    inputs[key] = input;
    const title = t('startup.' + key);
    input.setAttribute('aria-label', title);
    return row(explain(title, t('startup.' + key + 'Hint')), '', input);
  };
  const project = el('input');
  project.value = options.projectName;
  project.maxLength = 100;
  project.placeholder = t('startup.optional');
  project.setAttribute('aria-label', t('startup.project'));
  const save = async () => {
    const data = { projectName: project.value.trim() };
    for (const [key, box] of Object.entries(inputs)) data[key] = box.checked;
    async function apply() {
      await ctx.api('startup', data);
      ctx.close();
      await ctx.refresh(true);
      ctx.toast(t('startup.saved'));
    }
    if (data.reconnect === options.reconnect) return apply();
    ctx.confirm(t('startup.reconnect'), t('startup.reset'), apply, {
      subject: t(data.reconnect ? 'startup.enableReconnect' : 'startup.disableReconnect'),
    });
  };
  return controlGroup(
    'launch',
    t('startup.title'),
    button(t('startup.save'), save, 'primary'),
    row(
      explain(t('startup.default'), t(pinned ? 'startup.pinned' : 'startup.pinHint')),
      '',
      button(
        t(pinned ? 'startup.unpin' : 'startup.pin'),
        async () => {
          await ctx.api('startup/default', { enabled: !pinned });
          await ctx.refresh(true);
        },
        'outline',
      ),
    ),
    toggle('reconnect'),
    toggle('openGemini'),
    section('app-settings', 'Antigravity App', [
      !installed && el('small', 'warn', t('launch.missing')),
      toggle('reuseTab'),
      stack(explain(t('startup.project'), t('startup.projectHint')), project),
    ]),
  );
}
