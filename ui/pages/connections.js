import {
  modal,
  t,
  el,
  button,
  stack,
  flex,
  field,
  hint,
  explain,
  row,
  pill,
  pre,
  controlGroup,
  section,
  modes,
  time,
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
  const { api, refresh, dialog, copy, close, confirm: confirmAction, platform, error } = ctx;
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
  const panelEnabled =
    ctx.data.panel || ctx.data.panelRemembered || ctx.data.panelControl || ctx.data.panelPairing;
  const panel = async () => {
    const change = async () => {
      await api('panel', { session: panelEnabled ? null : ctx.session });
      close();
      await refresh(true);
    };
    if (!panelEnabled) return change();
    confirmAction(t('panelDisable'), t('panelDisconnectWarning'), change, {
      subject: ctx.data.root,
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
        modal.removeEventListener('close', cleanup);
        close();
        await refresh(true);
      },
      'primary',
    );
    dialog(
      t('panelAuthorize'),
      el('strong', '', ctx.data.root),
      hint(t('panelRisk')),
      field(t('panelEnter'), code),
      hint(t('expires') + time(until)),
      flex(accept, button(t('cancel'), close)),
    );
    modal.addEventListener('close', cleanup, { once: true });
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
      { subject: ctx.data.root, danger: true },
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
      row(
        explain('Orbit · Antigravity', t('panelPrivacy')),
        stack(
          ctx.data.panelControl && hint(t('panelLinked')),
          ctx.data.panel
            ? hint(t('readOnlyPanel') + ' · ' + t.session(ctx.data.panel))
            : ctx.data.panelRemembered && hint(t('panelRemembered')),
        ),
        !platform.embedded && button(t('panelAuthorize'), authorizePanel, 'outline'),
        !platform.embedded && !panelEnabled && button(t('panelEnable'), panel, 'outline'),
        panelEnabled && button(t('panelDisable'), panel, 'outline danger'),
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
