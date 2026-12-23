import { startupSettings } from './startup.js';
import {
  t,
  el,
  button,
  flex,
  help,
  hint,
  row,
  pill,
  pre,
  select,
  section,
  controlGroup,
  modes,
  field,
  explain,
} from './shared.js';

export function choose(ctx, mode) {
  const expectedMode = ctx.permissions.mode;
  const apply = async () => {
    await ctx.api('permissions', { scope: 'global', mode, expectedMode });
    ctx.close();
    await ctx.refresh(true);
  };
  if (mode === ctx.permissions.mode) return;
  if (mode === 'review') return apply();
  const sandbox = mode === 'sandbox';
  const title = t(sandbox ? 'enableSandbox' : 'enableTurbo');
  ctx.confirm(title, t(sandbox ? 'sandboxWarning' : 'turboWarning'), apply, {
    danger: !sandbox,
    action: title,
  });
}

export function settings(ctx) {
  const p = ctx.permissions;
  const preset = select(Object.entries(modes), p.mode);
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
  const theme = select(
    [
      ['system', t('system')],
      ['light', t('light')],
      ['dark', t('dark')],
    ],
    document.documentElement.dataset.theme,
    (value) => {
      ctx.platform.preferences?.setItem('theme', value);
      document.documentElement.dataset.theme = value;
    },
  );
  return el(
    'div',
    'stack control-page',
    controlGroup(
      'display',
      t('display'),
      el('div', 'display-controls', field(t('language'), language), field(t('theme'), theme)),
    ),
    ctx.data.startup && startupSettings(ctx),
    controlGroup(
      'shield',
      t('commandPolicy'),
      null,
      section(
        'permission-settings',
        explain(t('permissions'), t('modeHint')),
        [
          row(
            t('preset.global'),
            t('globalHint'),
            flex(
              preset,
              button(
                t('apply'),
                () => {
                  const requested = preset.value;
                  preset.value = p.mode;
                  return choose(ctx, requested);
                },
                'outline',
              ),
            ),
          ),
          p.reason && el('small', 'warn', t.message(p.reason)),
        ],
        pill(modes[p.mode]),
      ),
    ),
    controlGroup(
      'activity',
      t('maintenance'),
      flex(
        hint('Orbit 2.1'),
        button(
          t('doctor'),
          async () => {
            ctx.dialog(t('doctor'), hint(t('checking')));
            const result = await ctx.api('diagnostics');
            if (document.querySelector('dialog').open) ctx.dialog(t('doctor'), pre(t.details(result)));
          },
          'outline',
        ),
        help(t('doctor'), t('doctorHint')),
        ctx.data.startup && button(t('startup.stop'), ctx.stopOrbit, 'outline danger'),
      ),
    ),
  );
}
