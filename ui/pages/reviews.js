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
const reviewImageCache = new Map();
const allowedImageMime = /^image\/(jpeg|png|webp|gif)$/;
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
        const parsed = parseOutput(r.detail);
        if (parsed && typeof parsed === 'object' && 'command' in parsed) {
          const { command, ...details } = parsed;
          box.append(el('pre', 'command-line', command), pre(t.details(details)));
        } else box.append(pre(r.detail));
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
        const slot = el('div', 'shot-slot');
        box.append(slot);
        const key = `${ctx.data.projectId}:${r.id}`;
        const renderShot = (src) => {
          const img = el('img');
          img.alt = t('qa');
          img.src = src;
          const trigger = button(
            img,
            () => {
              const full = el('img', 'shot-zoom');
              full.alt = t('qa');
              full.src = src;
              ctx.dialog(t('qa'), full);
            },
            'shot-trigger',
          );
          trigger.title = t('zoomImage');
          trigger.setAttribute('aria-label', t('zoomImage'));
          slot.replaceChildren(trigger);
        };
        const cached = reviewImageCache.get(key);
        if (cached) {
          reviewImageCache.delete(key);
          reviewImageCache.set(key, cached);
          renderShot(cached);
        } else {
          void api(`images/${r.id}`)
            .then((image) => {
              if (!slot.isConnected) return;
              if (!allowedImageMime.test(image?.mimeType) || typeof image?.data !== 'string') return;
              const src = `data:${image.mimeType};base64,${image.data}`;
              if (reviewImageCache.size >= 20) {
                const oldest = reviewImageCache.keys().next().value;
                if (oldest !== undefined) reviewImageCache.delete(oldest);
              }
              reviewImageCache.set(key, src);
              renderShot(src);
            })
            .catch(() => {
              /* Do not block review actions if a screenshot fails to load. */
            });
        }
      }
      if (r.status === 'pending') {
        const allowDisabled = ctx.data.busy || r.mode !== ctx.data.permissions.mode;
        const allow = button(t('approveOnce'), () => decide('approve'), 'primary', 'check');
        const deny = button(t('deny'), () => decide('deny'), 'outline danger');
        allow.disabled = allowDisabled;
        const decide = async (action) => {
          allow.disabled = true;
          deny.disabled = true;
          try {
            await api(`reviews/${r.id}/${action}`, {});
            await refresh(true);
          } catch (e) {
            allow.disabled = allowDisabled;
            deny.disabled = false;
            throw e;
          }
        };
        if (r.mode !== ctx.data.permissions.mode) box.append(el('small', 'warn', t('pendingMode')));
        box.append(
          hint(
            t(r.kind === 'job' ? 'commandWarning' : r.kind === 'read' ? 'readWarning' : 'approvalScope'),
          ),
          el('div', 'sticky flex', allow, deny, hint(t('expires') + time(r.until))),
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
