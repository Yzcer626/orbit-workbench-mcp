import { startupSettings } from './startup.js';
import {
  t,
  el,
  button,
  stack,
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
  empty,
} from './shared.js';

function commands(data, selectable = false) {
  const boxes = [];
  const rows = data.commands.map((c) => {
    const box = el('input');
    box.type = 'checkbox';
    box.value = c.name;
    box.checked = c.trusted;
    box.disabled = !!c.error;
    boxes.push(box);
    return stack(
      flex(selectable && box, el('strong', '', c.name), pill(c.trusted ? t('trusted') : t('untrusted'))),
      c.error
        ? hint(t.message(c.error))
        : pre(
            `${c.executable}\n${JSON.stringify(c.args)}\n${c.inputs.join(' · ')} · ${t('seconds', { count: c.timeoutSec })}`,
          ),
    );
  });
  return {
    view: rows.length ? stack(...rows) : empty(t('noPresets')),
    values: () => boxes.filter((b) => b.checked).map((b) => b.value),
  };
}
export async function choose(ctx, scope, mode) {
  const { session, permissions: p } = ctx;
  const value = mode ?? (scope === 'project' ? p.global : p.defaultMode);
  async function apply(extra = {}) {
    await ctx.api('permissions', { session, scope, mode, ...extra });
    ctx.close();
    await ctx.refresh(true);
  }
  if (value !== 'turbo' || ctx.data.readOnly) return apply();
  const data = await ctx.api('permissions'),
    list = commands(data, true);
  const confirm = button(
    t('trustApply'),
    () => apply({ confirm: data.digest, commands: list.values() }),
    'primary',
  );
  ctx.dialog(
    modes.turbo + ' · ' + t.value('scope', scope),
    pre(ctx.data.root),
    hint(`${t.session(session)} · ${ctx.data.projectId}`),
    el('small', 'warn', t('trustWarning')),
    scope !== 'trust' && hint(t('keepTrustHint')),
    list.view,
    flex(
      confirm,
      scope !== 'trust' && button(t('keepTrust'), () => apply(), 'outline'),
      button(t('cancel'), ctx.close),
    ),
  );
}
function preset(ctx, scope, value) {
  const p = ctx.permissions;
  const choices = Object.entries(modes).filter(([key]) => key !== 'auto' || p.sandbox || value === 'auto');
  if (scope === 'project') choices.unshift(['', t('inherit')]);
  const control = select(choices, value || '');
  control.setAttribute('aria-label', t.value('preset', scope));
  for (const opt of control.options) if (opt.value === 'auto' && !p.sandbox) opt.disabled = true;
  return flex(
    control,
    button(t('apply'), () => choose(ctx, scope, control.value || null), 'outline'),
  );
}
export async function settings(ctx) {
  const data = await ctx.api('permissions'),
    p = ctx.permissions;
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
      localStorage.setItem('theme', value);
      document.documentElement.dataset.theme = value;
    },
  );
  const save = async (rules) => {
    await ctx.api('permissions', { session: ctx.session, scope: 'rules', rules });
    await ctx.refresh(true);
  };
  const rules = ['deny', 'ask', 'allow'].map((effect) => {
    const title = t.value('effect', effect);
    const name = select(
      ctx.data.recipes.map((r) => [r.name, r.name]),
      ctx.data.recipes[0]?.name,
    );
    name.setAttribute('aria-label', title);
    const add = button(
      t('add'),
      () => {
        if (data.rules.some((r) => r.name === name.value && r.effect === effect)) return;
        return save([...data.rules, { effect, name: name.value }]);
      },
      'outline',
    );
    add.disabled = !ctx.data.recipes.length;
    const items = data.rules
      .filter((r) => r.effect === effect)
      .map((r) =>
        row(
          r.name,
          JSON.stringify(
            data.commands.find((c) => c.name === r.name)?.args ||
              ctx.data.recipes.find((c) => c.name === r.name)?.steps,
          ),
          button(t('remove'), () => save(data.rules.filter((x) => x !== r)), 'danger'),
        ),
      );
    return stack(row(title, '', flex(name, add)), ...items);
  });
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
            t('scope.session'),
            `${t.session(ctx.session)} · ${t.message(p.reason) || t.value('scope', p.effectiveSource)}`,
            p.override && button(t('reset'), () => choose(ctx, 'session', null), 'outline'),
          ),
          row(explain(t('preset.global'), t('globalHint')), '', preset(ctx, 'global', p.global)),
          row(t('preset.project'), ctx.data.root, preset(ctx, 'project', p.project)),
          row(
            explain(t('sandbox'), t(p.sandbox ? 'verifiedIsolation' : 'sandboxRequired')),
            '',
            pill(t(p.sandbox ? 'verified' : 'unavailable')),
          ),
        ],
        pill(modes[p.mode]),
      ),
      section('command-trust', explain(t('projectTrust'), t('trustHint')), [
        commands(data).view,
        flex(
          !ctx.data.readOnly &&
            data.commands.length > 0 &&
            button(t('reviewTrust'), () => choose(ctx, 'trust', 'turbo'), 'outline'),
          button(
            t('revokeTrust'),
            async () => {
              await ctx.api('permissions', { scope: 'untrust', session: ctx.session });
              await ctx.refresh(true);
            },
            'danger',
          ),
        ),
      ]),
      section(
        'exceptions',
        explain(t('exceptions'), t('exceptionsHint')),
        rules,
        data.rules.length > 0 && pill(data.rules.length),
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
