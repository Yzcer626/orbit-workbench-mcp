import {
  t,
  el,
  button,
  stack,
  hint,
  label,
  row,
  pill,
  empty,
  pre,
  modes,
  dateTime,
  reviewTitle,
} from '../shared.js';
function activityTitle(a) {
  const action = t.value('status', t.value('event', a.event));
  let subject = t.value('kind', a.kind);
  if (a.event === 'settings') subject = t.value('scope', a.kind);
  // Job starts and exits use a command label, not a review kind.
  if (a.event === 'launch' || a.code !== undefined) subject = a.kind;
  return subject + ' · ' + action;
}
export function historyViews(ctx) {
  const { api, master, copy, refresh, close, go, confirm: confirmAction } = ctx;
  return {
    notes: () =>
      master(
        ctx.data.artifacts,
        (a) => label(a.title, t.value('kind', a.kind)),
        async (a) => {
          const { body } = await api('notes/' + a.id);
          return stack(el('h2', '', a.title), hint(dateTime(a.at)), pre(body), copy(body));
        },
      ),
    history: async () =>
      master(
        await api('checkpoints'),
        (c) => label(reviewTitle(c), t.value('status', c.status)),
        (c) => {
          const expectedMode = ctx.data.permissions.mode;
          const restore = async () => {
            const result = await api('checkpoints/' + c.id, { expectedMode });
            close();
            await refresh();
            go('reviews', result.id);
          };
          const automatic = expectedMode !== 'review';
          const request = button(
            t(automatic ? 'restoreNow' : 'requestRestore'),
            automatic
              ? () =>
                  confirmAction(t('restoreNow'), t('restoreWarning'), restore, {
                    subject: [ctx.data.root, ...c.files].join(' · '),
                    action: t('restoreNow'),
                    danger: true,
                  })
              : restore,
            'outline',
            'history',
          );
          request.disabled = c.status !== 'applied';
          return stack(
            el('h2', '', reviewTitle(c)),
            hint(dateTime(c.at) + ' · ' + c.id),
            pre(c.files.join('\n')),
            hint(t('restoreWarning')),
            request,
          );
        },
      ),
    activity: () =>
      stack(
        ...(ctx.data.activity.length
          ? ctx.data.activity.map((a) =>
              row(
                activityTitle(a),
                [
                  dateTime(a.at),
                  a.command,
                  modes[a.mode],
                  t.value('scope', a.source),
                  t.message(a.reason),
                  t.session(a.session),
                  a.session === a.id ? null : a.id,
                ]
                  .filter(Boolean)
                  .join(' · '),
                a.code === undefined ? null : pill(t('exitCode') + ' ' + a.code),
              ),
            )
          : [empty(t('empty'))]),
      ),
  };
}
