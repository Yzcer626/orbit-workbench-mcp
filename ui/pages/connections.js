import {
  t,
  el,
  flex,
  button,
  hint,
  explain,
  row,
  pill,
  pre,
  controlGroup,
  section,
  modes,
  dateTime,
} from '../shared.js';
import { connection } from './startup.js';
function oauthSwitch(ctx) {
  const { api, refresh } = ctx;
  const enabled = ctx.data.oauthEnabled;
  const toggle = button(
    t(enabled ? 'oauthOn' : 'oauthOff'),
    async () => {
      await api('auth/oauth', { oauthEnabled: !enabled });
      const focused = document.activeElement === toggle;
      await refresh(true);
      if (focused) document.getElementById('oauth-switch')?.focus({ preventScroll: true });
    },
    'oauth-switch',
  );
  toggle.id = 'oauth-switch';
  toggle.role = 'switch';
  toggle.setAttribute('aria-label', t('oauthLogin'));
  toggle.setAttribute('aria-checked', String(enabled));
  return row(explain(t('oauthLogin'), t('oauthLoginHint')), '', toggle);
}
export function connect(ctx) {
  const { api, refresh, dialog, copy, close, confirm: confirmAction, platform } = ctx;
  const auth = async (mode) => {
    const data = await api('auth/' + mode, {});
    dialog(
      t(mode === 'pair' ? 'pairingCode' : 'localToken'),
      el('strong', '', ctx.data.root + ' · ' + modes[ctx.data.permissions.mode]),
      hint(t('pair.service')),
      hint(t('pair.write')),
      hint(t(mode === 'pair' ? 'pairHint' : 'tokenHint')),
      el('small', 'warn', t('keepPrivate') + dateTime(data.expiresAt * 1000)),
      pre(data.value),
      copy(data.value),
    );
    await refresh();
  };
  const sharing = ctx.data.panel || ctx.data.panelRemembered;
  const toggleSummary = async () => {
    await api('panel', { session: sharing ? null : ctx.session });
    await refresh(true);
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
      { subject: ctx.data.root, danger: true },
    );
  const oauthTitle = t('geminiWeb') + ' · OAuth';
  const pair = button(t('pair'), () => auth('pair'), 'outline');
  pair.disabled = !ctx.data.oauthEnabled;
  return el(
    'div',
    'stack control-page',
    connection(ctx),
    controlGroup(
      'clients',
      t('connectionMethods'),
      null,
      !ctx.data.stdio &&
        !ctx.data.remote &&
        row(
          explain(t('localMcp'), t('loopbackToken')),
          '',
          button(t('createToken'), () => auth('local'), 'outline'),
        ),
      !ctx.data.stdio && oauthSwitch(ctx),
      !ctx.data.stdio &&
        (ctx.data.remote && ctx.data.funnel?.active === false
          ? row(oauthTitle, '', pill(t('startup.funnelOffline'), 'waiting'))
          : ctx.data.remote
            ? row(explain(oauthTitle, t('pairHint')), el('span', 'warn', t('proxyWarning')), pair)
            : section(
                'oauth-details',
                oauthTitle,
                [el('small', 'warn', t('startup.loopback')), flex(pair)],
                pill(t('needsHttps')),
              )),
      !platform.embedded &&
        !ctx.data.stdio &&
        row(
          explain('Orbit · Antigravity', t('panelPrivacy')),
          ctx.data.panel
            ? hint(t('readOnlyPanel') + ' · ' + t.session(ctx.data.panel))
            : ctx.data.panelRemembered && hint(t('panelRemembered')),
          button(t(sharing ? 'panelDisable' : 'panelEnable'), toggleSummary, 'outline'),
        ),
    ),
    controlGroup(
      'settings',
      t('connectionManagement'),
      !ctx.data.stdio && button(t('revokeAll'), revoke, 'danger outline'),
      section('connection-details', t('connectionDetails'), [
        row(t('workspace'), ctx.data.root),
        row(t('field.projectId'), ctx.data.projectId),
        ctx.data.filename && row(t('configFile'), ctx.data.filename),
        el('h3', '', t('sessionList')),
        ...ctx.data.sessions.map((s) =>
          row(
            t.sessionLabel(s),
            ['console', 'stdio'].includes(s.id) ? '' : s.id,
            pill(modes[ctx.data.permissions.mode]),
          ),
        ),
      ]),
    ),
  );
}
