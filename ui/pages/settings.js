import { startupSettings } from './startup.js';
import {
  t,
  modal,
  el,
  button,
  flex,
  help,
  hint,
  row,
  pill,
  pre,
  select,
  icon,
  controlGroup,
  modes,
  explain,
} from '../shared.js';

export function choose(ctx, mode) {
  const expectedMode = ctx.permissions.mode;
  const apply = async () => {
    await ctx.api('permissions', { scope: 'global', mode, expectedMode });
    ctx.close();
    await ctx.refresh(true);
  };
  if (mode === ctx.permissions.mode) return;
  if (mode === 'review') return apply();
  const [titleKey, bodyKey, danger] = {
    sandbox: ['enableSandbox', 'sandboxWarning', false],
    workspace: ['enableWorkspace', 'workspaceWarning', false],
    turbo: ['enableTurbo', 'turboWarning', true],
  }[mode];
  const title = t(titleKey);
  ctx.confirm(title, t(bodyKey), apply, {
    danger,
    action: title,
  });
}

export function settings(ctx) {
  const p = ctx.permissions;
  const preset = select(Object.entries(modes), p.mode, (requested) => {
    preset.value = p.mode;
    return choose(ctx, requested);
  });
  preset.setAttribute('aria-label', t('preset.global'));
  const language = select(
    [
      ['zh-CN', t('language.zh-CN')],
      ['en', t('language.en')],
    ],
    document.documentElement.lang,
    async (locale) => {
      language.disabled = true;
      try {
        await ctx.api('preferences', { locale });
        await ctx.refresh(true);
      } finally {
        language.disabled = false;
        language.value = t.locale;
      }
    },
  );
  language.setAttribute('aria-label', t('language'));
  const themes = el('div', 'theme-switch');
  themes.role = 'radiogroup';
  themes.setAttribute('aria-label', t('theme'));
  for (const value of ['system', 'light', 'dark']) {
    const input = el('input');
    input.type = 'radio';
    input.name = 'theme';
    input.value = value;
    input.checked = document.documentElement.dataset.theme === value;
    input.onchange = () => {
      document.documentElement.dataset.theme = value;
      ctx.platform.preferences?.setItem('theme', value);
    };
    themes.append(el('label', '', input, el('span', '', t(value))));
  }
  const savedTimeout = Number(ctx.platform.preferences?.getItem('apiTimeoutSec'));
  const currentTimeout =
    Number.isFinite(savedTimeout) && savedTimeout >= 15 && savedTimeout <= 300
      ? String(Math.round(savedTimeout))
      : '60';
  const timeoutSelect = select(
    [
      ['15', '15 s'],
      ['30', '30 s'],
      ['60', '60 s'],
      ['120', '120 s'],
      ['180', '180 s'],
      ['300', '300 s'],
    ],
    currentTimeout,
    (value) => {
      ctx.platform.preferences?.setItem('apiTimeoutSec', value);
    },
  );
  timeoutSelect.setAttribute('aria-label', t('apiTimeout'));
  const prefToggle = (key, labelKey, hintKey) => {
    const input = /** @type {HTMLInputElement} */ (el('input'));
    input.type = 'checkbox';
    input.checked = !!ctx.data.preferences?.[key];
    input.onchange = async () => {
      input.disabled = true;
      try {
        await ctx.api('preferences', { [key]: input.checked });
        await ctx.refresh(true);
      } catch (e) {
        input.checked = !input.checked;
        ctx.error(e);
      } finally {
        input.disabled = false;
      }
    };
    return row(explain(t(labelKey), t(hintKey)), '', input);
  };
  return el(
    'div',
    'stack control-page',
    controlGroup(
      'display',
      t('display'),
      null,
      row(t('language'), '', language),
      row(t('theme'), '', themes),
    ),
    controlGroup(
      'memory',
      t('memorySettings'),
      null,
      prefToggle('memoryInject', 'memoryInject', 'memoryInjectHint'),
      prefToggle('memoryAutoWrite', 'memoryAutoWrite', 'memoryAutoWriteHint'),
      prefToggle(
        'compressSavedConversations',
        'compressSavedConversations',
        'compressSavedConversationsHint',
      ),
    ),
    ctx.data.startup && startupSettings(ctx),
    controlGroup(
      'shield',
      t('commandPolicy'),
      null,
      row(
        explain(t('permissions'), `${t('globalHint')} ${t('modeHint')}`),
        '',
        el('div', 'permission-picker', pill(modes[p.mode]), icon('chevron'), preset),
      ),
      p.reason && el('small', 'warn', t.message(p.reason)),
    ),
    controlGroup(
      'activity',
      t('maintenance'),
      flex(
        hint('Orbit 2.1'),
        button(
          t('doctor'),
          async () => {
            const waiting = hint(t('checking'));
            ctx.dialog(t('doctor'), waiting);
            try {
              const result = await ctx.api('diagnostics');
              if (modal.open && waiting.isConnected) ctx.dialog(t('doctor'), pre(t.details(result)));
            } catch (e) {
              if (modal.open && waiting.isConnected) ctx.error(e);
            }
          },
          'outline',
        ),
        help(t('doctor'), t('doctorHint')),
        ctx.data.startup && button(t('startup.stop'), ctx.stopOrbit, 'outline danger'),
      ),
      !ctx.platform.embedded && row(explain(t('apiTimeout'), t('apiTimeoutHint')), '', timeoutSelect),
    ),
  );
}
