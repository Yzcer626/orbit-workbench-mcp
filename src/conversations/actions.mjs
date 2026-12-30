import { ensure, hash } from '../common.mjs';
import { translator } from '../../shared/i18n/index.js';
import { baseline, planWorktree, createWorktree } from '../workspace/worktrees.mjs';
import { redact } from './transcripts.mjs';

// All worktree and handoff decisions still go through the live workbench.
export async function conversationAction(workbench, action, p) {
  const h = workbench.history;
  switch (action) {
    case 'connect':
      return h.connect(p);
    case 'refresh':
      return h.refresh(p.locale, p.scope);
    case 'clear':
      return h.clear();
    case 'remove': {
      const removed = h.remove(p.id, p.scope);
      const remaining = new Set([
        ...h.list(undefined, 'workspace').items.map((i) => i.id),
        ...h.list(undefined, 'global').items.map((i) => i.id),
      ]);
      for (const session of workbench.sessions.values())
        if (session.branch && !remaining.has(session.branch)) {
          session.branch = null;
          for (const r of workbench.reviews.values())
            if (r.session === session.id && r.status === 'pending') workbench.reject(r, 'cancelled');
        }
      return removed;
    }
    case 'bind':
      workbench.bind(p.session, p.id || null);
      return { ok: true };
    case 'link':
      return h.linkNative(p);
    case 'get':
      return h.get(p.id, p.locale);
    case 'update':
      return h.update(p);
    case 'append':
      return h.append(p);
    case 'import':
      return h.importCopy(p);
    case 'save':
      return h.saveAi(p);
    case 'fork':
      return h.retain(h.branch(p, await baseline(workbench.ws)));
    case 'worktree': {
      const { mode } = workbench.permissions.evaluate({ external: true, expectedMode: p.expectedMode });
      const plan = await planWorktree(workbench, p);
      const { snapshot, config, ...detail } = plan;
      return workbench.request(
        'worktree',
        'New Git worktree · HEAD only, excluding uncommitted changes',
        JSON.stringify(detail, null, 2),
        () => createWorktree(workbench, plan, p, mode),
        'console',
        { external: true, expectedMode: mode },
      );
    }
    case 'preview': {
      ensure(workbench.sessions.has(p.session), 'Session expired');
      let context = '';
      if (p.context) {
        const current = await baseline(workbench.ws);
        const files = current.files?.slice(0, 30).map(({ path, status }) => {
          try {
            return { path, status, sha256: hash(workbench.ws.bytes(path)) };
          } catch {
            return { path, status };
          }
        });
        const evidence = h
          .get(p.id)
          .evidence.filter((e) => e.turn <= p.turn)
          .map(({ diff, ...e }) => e);
        context = JSON.stringify(
          translator(p.locale).details({
            ...current,
            files,
            evidence,
          }),
          null,
          2,
        );
        ensure(context.length <= 24000, 'Project context too large.');
      }
      return h.preview(p, context);
    }
    case 'grant': {
      const item = h.previews.get(p.preview);
      ensure(workbench.sessions.has(p.session), 'Session expired');
      if (p.allow)
        ensure(
          !workbench.busy &&
            !workbench.jobs.list().some((j) => j.session === p.session && j.status === 'running'),
          'Stop active tasks first',
        );
      const branch = h.grant(p);
      if (branch) {
        workbench.bind(p.session, branch);
        workbench.audit('shared', item.digest, 'handoff', { session: p.session });
      }
      return { ok: true };
    }
    default:
      throw new Error('Unknown conversation action');
  }
}
