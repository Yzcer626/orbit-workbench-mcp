import {
  t,
  el,
  icon,
  button,
  row,
  pill,
  stack,
  flex,
  select,
  section,
  explain,
  controlGroup,
  help,
} from '../shared.js';

export function launcher(ctx) {
  const { status, options } = ctx.data.startup;
  const start = button(
    t(options.openGemini ? 'startup.open' : 'startup.app'),
    async () => {
      start.disabled = true;
      start.replaceChildren(icon('app'), t('launch.opening'));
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
    !ctx.platform.embedded &&
      button(
        t('startup.browser'),
        () => window.open('https://gemini.google.com/app', '_blank', 'noopener,noreferrer'),
        'outline',
        'browser',
      ),
    start,
  );
}
export function connectionStatus({ connection: { state, authorized }, funnel }) {
  if (funnel?.active === false) return pill(t('startup.funnelOffline'), 'waiting');
  return pill(
    t.value('connection', state),
    state === 'received' ? 'done' : authorized ? 'running' : 'waiting',
  );
}
export function connection(ctx) {
  if (ctx.data.stdio)
    return controlGroup('connect', 'Orbit MCP', flex(pill('stdio'), help('stdio', t('stdioHint'))));
  const { authorized, lastRequest, expiresAt, reconnect } = ctx.data.connection;
  const { funnel, remote, root, endpoint } = ctx.data;
  const project = el('small', '', root.split(/[\\/]/).at(-1));
  project.title = root;
  const date = (ms) => new Date(ms).toLocaleString(t.locale);
  const metric = (title, value) => el('div', '', el('dt', '', title), el('dd', '', value));
  return controlGroup(
    'connect',
    'Orbit MCP',
    flex(project, funnel?.active && pill(t('startup.funnelOnline'), 'done'), connectionStatus(ctx.data)),
    funnel?.error && el('small', 'warn', t.message(funnel.error)),
    endpoint &&
      !(remote && funnel?.active === false) &&
      el(
        'div',
        'endpoint',
        explain(t(remote ? 'endpoint' : 'localEndpoint'), t(remote ? 'endpointHint' : 'localEndpointHint')),
        el('code', '', endpoint),
        ctx.copy(endpoint),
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
  const { options, pinned, installed, browserProfiles = [] } = ctx.data.startup;
  async function save(input, key, value) {
    const prop = input.type === 'checkbox' ? 'checked' : 'value';
    input.disabled = true;
    try {
      const saved = await ctx.api('startup', { [key]: value });
      input[prop] = saved.options[key];
      if (key === 'reconnect') ctx.toast(t('startup.saved'));
      await ctx.refresh();
    } catch (err) {
      input[prop] = ctx.data?.startup?.options[key] ?? options[key];
      ctx.toast(t.message(err.message));
    } finally {
      input.disabled = false;
    }
  }
  const toggle = (key) => {
    const input = el('input');
    input.type = 'checkbox';
    input.checked = options[key];
    const title = t('startup.' + key);
    input.setAttribute('aria-label', title);
    input.onchange = () => {
      const value = input.checked;
      if (key !== 'reconnect') return save(input, key, value);
      input.checked = !value;
      ctx.confirm(
        title,
        t('startup.reset'),
        () => {
          ctx.close();
          return save(input, key, value);
        },
        { subject: t(value ? 'startup.enableReconnect' : 'startup.disableReconnect') },
      );
    };
    return row(explain(title, t('startup.' + key + 'Hint')), '', input);
  };
  const profileChoices = [
    ['', t('startup.browserProfileDefault')],
    ...browserProfiles.map((profile) => [profile.id, profile.label]),
  ];
  if (options.browserProfile && !browserProfiles.some((p) => p.id === options.browserProfile)) {
    profileChoices.push([options.browserProfile, options.browserProfile]);
  }
  const browserProfile = select(profileChoices, options.browserProfile || '', (value) =>
    save(browserProfile, 'browserProfile', value),
  );
  browserProfile.setAttribute('aria-label', t('startup.browserProfile'));
  const project = el('input');
  project.value = options.projectName;
  project.maxLength = 100;
  project.placeholder = t('startup.optional');
  project.setAttribute('aria-label', t('startup.project'));
  project.onchange = () => save(project, 'projectName', project.value.trim());
  project.onkeydown = (e) => {
    if (e.key === 'Enter' && !e.isComposing) project.blur();
  };
  return controlGroup(
    'launch',
    t('startup.title'),
    null,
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
    row(explain(t('startup.browserProfile'), t('startup.browserProfileHint')), '', browserProfile),
    section('app-settings', 'Antigravity App', [
      !installed && el('small', 'warn', t('launch.missing')),
      toggle('reuseTab'),
      stack(explain(t('startup.project'), t('startup.projectHint')), project),
    ]),
  );
}
