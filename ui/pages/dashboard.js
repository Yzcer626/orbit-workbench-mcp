import { t, el, button, stack, explain, row, pill, badge, reviewTitle } from '../shared.js';
import { launcher, connectionStatus } from './startup.js';
import { directoryGrantsSection } from './directory-grants.js';
export function dashboard(ctx) {
  const { data: state, go, runningJobs } = ctx;
  const p = ctx.permissions,
    open = state.reviews.filter((r) => r.status === 'pending'),
    jobs = runningJobs();
  const summary = (tab, title, count, id) =>
    button(
      [el('strong', 'grow', title), pill(count, count ? 'pending' : '')],
      () => go(tab, id),
      'summary',
      tab,
    );
  const mcpHint = state.stdio
    ? t('stdioHint')
    : [t('mcpHint'), !state.remote && t('startup.loopback')].filter(Boolean).join(' ');
  return stack(
    el(
      'div',
      'overview',
      state.startup && launcher(ctx),
      row(
        explain('Orbit MCP', mcpHint),
        '',
        state.stdio ? pill('stdio') : connectionStatus(state),
        button(t('connect'), () => go('connect'), 'outline', 'connect'),
      ),
    ),
    p.reason && el('small', 'warn', t.message(p.reason)),
    state.native &&
      row(
        explain(t('panelActivity'), t('panelHistory')),
        state.native,
        button(t('chat'), () => go('chat'), 'outline', 'chat'),
      ),
    el(
      'div',
      'summaries',
      summary('reviews', t('status.pending'), open.length, open[0]?.id),
      summary('jobs', t('activeJobs'), jobs.length, jobs[0]?.id),
      state.handoffs.length > 0 && summary('chat', t('handoffHistory'), state.handoffs.length),
    ),
    ...open.slice(0, 4).map((r) =>
      row(
        reviewTitle(r),
        t.value('kind', r.kind),
        button(t('reviewAction'), () => go('reviews', r.id), 'primary'),
      ),
    ),
    open.length > 4 && button(t('viewAllPending', { count: open.length }), () => go('pending'), 'outline'),
    ...jobs.map((j) =>
      row(
        el('span', 'mono', j.command || j.name),
        j.command && j.name && j.command !== j.name ? j.name : '',
        badge(j.status),
        button(t('jobLogs'), () => go('jobs', j.id), 'outline'),
      ),
    ),
    !ctx.platform.embedded && directoryGrantsSection(ctx),
  );
}
