import {
  t,
  el,
  button,
  stack,
  flex,
  hint,
  label,
  pre,
  modes,
  badge,
  time,
  dateTime,
  reviewTitle,
  diff,
} from '../shared.js';
export function reviewList(ctx, items) {
  const { master, api, go, refresh } = ctx;
  return master(
    items,
    (r) => stack(label(reviewTitle(r), t.value('kind', r.kind) + ' · ' + time(r.at)), badge(r.status)),
    async (r) => {
      const box = stack(
        flex(el('h2', '', reviewTitle(r)), badge(r.status)),
        hint(`${dateTime(r.at)} · ${r.id} · ${t.session(r.session)}`),
        r.status === 'pending' && hint(ctx.data.root),
      );
      if (r.error) box.append(el('p', 'danger', t.message(r.error)));
      if (r.detail && r.kind === 'job') {
        const { command, ...details } = JSON.parse(r.detail);
        box.append(el('pre', 'command-line', command), pre(t.details(details)));
      } else if (r.detail)
        box.append(
          ['edit', 'restore'].includes(r.kind)
            ? diff(r.detail)
            : pre(t.details(parseOutput(r.detail) ?? r.detail)),
        );
      if (r.verifyCommand)
        box.append(
          hint(t('verifyAfterEdit', { mode: modes[ctx.data.permissions.mode] })),
          el('pre', 'command-line', r.verifyCommand),
        );
      if (r.verification) box.append(flex(t('verificationWritten'), badge(r.verification)));
      if (r.verificationError)
        box.append(el('p', 'warn', t('verificationFailure'), ': ', t.message(r.verificationError)));
      if (r.verificationReviewId)
        box.append(button(t('linkedCommand'), () => go('reviews', r.verificationReviewId), 'outline'));
      if (r.jobId) box.append(button(t('jobLogs'), () => go('jobs', r.jobId), 'outline'));
      if (r.passed !== undefined) box.append(flex(t('qa'), badge(r.passed ? 'passed' : 'failed')));
      if (r.failure) box.append(el('p', 'danger', t.message(r.failure)));
      if (r.output) box.append(pre(r.output));
      if (r.screenshot) {
        const img = el('img');
        img.alt = t('qa');
        const image = await api(`images/${r.id}`);
        img.src = `data:${image.mimeType};base64,${image.data}`;
        box.append(img);
      }
      if (r.status === 'pending') {
        const decide = async (action) => {
          await api(`reviews/${r.id}/${action}`, {});
          await refresh(true);
        };
        const allow = button(t('approveOnce'), () => decide('approve'), 'primary', 'check');
        allow.disabled = ctx.data.busy || r.mode !== ctx.data.permissions.mode;
        if (r.mode !== ctx.data.permissions.mode) box.append(el('small', 'warn', t('pendingMode')));
        box.append(
          hint(
            t(r.kind === 'job' ? 'commandWarning' : r.kind === 'read' ? 'readWarning' : 'approvalScope'),
          ),
          el(
            'div',
            'sticky flex',
            allow,
            button(t('deny'), () => decide('deny'), 'outline danger'),
            hint(t('expires') + time(r.until)),
          ),
        );
      }
      return box;
    },
  );
}
function parseOutput(text) {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}
