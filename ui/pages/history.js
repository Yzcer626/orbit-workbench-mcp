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
  select,
  field,
  modes,
  dateTime,
  reviewTitle,
} from '../shared.js';
const noteBodyCache = new Map();
const noteKinds = ['plan', 'tasks', 'memory', 'report'];
function activityTitle(a) {
  const action = t.value('status', t.value('event', a.event));
  let subject = t.value('kind', a.kind);
  if (a.event === 'settings') subject = t.value('scope', a.kind);
  // Job starts and exits use a command label, not a review kind.
  if (a.event === 'launch' || a.code !== undefined) subject = a.kind;
  return subject + ' · ' + action;
}
export function historyViews(ctx) {
  const { api, master, copy, refresh, close, go, dialog, toast, confirm: confirmAction } = ctx;
  async function loadNoteBody(a) {
    const key = `${ctx.data.projectId}:${a.id}:${a.version}`;
    if (noteBodyCache.has(key)) {
      const cached = noteBodyCache.get(key);
      noteBodyCache.delete(key);
      noteBodyCache.set(key, cached);
      return cached;
    }
    const { body } = await api('notes/' + a.id);
    if (noteBodyCache.size >= 30) {
      const oldest = noteBodyCache.keys().next().value;
      if (oldest !== undefined) noteBodyCache.delete(oldest);
    }
    noteBodyCache.set(key, body);
    return body;
  }
  function openEditNote(a, body) {
    const kind = select(
      noteKinds.map((k) => [k, t.value('kind', k)]),
      a.kind,
    );
    const titleInput = el('input');
    titleInput.value = a.title;
    titleInput.maxLength = 160;
    const bodyInput = el('textarea');
    bodyInput.value = body;
    bodyInput.rows = 12;
    bodyInput.maxLength = 32000;
    dialog(
      t('editNote'),
      field(t('noteKind'), kind),
      field(t('noteTitle'), titleInput),
      field(t('noteBody'), bodyInput),
      flex(
        button(
          t('saveNote'),
          async () => {
            await api(`notes/${a.id}/update`, {
              version: a.version,
              kind: kind.value,
              title: titleInput.value,
              body: bodyInput.value,
            });
            close();
            toast(t('noteSaved'));
            await refresh(true);
          },
          'primary',
        ),
        button(t('cancel'), close, 'outline'),
      ),
    );
  }
  return {
    notes: () =>
      master(
        ctx.data.artifacts,
        (a) =>
          label(a.title, t.value('kind', a.kind) + (a.status === 'archived' ? ' · ' + t('archived') : '')),
        async (a) => {
          const body = await loadNoteBody(a);
          const archived = a.status === 'archived';
          const editBtn = button(t('editNote'), () => openEditNote(a, body), 'outline');
          const archiveBtn = button(
            t(archived ? 'unarchive' : 'archive'),
            async () => {
              await api(`notes/${a.id}/archive`, { archived: !archived });
              await refresh(true);
            },
            'outline',
          );
          const deleteBtn = button(
            t('deleteNote'),
            () =>
              confirmAction(
                t('confirmDeleteNote'),
                t('deleteNoteHint'),
                async () => {
                  await api(`notes/${a.id}/delete`, {});
                  noteBodyCache.delete(`${ctx.data.projectId}:${a.id}:${a.version}`);
                  await refresh(true);
                },
                { subject: a.title, action: t('deleteNote'), danger: true },
              ),
            'outline danger',
          );
          return stack(
            flex(el('h2', '', a.title), archived && pill(t('archived'))),
            hint(dateTime(a.at) + ' · ' + t.value('kind', a.kind)),
            pre(body),
            flex(copy(body), editBtn, archiveBtn, deleteBtn),
          );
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
