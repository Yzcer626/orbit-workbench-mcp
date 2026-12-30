import {
  t,
  el,
  button,
  stack,
  flex,
  hint,
  explain,
  label,
  row,
  pill,
  empty,
  pre,
  field,
  group,
  controlGroup,
  modes,
  dateTime,
  reviewTitle,
} from '../shared.js';
const noteBodyCache = new Map();
const memoryDrafts = new Map();
let noteScope = 'workspace';
export function hasUnsavedMemoryDraft(projectId) {
  const draft = projectId ? memoryDrafts.get(projectId) : null;
  return !!(draft && draft.body !== draft.baseBody);
}
export function clearMemoryDraft(projectId) {
  if (projectId) memoryDrafts.delete(projectId);
}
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
  async function loadNoteBody(scope, a) {
    const key = `${scope === 'global' ? 'global' : ctx.data.projectId}:${a.id}:${a.version}`;
    if (noteBodyCache.has(key)) {
      const cached = noteBodyCache.get(key);
      noteBodyCache.delete(key);
      noteBodyCache.set(key, cached);
      return cached;
    }
    const { body } = await api(`notes/${scope}/${a.id}`);
    if (noteBodyCache.size >= 30) {
      const oldest = noteBodyCache.keys().next().value;
      if (oldest !== undefined) noteBodyCache.delete(oldest);
    }
    noteBodyCache.set(key, body);
    return body;
  }
  function openNoteEditor(scope, a = null, body = '') {
    const titleInput = /** @type {HTMLInputElement} */ (el('input'));
    titleInput.value = a ? a.title : '';
    titleInput.maxLength = 160;
    const bodyInput = /** @type {HTMLTextAreaElement} */ (el('textarea'));
    bodyInput.value = body;
    bodyInput.rows = 12;
    bodyInput.maxLength = 32000;
    dialog(
      t(a ? 'editNote' : 'newNote'),
      field(t('noteTitle'), titleInput),
      field(t('noteBody'), bodyInput),
      flex(
        button(
          t('saveNote'),
          async () => {
            if (a) {
              await api(`notes/${scope}/${a.id}/update`, {
                version: a.version,
                title: titleInput.value,
                body: bodyInput.value,
              });
            } else {
              await api(`notes/${scope}`, {
                title: titleInput.value,
                body: bodyInput.value,
              });
            }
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
  function prefToggle(key, labelKey, hintKey) {
    const input = /** @type {HTMLInputElement} */ (el('input'));
    input.type = 'checkbox';
    input.checked = !!ctx.data.preferences?.[key];
    input.onchange = async () => {
      input.disabled = true;
      try {
        await api('preferences', { [key]: input.checked });
        await refresh(true);
      } catch (e) {
        input.checked = !input.checked;
        ctx.error(e);
      } finally {
        input.disabled = false;
      }
    };
    return el('label', 'flex', input, explain(t(labelKey), t(hintKey)));
  }
  return {
    memory: () => {
      const projectId = ctx.data.projectId;
      const mem = ctx.data.memory || {
        body: '',
        version: '',
        at: null,
        chars: 0,
        maxChars: 4000,
        snapshots: [],
      };
      const draft = projectId ? memoryDrafts.get(projectId) : null;
      const bgChanged = !!(draft && draft.baseVersion && mem.version && draft.baseVersion !== mem.version);
      const bodyInput = /** @type {HTMLTextAreaElement} */ (el('textarea'));
      bodyInput.value = draft ? draft.body : mem.body || '';
      bodyInput.rows = 14;
      bodyInput.maxLength = mem.maxChars || 4000;
      bodyInput.placeholder = t('memoryPlaceholder');
      const counter = hint(t('memoryChars', { count: bodyInput.value.length, max: mem.maxChars || 4000 }));
      const dirtyHint = el('small', 'warn', t('unsavedDraft'));
      dirtyHint.hidden = !hasUnsavedMemoryDraft(projectId);
      const discardBtn = button(
        t('discardDraft'),
        () => {
          clearMemoryDraft(projectId);
          return refresh(true);
        },
        'outline',
      );
      discardBtn.hidden = !hasUnsavedMemoryDraft(projectId);
      bodyInput.oninput = () => {
        counter.textContent = t('memoryChars', {
          count: bodyInput.value.length,
          max: mem.maxChars || 4000,
        });
        if (projectId) {
          const existing = memoryDrafts.get(projectId);
          const baseVersion = existing?.baseVersion ?? mem.version;
          const baseBody = existing?.baseBody ?? (mem.body || '');
          if (bodyInput.value === baseBody && baseVersion === mem.version) {
            memoryDrafts.delete(projectId);
          } else {
            memoryDrafts.set(projectId, { body: bodyInput.value, baseVersion, baseBody });
          }
          const dirty = hasUnsavedMemoryDraft(projectId);
          dirtyHint.hidden = !dirty;
          discardBtn.hidden = !dirty;
        }
      };
      const snapshots = mem.snapshots || [];
      return el(
        'div',
        'stack control-page',
        controlGroup(
          'memory',
          t('workspaceMemory'),
          null,
          el(
            'div',
            'stack',
            flex(
              prefToggle('memoryInject', 'memoryInject', 'memoryInjectHint'),
              prefToggle('memoryAutoWrite', 'memoryAutoWrite', 'memoryAutoWriteHint'),
            ),
            bgChanged &&
              row(
                el('small', 'warn', t('memoryBackgroundChanged')),
                '',
                button(
                  t('reloadLatest'),
                  () => {
                    clearMemoryDraft(projectId);
                    return refresh(true);
                  },
                  'outline',
                ),
              ),
            bodyInput,
            flex(
              button(
                t('saveNote'),
                async () => {
                  const currentDraft = projectId ? memoryDrafts.get(projectId) : null;
                  const version = currentDraft?.baseVersion ?? mem.version;
                  await api('memory', { body: bodyInput.value, version });
                  clearMemoryDraft(projectId);
                  toast(t('memorySaved'));
                  await refresh(true);
                },
                'primary',
              ),
              discardBtn,
              copy(() => bodyInput.value),
              counter,
              dirtyHint,
              mem.at && hint(dateTime(mem.at)),
            ),
          ),
        ),
        snapshots.length > 0 &&
          group(
            t('memorySnapshots'),
            snapshots.map((snap) =>
              row(
                snap.at ? dateTime(snap.at) : snap.version.slice(0, 8),
                t('memoryChars', { count: snap.body.length, max: mem.maxChars || 4000 }),
                button(
                  t('rollbackSnapshot'),
                  () =>
                    confirmAction(
                      t('confirmRollbackMemory'),
                      t('rollbackMemoryHint'),
                      async () => {
                        await api('memory/rollback', { version: snap.version });
                        clearMemoryDraft(projectId);
                        close();
                        toast(t('memoryRestored'));
                        await refresh(true);
                      },
                      { action: t('rollbackSnapshot') },
                    ),
                  'outline',
                ),
              ),
            ),
          ),
      );
    },
    notes: async () => {
      const scope = noteScope === 'global' ? 'global' : 'workspace';
      const items = scope === 'global' ? ctx.data.globalNotes || [] : ctx.data.workspaceNotes || [];
      const toolbar = flex(
        button(
          t('workspaceNotes'),
          () => {
            noteScope = 'workspace';
            return refresh(true);
          },
          scope === 'workspace' ? 'selected' : 'outline',
        ),
        button(
          t('globalNotes'),
          () => {
            noteScope = 'global';
            return refresh(true);
          },
          scope === 'global' ? 'selected' : 'outline',
        ),
        button(t('newNote'), () => openNoteEditor(scope), 'primary'),
      );
      if (!items.length) return stack(toolbar, empty(t('empty')));
      const content = await master(
        items,
        (a) => label(a.title, dateTime(a.at) + (a.status === 'archived' ? ' · ' + t('archived') : '')),
        async (a) => {
          const body = await loadNoteBody(scope, a);
          const archived = a.status === 'archived';
          const editBtn = button(t('editNote'), () => openNoteEditor(scope, a, body), 'outline');
          const archiveBtn = button(
            t(archived ? 'unarchive' : 'archive'),
            async () => {
              await api(`notes/${scope}/${a.id}/archive`, { archived: !archived });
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
                  await api(`notes/${scope}/${a.id}/delete`, {});
                  noteBodyCache.delete(
                    `${scope === 'global' ? 'global' : ctx.data.projectId}:${a.id}:${a.version}`,
                  );
                  close();
                  await refresh(true);
                },
                { subject: a.title, action: t('deleteNote'), danger: true },
              ),
            'outline danger',
          );
          return stack(
            flex(el('h2', '', a.title), archived && pill(t('archived'))),
            hint(dateTime(a.at) + ' · ' + t(scope === 'global' ? 'globalNotes' : 'workspaceNotes')),
            pre(body),
            flex(copy(body), editBtn, archiveBtn, deleteBtn),
          );
        },
      );
      return stack(toolbar, content);
    },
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
