import { t, el, button, row, pill, stack, hint, field, flex } from './shared.js';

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
    'link',
  );
  start.disabled = status === 'opening';
  const failed = !['idle', 'opening', 'app', 'opened', 'reused', 'busy'].includes(status);
  return row(
    'Antigravity App',
    t.value('launch', status),
    failed && options.openGemini && ctx.copy('https://gemini.google.com/app', t('startup.copy')),
    start,
  );
}
export function connection(ctx) {
  const { state, authorized, lastRequest, expiresAt, reconnect } = ctx.data.connection;
  const date = (ms) => new Date(ms).toLocaleString(t.locale);
  return stack(
    row(
      t('startup.reconnect'),
      t(reconnect ? 'startup.remembered' : 'startup.temporary'),
      pill(
        t.value('connection', state),
        state === 'received' ? 'done' : authorized ? 'running' : 'waiting',
      ),
      button(t('settings'), () => ctx.go('settings'), 'outline', 'settings'),
    ),
    authorized > 0 &&
      hint(
        [
          t('startup.valid', { count: authorized, date: date(expiresAt * 1000) }),
          lastRequest ? t('startup.last', { date: date(lastRequest) }) : t('startup.wait'),
        ].join(' · '),
      ),
    !ctx.data.remote && el('small', 'warn', t('startup.loopback')),
    launcher(ctx),
    hint(t('startup.login')),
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
    return row(title, t('startup.' + key + 'Hint'), input);
  };
  const project = el('input');
  project.value = options.projectName;
  project.maxLength = 100;
  project.placeholder = t('startup.optional');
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
    ctx.dialog(
      t('startup.reconnect'),
      hint(t('startup.reset')),
      flex(button(t('confirm'), apply, 'primary'), button(t('cancel'), ctx.close)),
    );
  };
  return stack(
    el('h2', '', t('startup.title')),
    row(
      'Orbit-Gemini.cmd',
      t(pinned ? 'startup.pinned' : 'startup.pinHint'),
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
    toggle('autoOpen'),
    toggle('openGemini'),
    toggle('reuseTab'),
    field(t('startup.project'), project),
    hint(t('startup.projectHint')),
    !installed && el('small', 'warn', t('launch.missing')),
    flex(
      button(t('startup.save'), save, 'primary'),
      button(t('connect'), () => ctx.go('connect'), 'outline', 'connect'),
    ),
  );
}
