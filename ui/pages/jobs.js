import {
  t,
  el,
  button,
  stack,
  flex,
  hint,
  label,
  row,
  pill,
  empty,
  pre,
  section,
  modes,
  badge,
  dateTime,
} from '../shared.js';
export function jobDuration(start, end = Date.now()) {
  return t('seconds', { count: (Math.max(0, end - start) / 1000).toFixed(1) });
}
function jobStats(job) {
  const start = Date.parse(job.at);
  const duration = hint(jobDuration(start, job.ended ? Date.parse(job.ended) : undefined));
  if (job.status === 'running') duration.dataset.started = start;
  return flex(
    job.status === 'passed' ? pill(t('jobCompleted'), 'passed') : badge(job.status),
    duration,
    job.code != null && hint(`${t('exitCode')} ${job.code}`),
  );
}
function stopJob(ctx, job) {
  const { confirm: confirmAction, api, close, refresh } = ctx;
  if (job.status !== 'running') return;
  return button(
    t('stop'),
    () =>
      confirmAction(
        t('stopJob'),
        t('stopJobHint'),
        async () => {
          await api(`jobs/${job.id}/stop`, {});
          close();
          await refresh(true);
        },
        { subject: pre(job.command), action: t('stop'), danger: true },
      ),
    'outline danger',
  );
}
export function jobs(ctx, items) {
  const { api, master, copy } = ctx;
  if (!ctx.data.jobs.length) return empty(stack(el('strong', '', t('noJobs')), hint(t('noJobsHint'))));

  const source = (j) => {
    const client = ctx.data.sessions.find((s) => s.id === j.session);
    return client ? t.sessionLabel(client) : t('endedSession');
  };
  return master(
    items,
    (j) => el('div', 'grow job-item', jobStats(j), label(j.command, source(j))),
    async (j) => {
      const data = await api('jobs/' + j.id);
      const logs = pre(data.log || '…');
      if (data.status === 'running') logs.dataset.job = data.id;
      return stack(
        pre(j.command),
        flex(
          jobStats(data),
          el('div', 'spacer'),
          copy(() => logs.textContent, t('copyLogs')),
          data.status === 'running' && stopJob(ctx, j),
        ),
        section('job-' + j.id, t('jobDetails'), [
          row(t('field.session'), source(j)),
          row(t('field.at'), dateTime(j.at)),
          row(t('field.mode'), modes[j.decision.mode]),
          j.shell && row(t('field.shell'), j.shell),
          row(t('workspace'), j.cwd || ctx.data.root),
          row(t('field.jobId'), j.id),
        ]),
        logs,
      );
    },
    (job) => stopJob(ctx, job),
  );
}
